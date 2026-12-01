import type { Player } from "lavalink-client";
import {
	LavalinkManager,
	type LavalinkNodeOptions,
	type SearchPlatform,
	type SearchResult,
} from "lavalink-client";
import { autoPlayFunction, requesterTransformer } from "../utils/functions/player";
import { retuneStation } from "../utils/HkRadio";
import type Lavamusic from "./Lavamusic";
import logger from "./Logger";

export default class LavalinkClient extends LavalinkManager {
	public client: Lavamusic;
	constructor(client: Lavamusic) {
		super({
			nodes: client.env.NODES as LavalinkNodeOptions[],
			sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard?.send(payload),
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
					autoReconnect: true,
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
		});
		this.client = client;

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
