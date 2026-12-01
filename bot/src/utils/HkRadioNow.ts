/**
 * "Now playing" enrichment for the `#fm` HK radio plugin.
 *
 * One public source per station group:
 *   - RTHK   — one XML timetable feed covers all 8 radio channels at once.
 *   - 881903 — one toolbar JSON covers all 3 CR channels at once.
 *   - TVB    — per-channel EPG JSON (C and F).
 *   - Metro  — no public now-playing API (checked 2026-12): always null.
 *
 * Design contract:
 *   - fail-soft: any error yields `null`; never throws, never blocks tuning.
 *   - rate-limit safe: at most ONE upstream fetch per group per 5 minutes,
 *     shared by every caller, plus in-flight de-duplication and negative
 *     caching of failures.
 */

import logger from "../structures/Logger";
import { HK_STATIONS, type HkGroup, type HkStation } from "./HkRadio";

export interface NowPlaying {
	/** Programme name as published by the station. */
	program: string;
	/** Host (881903) or producer (RTHK), when published. */
	host?: string;
	/** Programme artwork URL, when the source serves a usable one. */
	art?: string;
}

const FRESH_TTL_MS = 5 * 60_000; // one upstream fetch per group per 5 min
const MISS_TTL_MS = 60_000; // failed/empty lookups retry after a minute
const FETCH_TIMEOUT_MS = 8_000;

