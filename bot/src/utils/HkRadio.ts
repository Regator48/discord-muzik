import type { Player, Track } from "lavalink-client";
import type Lavamusic from "../structures/Lavamusic";
import logger from "../structures/Logger";
import { type CrChannel, resolve881 } from "./Radio881";
import { resolveTvb, type TvbChannel } from "./RadioTvb";
import { forceVoiceRejoin } from "./VoiceStateCache";

export type HkGroup = "RTHK" | "881903" | "Metro" | "TVB";

export interface HkStation {
	/** Stable id used by `#fm <key>` and stored in the player state. */
	key: string;
	name: string;
	nameEn: string;
	group: HkGroup;
	desc: string;
	/** Playable URLs, primary first. Empty when the URL must be minted per session. */
	urls: string[];
	/** 881903 channels need a freshly signed HLS URL on every tune-in. */
	dynamic?: CrChannel;
	/** TVB live channels expose only a signed session URL; resolved per tune-in. */
	tvb?: TvbChannel;
}

export const HK_STATIONS: HkStation[] = [
	{
		key: "rthk1",
		name: "香港電台第一台",
		nameEn: "RTHK Radio 1",
		group: "RTHK",
		desc: "時事 · 資訊 · 廣東話",
		urls: [
			"https://rthkradio1-live.akamaized.net/hls/live/2035313/radio1/master.m3u8",
			"http://stm.rthk.hk/radio1",
		],
	},
	{
		key: "rthk2",
		name: "香港電台第二台",
		nameEn: "RTHK Radio 2",
		group: "RTHK",
		desc: "流行音樂 · 青年",
		urls: [
			"https://rthkradio2-live.akamaized.net/hls/live/2040078/radio2/master.m3u8",
			"http://stm.rthk.hk/radio2",
		],
	},
	{
		key: "rthk3",
		name: "香港電台第三台",
		nameEn: "RTHK Radio 3",
		group: "RTHK",
		desc: "English · News & Talk",
		urls: [
			"https://rthkradio3-live.akamaized.net/hls/live/2040079/radio3/master.m3u8",
			"http://stm.rthk.hk/radio3",
		],
	},
	{
		key: "rthk4",
		name: "香港電台第四台",
		nameEn: "RTHK Radio 4",
		group: "RTHK",
		desc: "古典音樂 · 文化",
		urls: [
			"https://rthkradio4-live.akamaized.net/hls/live/2040080/radio4/master.m3u8",
			"http://stm.rthk.hk/radio4",
		],
	},
	{
		key: "rthk5",
		name: "香港電台第五台",
		nameEn: "RTHK Radio 5",
		group: "RTHK",
		desc: "教育 · 體育 · 戲曲",
		urls: [
			"https://rthkradio5-live.akamaized.net/hls/live/2040081/radio5/master.m3u8",
			"http://stm.rthk.hk/radio5",
		],
	},
	{
		key: "rthk6",
		name: "香港電台第六台（港聲）",
		nameEn: "RTHK Radio 6",
		group: "RTHK",
		desc: "中央人民廣播電台轉播",
		urls: [
			"https://rthkradiocnrhk-live.akamaized.net/hls/live/2046111/radiocnrhk/master.m3u8",
			"http://stm.rthk.hk/radiocnrhk",
		],
	},
	{
		key: "rthk8",
		name: "香港電台普通話台",
		nameEn: "RTHK Putonghua",
		group: "RTHK",
		desc: "普通話 · 財經",
		urls: [
			"https://rthkradiopth-live.akamaized.net/hls/live/2040082/radiopth/master.m3u8",
			"http://stm.rthk.hk/radiopth",
		],
	},
	{
		key: "bay",
		name: "大灣區之聲（轉播）",
		nameEn: "RTHK Bay Area",
		group: "RTHK",
		desc: "CMG 大灣區之聲 · HLS only",
		urls: ["https://rthkradiocmgrgb-live.akamaized.net/hls/live/2046112/radiocmgrgb/master.m3u8"],
	},
	{
		key: "cr1",
		name: "雷霆881",
		nameEn: "CR 881",
		group: "881903",
		desc: "商業電台一台 · 時事",
		urls: [],
		dynamic: "881",
	},
	{
		key: "cr2",
		name: "叱咤903",
		nameEn: "CR 903",
		group: "881903",
		desc: "商業電台二台 · 音樂",
		urls: [],
		dynamic: "903",
	},
	{
		key: "cr3",
		name: "豁達864",
		nameEn: "CR AM864",
		group: "881903",
		desc: "商業電台三台 · AM864",
		urls: [],
		dynamic: "864",
	},
	{
		key: "metro-finance",
		name: "新城財經台",
		nameEn: "Metro Finance",
		group: "Metro",
		desc: "FM 104 · 財經",
		urls: ["https://1716664847.rsc.cdn77.org/1716664847/index.m3u8"],
	},
	{
		key: "metro-info",
		name: "新城知訊台",
		nameEn: "Metro Info",
		group: "Metro",
		desc: "FM 99.7 · 資訊娛樂",
		urls: ["https://1603884249.rsc.cdn77.org/1603884249/index.m3u8"],
	},
	{
		key: "metro-plus",
		name: "新城采訊台",
		nameEn: "Metro Plus",
		group: "Metro",
		desc: "AM 1044",
		urls: ["https://1946218710.rsc.cdn77.org/1946218710/index.m3u8"],
	},
	{
		key: "tvb-news",
		name: "無綫新聞台 83台",
		nameEn: "TVB News",
		group: "TVB",
		desc: "24小時新聞直播 · 聲音",
		urls: [],
		tvb: "C",
	},
	{
		key: "tvb-finance",
		name: "無綫財經",
		nameEn: "TVB Finance",
		group: "TVB",
		desc: "財經直播 · 聲音",
		urls: [],
		tvb: "F",
	},
];

