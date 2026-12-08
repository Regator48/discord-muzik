import type { Player } from "lavalink-client";
import {
	LavalinkManager,
	type LavalinkNodeOptions,
	type SearchPlatform,
	type SearchResult,
} from "lavalink-client";
import { autoPlayFunction, requesterTransformer } from "../utils/functions/player";
import { retuneStation } from "../utils/HkRadio";
import { startTvbAdNotice } from "../utils/TvbAdNotice";
import { forceVoiceRejoin } from "../utils/VoiceStateCache";
import type Lavamusic from "./Lavamusic";
import logger from "./Logger";

export default class LavalinkClient extends LavalinkManager {
	public client: Lavamusic;
	constructor(client: Lavamusic) {
		super({
			nodes: client.env.NODES as LavalinkNodeOptions[],
			sendToShard: (guildId, payload) => {
				const guild = client.guilds.cache.get(guildId);
				if (!guild) {
					logger.warn(
						`[voice] op${payload?.op}: guild ${guildId} not in cache — cannot send to shard`,
					);
					return;
				}
				if (payload?.op === 4) {
					logger.info(
						`[voice] op4 join sent (guild ${guildId}, channel ${payload?.d?.channel_id}, shard ${guild.shard?.id ?? "?"})`,
					);
				}
				guild.shard?.send(payload);
			},
			autoSkip: true,
			client: {
				id: client.env.CLIENT_ID,
				username: "LavaMusic",
			},
			queueOptions: {
				maxPreviousTracks: 25,
			},
			playerOptions: {
				defaultSearchPlatform: client.env.SEARCH_ENGINE,
				onDisconnect: {
					// Never auto-re-join: the client re-joins within milliseconds of
					// our own leave, so Discord never tears the voice session down and
					// keeps handing back the same (dead) session id -> voice server
					// answers every IDENTIFY with 4006. Re-joins are driven by the
					// voice watcher below instead, which waits for a real leave.
					autoReconnect: false,
					destroyPlayer: false,
				},
				requesterTransformer: requesterTransformer,
				onEmptyQueue: {
					autoPlayFunction,
				},
				stateTimeout: 30000,
				stopTimeout: 5000,
			},
			autoMove: true,
			advancedOptions: {
				debugOptions: {
					noAudio: true,
				},
			},
		});
		this.client = client;
		startTvbAdNotice(client);

		// Live radio self-heal: a dropped HLS edge fires trackError/trackStuck,
		// so re-tune the same station instead of ending the session.
		const isCurrentRadioTrack = (player: Player, track: unknown): boolean => {
			const state = player.get<{ key: string }>("fm");
			const stamp = (track as { pluginInfo?: { clientData?: { hkFm?: { key?: string } } } } | null)
				?.pluginInfo?.clientData?.hkFm;
			return Boolean(state && stamp?.key && stamp.key === state.key);
		};

		this.on("trackError", (player, track, payload) => {
			console.log(
				`[FM] trackError (guild ${player.guildId}): ${payload?.exception?.message ?? "unknown"}`,
			);
			if (isCurrentRadioTrack(player, track)) retuneStation(this.client, player);
		});
		this.on("trackStuck", (player, track, payload) => {
			logger.warn(`[FM] trackStuck (guild ${player.guildId}): ${payload?.thresholdMs ?? "?"}ms`);
			if (isCurrentRadioTrack(player, track)) retuneStation(this.client, player);
		});
		this.on("trackEnd", (player, track) => {
			// Only a station we are still tuned to may trigger a re-tune; the delayed
			// STOPPED event of a track we just replaced must not.
			if (isCurrentRadioTrack(player, track)) retuneStation(this.client, player);
		});
		// Lavalink routes a live stream that simply ends into queueEnd(), NOT trackEnd
		// (trackEnd is only emitted when autoplay produced a next track). Without this
		// the radio dies silently when an upstream relay closes.
		this.on("queueEnd", (player) => retuneStation(this.client, player));

		// Lavalink reports the *real* voice state on every playerUpdate. When the
		// voice socket dies (Discord closes it with 4006 after a gateway voice
		// session changes), the track keeps "playing" into a dead UDP socket —
		// the exact symptom of a few seconds of audio then silence. Nothing else
		// re-negotiates the handshake, so do it here: leave + re-join, which makes
		// Discord issue a fresh token, then Lavalink reconnects the voice socket.
		const voiceDownTicks = new Map<string, number>();
		this.on("playerUpdate", (_oldPlayer, player) => {
			const state = player.get<{ key: string; tunedAt: number }>("fm");
			if (!state || !player.voiceChannelId || !player.queue.current) {
				voiceDownTicks.delete(player.guildId);
				return;
			}
			if (player.connected) {
				voiceDownTicks.delete(player.guildId);
				return;
			}
			// Give a fresh tune time to finish its own handshake first.
			if (Date.now() - (state.tunedAt ?? 0) < 20_000) return;
			if (player.get("internal_destroystatus") === true) return;
			const ticks = (voiceDownTicks.get(player.guildId) ?? 0) + 1;
			voiceDownTicks.set(player.guildId, ticks);
			if (ticks % 3 !== 0) return; // ~15 s of continuous loss between attempts
			if (ticks > 18) {
				logger.error(
					`[voice] ${player.guildId}: voice socket still down after 6 re-handshakes — giving up`,
				);
				voiceDownTicks.delete(player.guildId);
				return;
			}
			logger.warn(
				`[voice] ${player.guildId}: voice socket is down while playing — forcing re-handshake (${ticks / 3}/6)`,
			);
			forceVoiceRejoin(this.client, player);
		});

		// Node WS flaps (1006) wipe the voice session while the track stays
		// loaded. Heal: any loaded player that lost its voice token gets a
		// gateway-level leave+re-join so Discord re-sends the handshake.
		// NB: opt-in via VOICE_SELF_HEAL=1 — the churn can make Discord ignore
		// the bot's voice updates entirely (observed 2026-12-03).
		if (process.env.VOICE_SELF_HEAL === "1") {
			setInterval(() => {
				for (const player of this.players.values()) {
					if (!player.voiceChannelId) continue;
					if (player.voice?.token) continue;
					if (!player.queue.current && !player.playing) continue;
					logger.warn(
						`[voice] self-heal: player ${player.guildId} has no voice token — forcing re-join`,
					);
					forceVoiceRejoin(this.client, player);
				}
			}, 30_000).unref?.();
		}
	}

	/**
	 * Searches for a song and returns the tracks.
	 * @param query The query to search for.
	 * @param user The user who requested the search.
	 * @param source The source to search in. Defaults to youtube.
	 * @returns An array of tracks that match the query.
	 */
	public async search(
		query: string | { query: string; source?: SearchPlatform },
		user: unknown,
		source?: SearchPlatform,
	): Promise<SearchResult> {
		const node = this.nodeManager.leastUsedNodes()[0];
		if (!node) {
			throw new Error("No available Lavalink nodes");
		}
		return await node.search(typeof query === "string" ? { query, source } : query, user, false);
	}
}