const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface CacheEntry {
	at: number;
	value: NowPlaying | null;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<HkGroup, Promise<Map<string, NowPlaying | null>>>();

const readCache = (key: string): NowPlaying | null | undefined => {
	const hit = cache.get(key);
	if (!hit) return undefined;
	return Date.now() - hit.at < (hit.value ? FRESH_TTL_MS : MISS_TTL_MS) ? hit.value : undefined;
};

// ── RTHK ─────────────────────────────────────────────────────────────────────
// Serves the rolling current+next schedule; one line of XML, ~24 rows.
const RTHK_FEED = "https://www.rthk.hk/feeds/timetable/radio_programme_info_2023.xml";

const RTHK_FEED_CHANNEL: Record<string, string> = {
	rthk1: "radio1",
	rthk2: "radio2",
	rthk3: "radio3",
	rthk4: "radio4",
	rthk5: "radio5",
	rthk6: "radiocnrhk", // 港聲 = CNR 香港之聲 relay
	rthk8: "pth",
	bay: "radiocmgrgb",
};

interface RthkItem {
	channel: string;
	title: string;
	producer: string;
	start: number;
	end: number;
}

function parseRthkFeed(xml: string): RthkItem[] {
	const items: RthkItem[] = [];
	for (const block of xml.matchAll(/<scheduleItem[\s\S]*?<\/scheduleItem>/g)) {
		const s = block[0];
		const cdata = (tag: string): string =>
			s.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`))?.[1]?.trim() ?? "";
		const num = (tag: string): number =>
			Number(s.match(new RegExp(`<${tag}>(\\d+)</${tag}>`))?.[1] ?? 0);
		const title = cdata("programmeTitle") || cdata("episodeTitle");
		if (!title || !num("startTime")) continue;
		items.push({
			channel: s.match(/<channel>([^<]+)<\/channel>/)?.[1] ?? "",
			title,
			producer: cdata("producer"),
			start: num("startTime"),
			end: num("endTime"),
		});
	}
	return items;
}

function pickRthk(items: RthkItem[], feedChannel: string): NowPlaying | null {
	const mine = items.filter((i) => i.channel === feedChannel);
	if (mine.length === 0) return null;
	const now = Date.now() / 1000;
	const current = mine.find((i) => i.start <= now && now < i.end);
	// The feed refreshes lazily; the most recently started item stays a good
	// answer for a short grace period instead of showing nothing.
	const latest = [...mine].filter((i) => i.start <= now).at(-1);
	const pick = current ?? (latest && now - latest.start < 900 ? latest : undefined);
	if (!pick) return null;
	// The feed's `thumbnail` paths are stale (301 to a status page): no art.
	return { program: pick.title, host: pick.producer || undefined };
}

async function fetchRthk(stations: HkStation[]): Promise<Map<string, NowPlaying | null>> {
	const out = new Map<string, NowPlaying | null>();
	const res = await fetch(`${RTHK_FEED}?ran=${Date.now()}`, {
		headers: { "User-Agent": UA },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`RTHK feed HTTP ${res.status}`);
	const items = parseRthkFeed(await res.text());
	for (const station of stations) {
		const feedChannel = RTHK_FEED_CHANNEL[station.key];
		out.set(station.key, feedChannel ? pickRthk(items, feedChannel) : null);
	}
	return out;
}

// ── 881903 ───────────────────────────────────────────────────────────────────
// Day timetable for all three channels + a server currentTimestamp.
const TOOLBAR_881 = "https://www.881903.com/api/live/toolbar";

const CR_TOOLBAR_CHANNEL: Record<string, string> = {
	"881": "1", // 雷霆881
	"903": "2", // 叱咤903
	"864": "4", // 豁達864
};

interface ToolbarProgram {
	program_name?: string;
	host_name?: string;
	start_ts?: number;
	end_ts?: number;
	keyart_url?: { src?: string };
}

function pick881(list: ToolbarProgram[]): NowPlaying | null {
	if (!Array.isArray(list) || list.length === 0) return null;
	const now = Date.now() / 1000;
	const pick = list.find((p) => (p.start_ts ?? 0) <= now && now < (p.end_ts ?? 0));
	if (!pick?.program_name) return null;
	return {
		program: pick.program_name,
		host: pick.host_name || undefined,
		art: pick.keyart_url?.src || undefined, // stream.881903.com, verified 200 image/jpeg
	};
}

async function fetch881903(stations: HkStation[]): Promise<Map<string, NowPlaying | null>> {
	const out = new Map<string, NowPlaying | null>();
	const res = await fetch(TOOLBAR_881, {
		headers: { "User-Agent": UA, Referer: "https://www.881903.com/" },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`881903 toolbar HTTP ${res.status}`);
	const body = (await res.json()) as {
		response?: { channelTimetableList?: Record<string, ToolbarProgram[]> };
	};
	const timetable = body.response?.channelTimetableList ?? {};
	for (const station of stations) {
		const ch = station.dynamic ? CR_TOOLBAR_CHANNEL[station.dynamic] : undefined;
		out.set(station.key, ch ? pick881(timetable[ch] ?? []) : null);
	}
	return out;
}

// ── TVB ──────────────────────────────────────────────────────────────────────
// Full-day EPG; `is_current` flags the on-air slot. Channel F currently
// publishes an empty program list → null.
const EPG_TVB = "https://news.tvb.com/app/public/live/epg";

interface TvbProgram {
	id?: string; // "EPG20261202_1796140800" → date + start epoch (UTC s)
	title?: { zh_hk?: string; zh_cn?: string };
	start_time?: string; // "HH:MM" Hong Kong local
	end_time?: string;
	is_current?: boolean;
	thumbnail?: string;
}

function pickTvb(programs: TvbProgram[]): NowPlaying | null {
	if (programs.length === 0) return null;
	let pick = programs.find((p) => p.is_current);
	if (!pick) {
		// Fallback when is_current is absent: compare against the start epoch
		// embedded in the id; end_time "HH:MM" is Hong Kong local time.
		const now = Date.now() / 1000;
		const HKT_OFFSET = 8 * 3600;
		pick = programs.find((p) => {
			const start = Number(p.id?.split("_")[1]);
			if (!Number.isFinite(start) || start <= 0 || start > now) return false;
			const [hh, mm] = (p.end_time ?? "").split(":").map(Number);
			if (!Number.isFinite(hh) || !Number.isFinite(mm)) return true;
			const startMin = ((start + HKT_OFFSET) % 86_400) / 60;
			let end = start + (hh * 60 + mm - startMin) * 60;
			if (end <= start) end += 86_400; // slot crosses midnight
			return now < end;
		});
	}
	const title = pick?.title?.zh_hk || pick?.title?.zh_cn;
	if (!pick || !title) return null;
	// cdn.tvb.com thumbnails are hit-or-miss; skip the generic placeholder.
	const thumb =
		pick.thumbnail && !pick.thumbnail.includes("default_program.jpg") ? pick.thumbnail : undefined;
	return { program: title, art: thumb };
}

async function fetchTvb(stations: HkStation[]): Promise<Map<string, NowPlaying | null>> {
	const out = new Map<string, NowPlaying | null>();
	for (const station of stations) {
		if (!station.tvb) continue;
		const res = await fetch(`${EPG_TVB}?channel_id=${station.tvb}`, {
			headers: { "User-Agent": UA },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!res.ok) throw new Error(`TVB epg HTTP ${res.status}`);
		const body = (await res.json()) as {
			data?: { schedule?: Array<{ programs?: TvbProgram[] }> };
		};
		const programs = body.data?.schedule?.flatMap((day) => day.programs ?? []) ?? [];
		out.set(station.key, pickTvb(programs));
	}
	return out;
}

// ── public API ───────────────────────────────────────────────────────────────

const GROUP_FETCHER: Partial<
	Record<HkGroup, (stations: HkStation[]) => Promise<Map<string, NowPlaying | null>>>
> = {
	RTHK: fetchRthk,
	"881903": fetch881903,
	TVB: fetchTvb,
	// Metro: no public now-playing API (checked 2026-12) — stays undefined.
};

/**
 * Live programme info for an HK station, or `null` when the group has no
 * source / the fetch failed. Never throws. One upstream fetch per group per
 * 5 minutes, shared across every caller.
 */
export async function getNowPlaying(station: HkStation): Promise<NowPlaying | null> {
	const cached = readCache(station.key);
	if (cached !== undefined) return cached;

	// A query for any station of a group shares the group's single fetch.
	const pending = inflight.get(station.group);
	if (pending) return (await pending).get(station.key) ?? null;

	const fetcher = GROUP_FETCHER[station.group];
	if (!fetcher) return null;
	const stations = HK_STATIONS.filter((s) => s.group === station.group);

	const job = (async () => {
		try {
			return await fetcher(stations);
		} catch (error) {
			logger.warn(
				`[FM-now] ${station.group}: ${error instanceof Error ? error.message : String(error)}`,
			);
			return new Map<string, NowPlaying | null>(stations.map((s) => [s.key, null]));
		}
	})();

	inflight.set(station.group, job);
	try {
		const results = await job;
		const at = Date.now();
		for (const [key, value] of results) cache.set(key, { at, value });
		return results.get(station.key) ?? null;
	} finally {
		inflight.delete(station.group);
	}
}

/** Rich line for an embed description, or "" when nothing is on air. */
export function formatNowPlaying(now: NowPlaying | null): string {
	if (!now) return "";
	return `\n\n📻 **${now.program}**${now.host ? ` — ${now.host}` : ""}`;
}
