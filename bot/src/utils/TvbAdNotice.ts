/**
 * TVB ad-break handling, bot side.
 *
 * During an ad break the relay keeps streaming the programme; the bot **ducks**
 * its volume to ~25% with a slow fade, so the news audio is still there (just
 * quiet) and nothing is missed. When the break ends the volume fades back.
 *
 * The relay publishes the live state on /health:
 *   stations["tvb:X"] = { mode: "ad"|"program", ad_end: <epoch>,
 *                         buffer_seconds: <relay queue in seconds> }
 *
 * Timing: the listener hears audio that is `D = relay buffer + Lavalink buffer`
 * behind live, so the volume restore is scheduled at `ad_end + D`, not at the
 * moment the relay notices the break ended (its cue arrives ~18 s late).
 */
import { EmbedBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import type { Lavamusic } from "../structures/index";
import logger from "../structures/Logger";

const PROXY = process.env.LX_PROXY_URL ?? "http://lx-proxy:4568";
const POLL_MS = 4000;
const DEFAULT_DUCK_RATIO = 0.25; // volume during ad breaks (overridable via r!fm ads volume)
const FADE_MS = 2600; // "80s ending" style slow drop
const FADE_STEPS = 8;
/** Lavalink's own frame buffer, on top of the relay's queue. */
const LAVALINK_LATENCY_S = 10;

interface Card {
	channelId: string;
	messageId: string;
	description: string;
}

interface TvbStat {
	mode?: string;
	track?: string;
	ad_end?: number;
	buffer_seconds?: number;
	duck_ratio?: number;
}

interface DuckState {
	ducked: boolean;
	prevVolume?: number;
	restoreTimer?: ReturnType<typeof setTimeout>;
}

const lastMode = new Map<string, string>();
const ducks = new Map<string, DuckState>();

interface TvbHealth {
	stations?: Record<string, TvbStat & { buffer_seconds?: number }>;
}

async function fetchHealth(): Promise<TvbStat | null> {
	try {
		const res = await fetch(`${PROXY}/health`, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return null;
		const data = (await res.json()) as TvbHealth;
		const stations = data.stations ?? {};
		const key = Object.keys(stations).find((k) => k.startsWith("tvb:"));
		return key ? (stations[key] ?? null) : null;
	} catch {
		return null;
	}
}

function isTvb(player: Player): boolean {
	const fm = player.get<{ key?: string }>("fm");
	return Boolean(fm?.key?.startsWith("tvb"));
}

async function fadeVolume(player: Player, from: number, to: number): Promise<void> {
	const stepMs = Math.max(150, Math.round(FADE_MS / FADE_STEPS));
	for (let i = 1; i <= FADE_STEPS; i++) {
		const v = Math.max(1, Math.round(from + ((to - from) * i) / FADE_STEPS));
		try {
			await player.setVolume(v);
		} catch {
			return; // player went away mid-fade
		}
		await new Promise((r) => setTimeout(r, stepMs));
	}
}

function duckTo(player: Player, state: DuckState, ratio: number): void {
	if (state.ducked) return;
	const cur = player.volume ?? 100;
	state.prevVolume = cur;
	state.ducked = true;
	void fadeVolume(player, cur, Math.max(1, Math.round(cur * ratio)));
}

function restoreFrom(player: Player, state: DuckState): void {
	if (!state.ducked) return;
	state.ducked = false;
	if (state.restoreTimer) {
		clearTimeout(state.restoreTimer);
		state.restoreTimer = undefined;
	}
	const back = state.prevVolume ?? 100;
	void fadeVolume(player, player.volume ?? 25, back);
}

async function editCard(
	client: Lavamusic,
	card: Card,
	ducked: boolean,
	track?: string,
	duckRatio?: number,
): Promise<void> {
	const channel = client.channels.cache.get(card.channelId);
	if (!channel || !("messages" in channel)) return;
	const message = await channel.messages.fetch(card.messageId).catch(() => null);
	if (!message) return;

	const description = ducked
		? `${card.description}\n\n📺 **廣告時段 · Ad break** — 🔉 volume ducked to ${Math.round(
				(duckRatio ?? DEFAULT_DUCK_RATIO) * 100,
			)}%${track ? ` · live stream kept (no news missed)` : ""}`
		: card.description;

	const embed = message.embeds[0]
		? EmbedBuilder.from(message.embeds[0]).setDescription(description)
		: null;

	await message
		.edit(embed ? { embeds: [embed] } : { content: description })
		.catch((error: unknown) =>
			logger.warn(`[FM] ad notice edit failed: ${error instanceof Error ? error.message : error}`),
		);
}

/** Current ad-duck state for a guild (used by the volume command). */
export function getDuckState(guildId: string): { ducked: boolean; prevVolume?: number } {
	const state = ducks.get(guildId);
	return { ducked: Boolean(state?.ducked), prevVolume: state?.prevVolume };
}

export function startTvbAdNotice(client: Lavamusic): void {
	const timer = setInterval(async () => {
		try {
			const stat = await fetchHealth();
			if (!stat?.mode) return;

			const latencyS = (stat.buffer_seconds ?? 8) + LAVALINK_LATENCY_S;

			for (const player of client.manager.players.values()) {
				if (!isTvb(player)) continue;

				const state = ducks.get(player.guildId) ?? { ducked: false };
				ducks.set(player.guildId, state);

				const mode = stat.mode;
				if (mode === "ad" && !state.ducked) {
					const ratio = stat.duck_ratio ?? DEFAULT_DUCK_RATIO;
					duckTo(player, state, ratio);
					// Fade back exactly when the listener reaches the programme end.
					if (stat.ad_end) {
						const waitMs = Math.max(0, (stat.ad_end + latencyS) * 1000 - Date.now());
						state.restoreTimer = setTimeout(() => {
							restoreFrom(player, state);
							ducks.set(player.guildId, { ducked: false });
						}, waitMs);
					}
				} else if (mode === "program" && state.ducked && !state.restoreTimer) {
					// Relay noticed the end before our timer — restore now.
					restoreFrom(player, state);
				}

				// Status line on the now-playing card (edited, not a new message).
				const card = player.get<Card>("fmCard");
				if (card) {
					const prev = lastMode.get(player.guildId);
					if (prev !== mode) {
						lastMode.set(player.guildId, mode);
						void editCard(client, card, mode === "ad", stat.track, stat.duck_ratio);
					}
				}
			}
		} catch (error) {
			logger.warn(`[FM] ad poll failed: ${error instanceof Error ? error.message : error}`);
		}
	}, POLL_MS);
	timer.unref?.();
}

/** Manual demo of the duck (r!fm ads test): fades down, waits, fades back. */
export async function testDuck(player: Player, seconds = 15): Promise<void> {
	const stat = await fetchHealth();
	const ratio = stat?.duck_ratio ?? DEFAULT_DUCK_RATIO;
	const state: DuckState = { ducked: false };
	duckTo(player, state, ratio);
	setTimeout(() => restoreFrom(player, state), seconds * 1000);
}
