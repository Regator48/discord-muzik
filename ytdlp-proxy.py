#!/usr/bin/env python3
from http.server import HTTPServer, BaseHTTPRequestHandler
import os
import subprocess
import json
import shutil
import sys
from urllib.parse import urlparse, parse_qs

# Prefer the standalone binary: ~/.local/bin/yt-dlp may be a stale pip wrapper
# that crashes with ModuleNotFoundError under the systemd user environment.
YTDLP = (
    "/usr/bin/yt-dlp"
    if os.path.exists("/usr/bin/yt-dlp")
    else (shutil.which("yt-dlp") or "/usr/bin/yt-dlp")
)
FFMPEG = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"


def get_params(path):
    return {k: v[0] for k, v in parse_qs(urlparse(path).query).items()}


def send_json(handler, code, obj):
    body = json.dumps(obj).encode()
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def yt_entries(url, limit):
    result = subprocess.run(
        [YTDLP, "--no-warnings", "--flat-playlist", "--playlist-end", str(limit),
         "--print", "%(.{id,title,duration,webpage_url,channel,thumbnail,is_live})j", url],
        capture_output=True, text=True, timeout=60
    )
    items = []
    for line in result.stdout.strip().splitlines():
        try:
            j = json.loads(line)
        except Exception:
            continue
        if not j.get("title") or not j.get("webpage_url"):
            continue
        if j.get("is_live"):
            continue
        dur = j.get("duration")
        if not isinstance(dur, (int, float)) or dur <= 0:
            continue
        items.append({
            "title": j["title"],
            "author": j.get("channel") or "YouTube",
            "duration": int(dur) * 1000,
            "pageUrl": j["webpage_url"],
            "thumbnail": j.get("thumbnail"),
        })
    return items


def _norm_tokens(text):
    import re
    return set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]+", (text or "").lower()))


def spotify_entries(url, limit):
    """Scrape the open.spotify.com embed page.

    Spotify moved the payload into <script id="__NEXT_DATA__">; the old
    "title"/"subtitle" regex now matches nothing. For a track the entity has
    title + artists[], for a playlist/album a trackList[] of {title, subtitle}.
    """
    import json
    import re
    import urllib.request as reqmod

    spotify_id = re.search(r"/(?:playlist|album|track)/([A-Za-z0-9]+)", url)
    if not spotify_id:
        return []
    item = spotify_id.group(0).lstrip("/")
    embed_url = "https://open.spotify.com/embed/" + item
    req = reqmod.Request(embed_url, headers={"User-Agent": "Mozilla/5.0"})
    html = reqmod.urlopen(req, timeout=20).read().decode("utf-8", "ignore")

    entity = None
    match = re.search(
        r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>',
        html,
        re.S,
    )
    if match:
        try:
            data = json.loads(match.group(1))
            entity = data["props"]["pageProps"]["state"]["data"]["entity"]
        except Exception:
            entity = None

    items = []
    if entity:
        if entity.get("type") == "track":
            title = entity.get("title") or entity.get("name") or ""
            artists = ", ".join(
                a.get("name", "") for a in entity.get("artists", []) if a.get("name")
            )
            if title.strip():
                items.append(
                    {
                        "title": title,
                        "artists": artists,
                        "query": f"{title} - {artists}".strip(),
                    }
                )
        else:
            for entry in entity.get("trackList") or []:
                title = (entry.get("title") or "").strip()
                artists = (entry.get("subtitle") or "").strip()
                if not title or not artists or artists == "Spotify":
                    continue
                items.append(
                    {
                        "title": title,
                        "artists": artists,
                        "query": f"{title} - {artists}".strip(),
                    }
                )
                if len(items) >= limit:
                    break

    if items:
        return items[:limit]

    # Fallback for the older embed markup.
    pairs = re.findall(r'"title":"([^"]{1,80})","subtitle":"([^"]{1,80})"', html)
    for title, artists in pairs:
        if not title.strip() or not artists.strip() or artists.strip() == "Spotify":
            continue
        items.append(
            {
                "title": title,
                "artists": artists,
                "query": f"{title} - {artists}".strip(),
            }
        )
        if len(items) >= limit:
            break
    return items




# ---------------------------------------------------------------------------
# yt-dlp resolution — shared by /resolve.
#
# YouTube's web client throttles non-PO-token googlevideo URLs to ~60-90 kbps,
# which stutters. The ANDROID client still serves the classic muxed format 18
# (mp4 360p, AAC 44kHz) at full speed, so try it first and fall back to the
# generic bestaudio. --print values come before the -g URL, so parse from the
# END of stdout (last line = URL).
YTDLP_RESOLVE_ATTEMPTS = [
    ["--extractor-args", "youtube:player_client=android", "-f", "18/best"],
    ["-f", "bestaudio"],
    ["-f", "best"],
]


