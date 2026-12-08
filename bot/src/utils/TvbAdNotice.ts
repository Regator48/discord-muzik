/**
 * Posts a short notice in the radio's text channel when the TVB relay switches
 * into (or out of) an ad break, including the track that replaced the ads.
 *
 * The relay exposes its live state on /health (`stations["tvb:X"].mode|track`),
 * so the bot just polls it while a TVB station is tuned.
 */
import type { Player } from "lavalink-client";
import type { Lavamusic } from "../structures/index";
import logger from "../structures/Logger";

const PROXY = process.env.LX_PROXY_URL ?? "http://lx-proxy:4568";
const POLL_MS = 5000;

interface TvbStat {
	mode?: string;
	track?: string;
}

/** last mode we posted about, per guild (undefined = not observed yet) */
const lastMode = new Map<string, string>();

async function fetchTvbStat(): Promise<TvbStat | null> {
	try {
		const res = await fetch(`${PROXY}/health`, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return null;
		const data = (await res.json()) as { stations?: Record<string, TvbStat> };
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

export function startTvbAdNotice(client: Lavamusic): void {
	const timer = setInterval(async () => {
		try {
			const stat = await fetchTvbStat();
			if (!stat?.mode) return;

			for (const player of client.manager.players.values()) {
				if (!isTvb(player) || !player.textChannelId) continue;

				const prev = lastMode.get(player.guildId);
				if (prev === stat.mode) continue;
				lastMode.set(player.guildId, stat.mode);

				// First observation after a tune: remember it, don't announce.
				if (prev === undefined) continue;

				const channel = client.channels.cache.get(player.textChannelId);
				if (!channel || !("send" in channel)) continue;

				const content =
					stat.mode === "ad"
						? `📺 **廣告時段 · Ad break** — playing 🎵 **${stat.track ?? "music"}**`
						: "📻 **廣告完結 · Back to TVB News**";

				await (channel as { send: (p: { content: string }) => Promise<unknown> })
					.send({ content })
					.catch((error: unknown) =>
						logger.warn(`[FM] ad notice failed: ${error instanceof Error ? error.message : error}`),
					);
			}
		} catch (error) {
			logger.warn(`[FM] ad notice poll failed: ${error instanceof Error ? error.message : error}`);
		}
	}, POLL_MS);
	timer.unref?.();
}
