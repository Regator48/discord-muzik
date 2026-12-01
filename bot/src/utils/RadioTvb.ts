/**
 * TVB live channels (news.tvb.com), audio only.
 *
 * TVB publishes no static URL and its stream is not directly playable by
 * Lavalink: the audio rendition (`3/a128000/index_admarker.m3u8`) is
 * AES-128-encrypted HLS, and Lavaplayer 2.2.6 ships no AES support — it reads
 * ciphertext, finds no AAC frames and ends the track in silence.
 *
 * So the lx-proxy owns the whole chain now:
 *   POST news.tvb.com/app/public/live/stream/<C|F> -> signed master
 *   -> EXT-X-MEDIA TYPE=AUDIO rendition -> ffmpeg (decrypts AES) -> MP3
 * and serves a plain endless `audio/mpeg` stream at /tvb/stream?ch=<C|F>.
 *
 * The proxy re-mints the signature whenever ffmpeg dies, so signed-session
 * expiry never reaches the bot.
 */

import logger from "../structures/Logger";

const LX_PROXY_URL = process.env.LX_PROXY_URL || "http://127.0.0.1:4568";

export type TvbChannel = "C" | "F";

/** URL of the proxy's continuous MP3 restream for a TVB channel. */
export async function resolveTvb(channel: TvbChannel): Promise<string> {
	const url = `${LX_PROXY_URL}/tvb/stream?ch=${channel}`;

	// Warm the proxy side up and surface a useful error, but never block tuning on
	// it: the relay retries resolution itself (TVB occasionally throws a transient
	// TLS alert), so a failed probe here must not cancel the command.
	try {
		const probe = await fetch(`${LX_PROXY_URL}/tvb/url?ch=${channel}`, {
			signal: AbortSignal.timeout(12_000),
		});
		if (!probe.ok) {
			const body = (await probe.json().catch(() => ({}))) as { error?: string };
			logger.warn(
				`[FM] TVB probe ${channel}: ${body.error || `HTTP ${probe.status}`} (relay will retry)`,
			);
		}
	} catch (error) {
		logger.warn(
			`[FM] TVB probe ${channel} failed: ${error instanceof Error ? error.message : String(error)} (relay will retry)`,
		);
	}
	return url;
}