def ytdlp_resolve(url):
    for extra in YTDLP_RESOLVE_ATTEMPTS:
        try:
            result = subprocess.run(
                [YTDLP, "--no-warnings", *extra, "--no-playlist",
                 "--print", "%(title)s", "--print", "%(duration)s",
                 "--print", "%(webpage_url)s", "--print", "%(abr)s", "-g", url],
                capture_output=True, text=True, timeout=90
            )
        except subprocess.TimeoutExpired:
            continue
        lines = [l for l in result.stdout.strip().split("\n") if l]
        if result.returncode != 0 or len(lines) < 5:
            continue
        stream_url = lines[-1]
        if not stream_url.startswith("http"):
            continue
        try:
            abr = int(float(lines[-2]))
        except Exception:
            abr = 0
        try:
            duration = int(float(lines[-3]))
        except Exception:
            duration = 0
        return {
            "title": " ".join(lines[:-4]),
            "duration": duration * 1000,
            "url": stream_url,
            "pageUrl": lines[-3],
            "abr": abr,
        }
    return None


class YtdlpHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = get_params(self.path)

        if self.path.startswith("/resolve"):
            url = params.get("url")
            if not url:
                return send_json(self, 400, {"error": "missing url param"})
            try:
                data = ytdlp_resolve(url)
                if data:
                    send_json(self, 200, data)
                else:
                    send_json(self, 404, {"error": "could not resolve"})
            except Exception as e:
                send_json(self, 500, {"error": str(e)})

        elif self.path.startswith("/search"):
            q = params.get("q")
            if not q:
                return send_json(self, 400, {"error": "missing q param"})
            try:
                n = max(1, min(int(params.get("n", 5)), 10))
                target = "ytsearch%d:%s" % (n, q)
                items = yt_entries(target, n)
                if items:
                    send_json(self, 200, {"results": items})
                else:
                    send_json(self, 404, {"error": "no results"})
            except Exception as e:
                send_json(self, 500, {"error": str(e)})

        elif self.path.startswith("/playlist"):
            url = params.get("url")
            if not url:
                return send_json(self, 400, {"error": "missing url param"})
            try:
                limit = max(1, min(int(params.get("limit", 50)), 100))
                items = yt_entries(url, limit)
                if items:
                    send_json(self, 200, {"title": url, "items": items})
                else:
                    send_json(self, 404, {"error": "no items"})
            except Exception as e:
                send_json(self, 500, {"error": str(e)})

        elif self.path.startswith("/spotify"):
            url = params.get("url")
            if not url:
                return send_json(self, 400, {"error": "missing url param"})
            try:
                limit = max(1, min(int(params.get("limit", 20)), 100))
                items = spotify_entries(url, limit)
                if items:
                    send_json(self, 200, {"title": url, "items": items})
                else:
                    send_json(self, 404, {"error": "no items"})
            except Exception as e:
                send_json(self, 500, {"error": str(e)})

        elif self.path.startswith("/stream"):
            url = params.get("url")
            if not url:
                return send_json(self, 400, {"error": "missing url param"})

            # Support HEAD request (Lavalink probes with HEAD first)
            if self.command == "HEAD":
                self.send_response(200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                return

            # Support Range header (Lavalink may request partial content)
            range_header = self.headers.get("Range")

            # ALWAYS use yt-dlp to get stream URL - handles all URL types reliably
            dl = ff = None
            try:
                dl = subprocess.Popen(
                    [YTDLP, "--no-warnings", "-f", "bestaudio/b", "-o", "-",
                     "--no-playlist", url],
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                ff = subprocess.Popen(
                    [FFMPEG, "-loglevel", "error", "-i", "-", "-f", "mp3",
                     "-ab", "128k", "-ac", "2", "-ar", "44100",
                     "-write_xing", "1", "-id3v2_version", "3", "-avoid_negative_ts", "make_zero", "-fflags", "+genpts", "-"],
                    stdin=dl.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                if dl:
                    dl.stdout.close()

                # Stream directly
                self.send_response(206 if range_header else 200)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()

                while True:
                    chunk = ff.stdout.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
                ff.wait()
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:
                print(f"[/stream] error: {e}", file=sys.stderr)
            finally:
                for p in (dl, ff):
                    if p and p.poll() is None:
                        p.kill()

        else:
            send_json(self, 404, {"error": "unknown endpoint"})

    def do_HEAD(self):
        params = get_params(self.path)
        if self.path.startswith("/stream"):
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            return
        # For other endpoints, delegate to GET but don't send body
        self.do_GET()

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    server = HTTPServer(("0.0.0.0", 4567), YtdlpHandler)
    print("yt-dlp proxy on :4567", file=sys.stderr)
    server.serve_forever()