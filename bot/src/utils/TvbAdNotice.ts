/**
 * Edits the radio's "now playing" card when the TVB relay switches into (or out
 * of) an ad break, instead of posting a new message every time.
 *
 * The relay exposes its live state on /health (`stations["tvb:X"].mode|track`);
 * FmRadio stores the card (`fmCard`: channelId/messageId/base description) on
 * the player when it tunes.
 */
import { EmbedBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import type { Lavamusic } from "../structures/index";
import logger from "../structures/Logger";

const PROXY = process.env.LX_PROXY_URL ?? "http://lx-proxy:4568";
const POLL_MS = 5000;

interface Card {
	channelId: string;
	messageId: string;
	description: string;
}

interface TvbStat {
	mode?: string;
	track?: string;
}

/** last mode we applied, per guild (undefined = not observed yet) */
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

async function editCard(client: Lavamusic, card: Card, stat: TvbStat): Promise<boolean> {
	const channel = client.channels.cache.get(card.channelId);
	if (!channel || !("messages" in channel)) return false;

	const message = await channel.messages.fetch(card.messageId).catch(() => null);
	if (!message) return false;

	const description =
		stat.mode === "ad"
			? `${card.description}\n\n📺 **廣告時段 · Ad break** — playing 🎵 **${stat.track ?? "music"}**`
			: card.description;

	const embed = message.embeds[0]
		? EmbedBuilder.from(message.embeds[0]).setDescription(description)
		: null;

	try {
		await message.edit(embed ? { embeds: [embed] } : { content: description });
		return true;
	} catch (error) {
		logger.warn(`[FM] ad notice edit failed: ${error instanceof Error ? error.message : error}`);
		return false;
	}
}

export function startTvbAdNotice(client: Lavamusic): void {
	const timer = setInterval(async () => {
		try {
			const stat = await fetchTvbStat();
			if (!stat?.mode) return;

			for (const player of client.manager.players.values()) {
				if (!isTvb(player)) continue;

				const prev = lastMode.get(player.guildId);
				if (prev === stat.mode) continue;
				lastMode.set(player.guildId, stat.mode);

				// First observation after a tune: remember it, don't edit.
				if (prev === undefined) continue;

				const card = player.get<Card>("fmCard");
				if (!card) continue;

				await editCard(client, card, stat);
			}
		} catch (error) {
			logger.warn(`[FM] ad notice poll failed: ${error instanceof Error ? error.message : error}`);
		}
	}, POLL_MS);
	timer.unref?.();
}