const GROUP_LABEL: Record<HkGroup, string> = {
	RTHK: "香港電台 RTHK",
	"881903": "商業電台 881903",
	Metro: "新城廣播 Metro Radio",
	TVB: "無綫電視 TVB",
};

export const GROUP_EMOJI: Record<HkGroup, string> = {
	RTHK: "📻",
	"881903": "🎙️",
	Metro: "📡",
	TVB: "📺",
};

export interface FmState {
	key: string;
	urls: string[];
	index: number;
	attempts: number;
	tunedAt: number;
	retuning?: boolean;
}

/** "RTHK Radio 1 · 香港電台第一台" */
export const stationLabel = (station: HkStation): string => `${station.nameEn} · ${station.name}`;

/** Public page shown in embeds (keeps the LAN relay URL out of Discord). */
const stationHomepage = (station: HkStation): string => {
	switch (station.group) {
		case "RTHK":
			return "https://www.rthk.hk/radio";
		case "881903":
			return "https://www.881903.com/live";
		case "Metro":
			return "https://www.metroradio.com.hk/";
		case "TVB":
			return "https://news.tvb.com/tc/live";
	}
};

/** Resolve `#fm` arguments: 1-based number, station key, or a name fragment. */
export function findStation(query: string): HkStation | null {
	const q = query.trim().toLowerCase().replace(/^#/, "");
	if (!q) return null;

	const byNumber = Number(q);
	if (Number.isInteger(byNumber) && byNumber >= 1 && byNumber <= HK_STATIONS.length) {
		return HK_STATIONS[byNumber - 1];
	}

	const byKey = HK_STATIONS.find((s) => s.key === q);
	if (byKey) return byKey;

	const compact = q.replace(/[\s_-]/g, "");
	const alias: Record<string, string> = {
		r1: "rthk1",
		r2: "rthk2",
		r3: "rthk3",
		r4: "rthk4",
		r5: "rthk5",
		r6: "rthk6",
		r8: "rthk8",
		radio1: "rthk1",
		radio2: "rthk2",
		radio3: "rthk3",
		radio4: "rthk4",
		radio5: "rthk5",
		pth: "rthk8",
		putonghua: "rthk8",
		"881": "cr1",
		"903": "cr2",
		"864": "cr3",
		cr881: "cr1",
		cr903: "cr2",
		cr864: "cr3",
		tvb: "tvb-news",
		tvbnews: "tvb-news",
		"tvb-news": "tvb-news",
		"83": "tvb-news",
		新聞台: "tvb-news",
		tvbfinance: "tvb-finance",
		tvbfin: "tvb-finance",
		mf: "metro-finance",
		finance: "metro-finance",
		info: "metro-info",
		plus: "metro-plus",
	};
	if (alias[compact]) return HK_STATIONS.find((s) => s.key === alias[compact]) ?? null;

	return (
		HK_STATIONS.find(
			(s) =>
				s.nameEn.toLowerCase().replace(/[\s-]/g, "").includes(compact) ||
				s.name.replace(/\s/g, "").includes(q.replace(/\s/g, "")) ||
				s.key.includes(compact),
		) ?? null
	);
}

/** A signed 881903 URL expires, so it is minted at every tune-in. */
export const LX_PROXY_URL = process.env.LX_PROXY_URL || "http://127.0.0.1:4568";

/**
 * Lavaplayer's HLS live handling stutters on 8 s segments, and it cannot do
 * AES at all. Every radio source is therefore restreamed by lx-proxy/ffmpeg
 * into one continuous MP3 that Lavalink treats like a plain radio feed.
 */
export function relayUrl(source: string): string {
	const encoded = Buffer.from(source, "utf8").toString("base64url");
	return `${LX_PROXY_URL}/radio/stream?u=${encoded}`;
}

export async function stationStreamUrls(station: HkStation): Promise<string[]> {
	if (station.tvb) return [await resolveTvb(station.tvb)];
	if (station.dynamic) {
		const url = await resolve881(station.dynamic);
		return [relayUrl(url)];
	}
	return station.urls.map(relayUrl);
}

function stampStation(track: Track, station: HkStation): void {
	track.info.title = stationLabel(station);
	track.info.author = GROUP_LABEL[station.group];
	track.info.isStream = true;
	track.info.duration = 0;
	// The real relay URL stays in player state only; the public embed would
	// otherwise expose 127.0.0.1:4568 and the (short-lived) signed upstream URL.
	track.info.uri = stationHomepage(station);
	track.pluginInfo = track.pluginInfo ?? {};
	track.pluginInfo.clientData = {
		...(track.pluginInfo.clientData ?? {}),
		hkFm: { key: station.key, name: station.name, nameEn: station.nameEn, group: station.group },
	};
}

export interface TuneResult {
	ok: boolean;
	error?: string;
	streamUrl?: string;
}

/**
 * Tune a player to an HK station. Replaces whatever is playing and marks the
 * player as a radio session so autoplay leaves it alone.
 */
export async function tuneStation(
	client: Lavamusic,
	player: Player,
	station: HkStation,
	requester: unknown,
): Promise<TuneResult> {
	let urls: string[];
	try {
		urls = await stationStreamUrls(station);
		logger.info(`[FM] ${station.key}: ${urls.length} source(s) -> ${urls[0]?.slice(0, 90)}`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		logger.error(`[FM] ${station.key}: resolve failed: ${message}`);
		return { ok: false, error: message };
	}

	if (player.get("fmTuning")) {
		return { ok: false, error: "Another station is still tuning, try again in a second." };
	}
	player.set("fmTuning", true);
	try {
		for (let index = 0; index < urls.length; index++) {
			const url = urls[index];
			try {
				const result = await client.manager.search({ query: url, source: "http" }, requester);
				const track = result?.tracks?.[0];
				if (!track) {
					logger.warn(
						`[FM] ${station.key}: Lavalink returned no track (loadType=${result?.loadType ?? "?"}) for ${url.slice(0, 80)}`,
					);
					continue;
				}

				stampStation(track, station);
				// stopPlaying() only PATCHes {"track":null}; it leaves queue.current and
				// the client-local `playing` flag stale-true. Both must be cleared or
				// `if (!player.playing) play()` below is skipped and the new track is
				// never PATCHed to Lavalink (that was the "no sound" bug).
				if (player.queue.current || player.playing) {
					await player.stopPlaying(true, false);
					player.queue.current = null;
					player.playing = false;
				} else {
					player.queue.tracks.splice(0, player.queue.tracks.length);
				}
				player.set("autoplay", false);
				player.set("fm", {
					key: station.key,
					urls,
					index,
					attempts: 0,
					tunedAt: Date.now(),
				} as FmState);
				logger.info(
					`[FM] ${station.key}: queueing "${track.info.title}" connected=${player.connected} playing=${player.playing} queue=${player.queue.tracks.length}`,
				);
				await player.queue.add(track);
				// Gate on queue.current, never on the stale `playing` flag: queue.add()
				// never PATCHes, play() is the only call that sends the track.
				if (!player.queue.current) await player.play({ paused: false });
				logger.info(
					`[FM] tuned ${station.key} (guild ${player.guildId}) playing=${player.playing}`,
				);
				return { ok: true, streamUrl: url };
			} catch (error) {
				logger.error(
					`[FM] ${station.key}: play attempt failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	} finally {
		player.set("fmTuning", null);
	}
	return { ok: false, error: "All stream URLs for this station failed to load." };
}

/**
 * If the voice handshake didn't complete (stale session, WS flap, channel
 * change), the track sits queued with no voice. Force a gateway-level
 * leave+re-join so Discord re-sends the handshake, then nudge playback.
 * Runs 2.5 s after the tune so the normal handshake gets the first chance.
 */
export function scheduleVoiceRecovery(client: Lavamusic, player: Player): void {
	if (player.voice?.token) return;
	setTimeout(async () => {
		try {
			if (player.voice?.token || !player.voiceChannelId) return;
			logger.warn(`[FM] ${player.guildId}: no voice token after join — forcing voice re-handshake`);
			forceVoiceRejoin(client, player);
			await new Promise((r) => setTimeout(r, 1500));
			if (!player.playing && player.queue.current) {
				await player.play({ paused: false });
				logger.info(`[FM] ${player.guildId}: playback nudged after voice re-handshake`);
			}
		} catch (error) {
			logger.warn(
				`[FM] voice recovery failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}, 2500);
}

/** Stop the radio without leaving the voice channel. */
export async function stopRadio(player: Player): Promise<void> {
	player.set("fm", null);
	player.queue.tracks.splice(0, player.queue.tracks.length);
	await player.stopPlaying(true, false);
}

const RETUNE_STEPS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
const MAX_RETUNE_ATTEMPTS = 10;

/**
 * Called from the manager's trackError/trackStuck listeners. Re-tunes the same
 * station on a backoff, rotating through its fallback URLs, so a dropped HLS
 * edge self-heals instead of ending the session.
 */
export function retuneStation(client: Lavamusic, player: Player): void {
	const state = player.get<FmState>("fm");
	if (!state || state.retuning) return;
	// Ignore the stale STOPPED event of a track we just replaced (and the echo of a
	// successful re-tune) so a station switch cannot trigger a second re-tune.
	if (Date.now() - state.tunedAt < 8_000) return;
	if (player.get("fmTuning")) return;

	const station = HK_STATIONS.find((s) => s.key === state.key);
	if (!station) {
		player.set("fm", null);
		return;
	}
	if (state.attempts >= MAX_RETUNE_ATTEMPTS) {
		player.set("fm", null);
		logger.warn(
			`[FM] status: give-up ${station.key} (guild ${player.guildId}) after ${state.attempts} attempts`,
		);
		const channel = player.textChannelId
			? client.channels.cache.get(player.textChannelId)
			: undefined;
		if (channel && "send" in channel) {
			void (channel as { send: (content: string) => Promise<unknown> })
				.send(
					`📴 ${stationLabel(station)} dropped and could not be restored. Run \`#fm\` to retune.`,
				)
				.catch((error: unknown) =>
					logger.warn(
						`[FM] give-up notice failed: ${error instanceof Error ? error.message : error}`,
					),
				);
		}
		return;
	}

	const next = { ...state, attempts: state.attempts + 1, retuning: true };
	logger.warn(`[FM] retune ${state.key} attempt ${next.attempts} (guild ${player.guildId})`);
	player.set("fm", next);
	const delay = RETUNE_STEPS_MS[Math.min(state.attempts, RETUNE_STEPS_MS.length - 1)];

	setTimeout(async () => {
		const current = player.get<FmState>("fm");
		if (!current || current.key !== station.key) return;

		let urls: string[];
		try {
			urls = await stationStreamUrls(station);
		} catch (error) {
			logger.error(
				`[FM] ${station.key}: retune resolve failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			player.set("fm", { ...current, retuning: false });
			retuneStation(client, player);
			return;
		}

		for (let offset = 1; offset <= urls.length; offset++) {
			const index = (current.index + offset) % urls.length;
			try {
				const result = await client.manager.search(
					{ query: urls[index], source: "http" },
					player.queue.current?.requester ?? null,
				);
				const track = result?.tracks?.[0];
				if (!track) continue;
				stampStation(track, station);
				await player.stopPlaying(true, false);
				player.queue.current = null;
				player.playing = false;
				await player.queue.add(track);
				if (!player.queue.current) await player.play({ paused: false });
				scheduleVoiceRecovery(client, player);
				player.set("fm", {
					key: station.key,
					urls,
					index,
					attempts: 0,
					tunedAt: Date.now(),
				} as FmState);
				logger.info(
					`[FM] status: retuned ${station.key} (guild ${player.guildId}) via ${urls[index].slice(0, 80)}`,
				);
				return;
			} catch (error) {
				logger.warn(
					`[FM] ${station.key}: retune attempt on ${urls[index].slice(0, 60)} failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		player.set("fm", { ...current, retuning: false });
		retuneStation(client, player);
	}, delay);
}
