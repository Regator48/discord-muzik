# discord-muzik

A [Lavamusic](https://github.com/bongodevs/lavamusic) fork. Besides the usual YouTube / Spotify / SoundCloud playback, it adds:

- **Chinese music** search & playback (QQ / NetEase / KuWo / KuGou / Migu) via a local `lx-proxy` (`r!lx`)
- **Live Hong Kong radio & TV news audio** — 16 stations (`r!fm`)

## Hong Kong FM / TVB radio (`fm`)

Tunes the bot's voice channel to 16 live HK stations (RTHK · 商業電台 881903 · 新城 Metro · TVB audio-only news). Both the prefix command (`fm`, alias `hkfm`) and slash `/fm` work. This deployment's prefix is `r!`; the in-code help strings use `#fm`-style examples — substitute your prefix.

| #  | Key              | Station                              | Group  | Programming            |
|----|------------------|--------------------------------------|--------|------------------------|
| 1  | `rthk1`          | RTHK Radio 1 · 香港電台第一台          | RTHK   | 時事 · 資訊 · 廣東話      |
| 2  | `rthk2`          | RTHK Radio 2 · 香港電台第二台          | RTHK   | 流行音樂 · 青年          |
| 3  | `rthk3`          | RTHK Radio 3 · 香港電台第三台          | RTHK   | English · News & Talk  |
| 4  | `rthk4`          | RTHK Radio 4 · 香港電台第四台          | RTHK   | 古典音樂 · 文化          |
| 5  | `rthk5`          | RTHK Radio 5 · 香港電台第五台          | RTHK   | 教育 · 體育 · 戲曲       |
| 6  | `rthk6`          | RTHK Radio 6 · 香港電台第六台（港聲）   | RTHK   | 中央人民廣播電台轉播       |
| 7  | `rthk8`          | RTHK Putonghua · 香港電台普通話台      | RTHK   | 普通話 · 財經            |
| 8  | `bay`            | RTHK Bay Area · 大灣區之聲（轉播）      | RTHK   | CMG 大灣區之聲 · HLS only |
| 9  | `cr1`            | CR 881 · 雷霆881                     | 881903 | 商業電台一台 · 時事       |
| 10 | `cr2`            | CR 903 · 叱咤903                     | 881903 | 商業電台二台 · 音樂       |
| 11 | `cr3`            | CR AM864 · 豁達864                   | 881903 | 商業電台三台 · AM864     |
| 12 | `metro-finance`  | Metro Finance · 新城財經台             | Metro  | FM 104 · 財經           |
| 13 | `metro-info`     | Metro Info · 新城知訊台               | Metro  | FM 99.7 · 資訊娛樂       |
| 14 | `metro-plus`     | Metro Plus · 新城采訊台               | Metro  | AM 1044                |
| 15 | `tvb-news`       | TVB News · 無綫新聞台 83台             | TVB    | 24小時新聞直播 · 聲音      |
| 16 | `tvb-finance`    | TVB Finance · 無綫財經                | TVB    | 財經直播 · 聲音          |

**Commands** — `r!fm` opens the station list with an interactive picker:

- `r!fm <n | key | alias>` — e.g. `r!fm 2`, `r!fm 903`, `r!fm rthk3`, `r!fm tvb`, `r!fm 83`
- `r!fm stop` — end the radio (bot stays in voice; `r!leave` disconnects)
- `r!fm status` — show what's on air

**Audio flow** — Lavalink never touches the raw upstreams. The bot queues the station as an `http`-source track pointing at lx-proxy, where ffmpeg pulls the stream (HLS or ICY), selects the audio rendition (`-map 0:a:0`) and transcodes to one continuous 128 kbps / 44.1 kHz MP3 that Lavalink plays like a plain radio feed. Static RTHK/Metro URLs are base64url-encoded into `GET /radio/stream?u=…`; TVB uses `GET /tvb/stream?ch=C|F`. The relay answers 200 only once ffmpeg has produced audio — a dead upstream yields **503** instead of a loaded-but-silent track.

**AES-128 limitation** — Lavaplayer 2.2.6 has no AES-128 HLS support (and stutters on 8 s segments). TVB's audio rendition (`3/a128000/index_admarker.m3u8`) is AES-128-encrypted: fed straight to Lavalink the track reads ciphertext and ends in silence. ffmpeg understands the AES key, so the proxy decrypts; every station is relayed for uniform behaviour.

**881903 resolver** — `resolve881()` fetches `https://www.881903.com/live/<ch>`, decodes two base64 `window.vm.$initData` fragments into a single-use `playlist.js` URL, then evaluates a vendored copy of the site's `atob2` webpack chunk to rebuild the edge-ts m3u8. Links are signed per session, so a fresh URL is minted at every tune-in (60 s cache). If a stream drops, the bot auto-retunes with backoff (5 s → 60 s, max 10 attempts), rotating the station's fallback URLs.

**TVB resolver** — lx-proxy does `POST news.tvb.com/app/public/live/stream/<C|F>` for a signed master. It deliberately does *not* follow the CDN redirect in Python (intermittent `SSLV3_ALERT_HANDSHAKE_FAILURE`) — ffmpeg follows it instead. URLs are cached 10 min and re-minted whenever ffmpeg dies, so signature expiry never reaches the bot; the bot's `/tvb/url` probe only warms the cache and never blocks tuning.

## Self-hosting

**Prerequisites** — Docker + Compose; a Discord application (token + client ID; Spotify keys optional); Python 3 with **`yt-dlp`** and **`ffmpeg`** on the host for the ytdlp-proxy — it is *not* part of `docker-compose.yml`. Start it with `python3 ytdlp-proxy.py` (listens on `127.0.0.1:4567`) or build the standalone image in `ytdlp-service/` (installs both). Keep yt-dlp current: Lavalink's YouTube plugin (1.18.2) can no longer decipher YouTube's player JS, so YouTube lookups are resolved through yt-dlp instead.

`docker compose up -d` brings up three services, all `network_mode: host`: **lavalink** (`:2333`, 2 GB heap, config in `lavalink/application.yml`), **lx-proxy** (built from `./lx-proxy`, `:4568`, env from `lx-proxy/.env`) and **music-bot** (built from `./bot`, env from `bot/.env`).

```bash
cp bot/.env.example bot/.env          # fill in credentials
cp lx-proxy/.env.example lx-proxy/.env
docker compose up -d
```

Required env in `bot/.env` (`YTDLP_PROXY`, `LX_PROXY_URL`, `DATABASE_URL` are already set in `docker-compose.yml`):

| Var            | Notes                                                                                         |
|----------------|-----------------------------------------------------------------------------------------------|
| `TOKEN`        | Discord bot token                                                                             |
| `NODES`        | Lavalink node list — with the `botnet` bridge network use `"host":"lavalink"` (the service name), port `2333` |
| `YTDLP_PROXY`  | `http://127.0.0.1:4567` — host-side ytdlp-proxy                                               |
| `LX_PROXY_URL` | `http://127.0.0.1:4568` — lx-proxy search / relay API                                         |
| `DATABASE_URL` | `file:/app/data/lavamusic.db` — SQLite now lives on the named `bot-data` volume, surviving rebuilds |

After first start, run `r!deploy` in any channel to sync slash commands, then invite the bot with the OAuth2 URL (scopes `bot applications.commands`).

## Architecture

```
Discord (voice + text)
  │  r!fm / r!lx / play
  ▼
music-bot (Lavamusic fork, TS) ── yt-dlp lookups (/resolve, /search) ──▶ ytdlp-proxy :4567 (host process)
  │ queues station as Lavalink "http" track                             yt-dlp + ffmpeg
  ▼
Lavalink :2333 ── fetches the relay URL ──▶ lx-proxy :4568 (python + ffmpeg)
                                              ├─ /radio/stream?u=<base64url>  ← RTHK (Akamai HLS / stm.rthk.hk ICY),
                                              │                                 Metro (cdn77 HLS)
                                              ├─ /tvb/stream?ch=C|F           ← TVB API → ffmpeg (AES-128 decrypt)
                                              └─ 881903: signed URL minted by music-bot, then relayed
                                              ▼
                                   continuous 128 kbps MP3 → Lavalink → Discord voice
```

## Troubleshooting

Follow the radio stack (`[FM]` = bot tune/retune events, `[relay]` = lx-proxy restreamer):

```bash
docker compose logs -f lx-proxy music-bot | grep -E "\[FM\]|\[relay\]"
```

| Symptom | Check |
| --- | --- |
| Dead lx-proxy at boot | `docker compose logs music-bot \| grep pre-flight` → look for `lx-proxy: DOWN` |
| Relay health / per-station counters | `curl -s http://127.0.0.1:4568/health \| jq .stations` |
| Station drops but recovers | `grep "\[FM\] status"` — expect `retuned` lines, not `give-up` |
| Bot can't reach Lavalink | `docker compose logs music-bot \| grep pre-flight` → `lavalink: DOWN` |
| YouTube search/play fails | Lavalink log shows a `SignatureCipherManager error` — ensure ytdlp-proxy is up on `:4567` and yt-dlp is updated |

## Maintenance scripts

- `scripts/deploy.sh` — the safe update procedure (codegen → typecheck → tag `:rollback` → build → **DB snapshot** → recreate → verify → health checks). `--rollback` retags and recreates.
- `scripts/fm-smoke.sh` — verify every radio station end-to-end without Discord (`--quick` for 4 stations, `--station <key>` for one).

## Credits

Forked from [Lavamusic](https://github.com/bongodevs/lavamusic) — see `bot/LICENSE` for that project's license terms. The HK radio additions (`bot/src/utils/HkRadio*`, `bot/src/utils/Radio*`, `bot/src/commands/music/FmRadio.ts`, `lx-proxy`) are the fork's own work.
