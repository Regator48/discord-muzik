/**
 * Discord only sends VOICE_SERVER_UPDATE when a voice session *changes*. If it
 * arrives while no player exists yet (user joins VC, then immediately runs a
 * play/fm command), lavalink-client discards it — and the later re-join to the
 * SAME channel never re-triggers it → player stuck with no token → silence.
 *
 * We cache the last voice payloads per guild so `replayVoiceUpdate()` can
 * re-inject them after a player connects.
 */
import type { Lavamusic } from "../structures/index";

interface CachedVoice {
	server?: Record<string, unknown>;
	state?: Record<string, unknown>;
	at: number;
}

const last = new Map<string, CachedVoice>();
const TTL_MS = 10 * 60_000;

export function cacheVoiceUpdate(raw: { t?: string; d?: Record<string, unknown> }): void {
	if (!raw?.t || !raw.d) return;
	const guildId = (raw.d as { guild_id?: string }).guild_id;
	if (!guildId) return;
	const entry = last.get(guildId) ?? { at: 0 };
	if (raw.t === "VOICE_SERVER_UPDATE") entry.server = raw.d;
	if (raw.t === "VOICE_STATE_UPDATE") entry.state = raw.d;
	entry.at = Date.now();
	last.set(guildId, entry);
}

/**
 * Force Discord to re-send the voice handshake: op4 leave + op4 re-join.
 * Discord only emits VOICE_SERVER_UPDATE on session *changes*, so when the
 * bot is already inside a voice session whose server update was lost (bot
 * restart, dropped manager), this is the only way to get a fresh token.
 */
export function forceVoiceRejoin(
	client: Lavamusic,
	player: { guildId: string; voiceChannelId: string | null },
): void {
	const shard = client.guilds.cache.get(player.guildId)?.shard;
	if (!shard) return;
	console.log(
		`[voice] forcing voice re-join (guild ${player.guildId}, channel ${player.voiceChannelId})`,
	);
	shard.send({
		op: 4,
		d: { guild_id: player.guildId, channel_id: null, self_mute: false, self_deaf: true },
	});
	setTimeout(() => {
		shard.send({
			op: 4,
			d: {
				guild_id: player.guildId,
				channel_id: player.voiceChannelId,
				self_mute: false,
				self_deaf: true,
			},
		});
	}, 2500);
}

/**
 * Clear any zombie voice session: Discord does not re-send
 * VOICE_SERVER_UPDATE when a bot re-joins the SAME voice channel it already
 * holds a (possibly stale) session for — leaving first forces a fresh
 * handshake with a new token + endpoint.
 */
export function clearZombieVoice(client: Lavamusic, guildId: string): void {
	const shard = client.guilds.cache.get(guildId)?.shard;
	if (!shard) return;
	console.log(`[voice] clearing zombie voice session for guild ${guildId}`);
	shard.send({
		op: 4,
		d: { guild_id: guildId, channel_id: null, self_mute: false, self_deaf: true },
	});
}

/** Re-send the cached voice payloads for a guild (no-op if we have none). */
export function replayVoiceUpdate(client: Lavamusic, guildId: string): void {
	const entry = last.get(guildId);
	if (!entry || Date.now() - entry.at > TTL_MS) {
		console.log(`[voice] replay skipped for ${guildId} (no cache / expired)`);
		return;
	}
	console.log(
		`[voice] replaying cached VOICE_SERVER_UPDATE=${Boolean(entry.server)} VOICE_STATE_UPDATE=${Boolean(entry.state)} for ${guildId}`,
	);
	if (entry.server) {
		client.manager.sendRawData({ t: "VOICE_SERVER_UPDATE", d: entry.server } as never);
	}
	if (entry.state) {
		client.manager.sendRawData({ t: "VOICE_STATE_UPDATE", d: entry.state } as never);
	}
}

/**
 * Join a voice channel the safe way: if Discord still thinks the bot is in a
 * voice channel, leave first and WAIT until the gateway confirms the bot is
 * gone. Re-joining too early makes Discord reuse the dying voice session; the
 * voice server then answers the IDENTIFY with 4006 and the bot stays silent.
 * Returns true if a cold leave was performed.
 */
export async function coldVoiceJoin(client: Lavamusic, guildId: string): Promise<boolean> {
	const voiceStateOfBot = () =>
		client.guilds.cache.get(guildId)?.voiceStates.cache.get(client.user!.id)?.channelId ?? null;
	if (!voiceStateOfBot()) return false;
	console.log(
		`[voice] cold join: leaving ${voiceStateOfBot()} and waiting for the gateway to confirm`,
	);
	clearZombieVoice(client, guildId);
	// The gateway can take a long time to apply a voice update (observed >60 s
	// when the session is wedged), so wait for the actual confirmation.
	const deadline = Date.now() + 25_000;
	while (Date.now() < deadline) {
		if (!voiceStateOfBot()) break;
		await new Promise((r) => setTimeout(r, 250));
	}
	// Discord's voice backend tears the media session down slightly after the
	// gateway state clears; give it a moment before negotiating a new one.
	await new Promise((r) => setTimeout(r, 3000));
	console.log(`[voice] cold join: left=${!voiceStateOfBot()}, rejoining now`);
	return true;
}
