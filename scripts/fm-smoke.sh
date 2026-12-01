#!/usr/bin/env bash
# scripts/fm-smoke.sh — verify the HK radio stack end-to-end WITHOUT Discord:
# relay audio for every station (bytes, decode, silence) + Lavalink loading.
# Usage: scripts/fm-smoke.sh [--quick] [--station <key>]
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

QUICK=0; ONLY=""
while (($#)); do case "$1" in
  --quick) QUICK=1 ;;
  --station) ONLY="$2"; shift ;;
  *) echo "unknown flag: $1"; exit 2 ;;
esac; shift; done

LX=http://127.0.0.1:4568
LL_AUTH=$(grep -oE 'password: "[^"]+"' lavalink/application.yml | head -1 | cut -d'"' -f2)
B64URL() { printf '%s' "$1" | base64 -w0 | tr '+/' '-_' | tr -d '='; }

# key|relay-url  (881903 needs the TS resolver; TVB uses its own route)
station_url() {
  case "$1" in
    rthk1) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradio1-live.akamaized.net/hls/live/2035313/radio1/master.m3u8')" ;;
    rthk2) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradio2-live.akamaized.net/hls/live/2040078/radio2/master.m3u8')" ;;
    rthk3) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradio3-live.akamaized.net/hls/live/2040079/radio3/master.m3u8')" ;;
    rthk4) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradio4-live.akamaized.net/hls/live/2040080/radio4/master.m3u8')" ;;
    rthk5) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradio5-live.akamaized.net/hls/live/2040081/radio5/master.m3u8')" ;;
    rthk6) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradiocnrhk-live.akamaized.net/hls/live/2046111/radiocnrhk/master.m3u8')" ;;
    rthk8) echo "$LX/radio/stream?u=$(B64URL 'https://rthkradiopth-live.akamaized.net/hls/live/2040082/radiopth/master.m3u8')" ;;
    bay)   echo "$LX/radio/stream?u=$(B64URL 'https://rthkradiocmgrgb-live.akamaized.net/hls/live/2046112/radiocmgrgb/master.m3u8')" ;;
    metro-finance) echo "$LX/radio/stream?u=$(B64URL 'https://1716664847.rsc.cdn77.org/1716664847/index.m3u8')" ;;
    metro-info)    echo "$LX/radio/stream?u=$(B64URL 'https://1603884249.rsc.cdn77.org/1603884249/index.m3u8')" ;;
    metro-plus)    echo "$LX/radio/stream?u=$(B64URL 'https://1946218710.rsc.cdn77.org/1946218710/index.m3u8')" ;;
    tvb-news) echo "$LX/tvb/stream?ch=C" ;;
    tvb-finance) echo "$LX/tvb/stream?ch=F" ;;
    cr1|cr2|cr3)
      local ch; [[ $1 == cr1 ]] && ch=881; [[ $1 == cr2 ]] && ch=903; [[ $1 == cr3 ]] && ch=864
      local src; src=$(cd bot && bun -e "import { resolve881 } from './src/utils/Radio881.ts'; process.stdout.write(await resolve881('$ch' as any))" 2>/dev/null)
      [[ -n $src ]] && echo "$LX/radio/stream?u=$(B64URL "$src")" ;;
    *) return 1 ;;
  esac
}

STATIONS=(rthk1 rthk2 rthk3 rthk4 rthk5 rthk6 rthk8 bay cr1 cr2 cr3 metro-finance metro-info metro-plus tvb-news tvb-finance)
[[ -n $ONLY ]] && STATIONS=("$ONLY")
(( QUICK )) && STATIONS=(rthk1 cr2 metro-info tvb-news)

pass=0; fail=0
printf '%-14s %-6s %-9s %-8s %s\n' STATION HTTP BYTES DECODE RESULT
for key in "${STATIONS[@]}"; do
  url=$(station_url "$key") || { printf '%-14s %-6s %-9s %-8s %s\n' "$key" - - - "FAIL (no url)"; fail=$((fail+1)); continue; }
  out=$(mktemp /tmp/opencode/smoke.XXXXXX.mp3 2>/dev/null || mktemp /tmp/smoke.XXXXXX.mp3)
  http=$(curl -s --max-time 10 -o "$out" -w '%{http_code}' "$url"); bytes=$(stat -c%s "$out" 2>/dev/null || echo 0)
  dec=FAIL; dur=$(ffprobe -hide_banner -loglevel error -show_entries format=duration -of csv=p=0 "$out" 2>/dev/null | cut -d. -f1)
  gap=$(ffmpeg -hide_banner -loglevel error -i "$out" -af silencedetect=noise=-40dB:d=1.5 -f null - 2>&1 | grep -c silence_duration || true)
  [[ ${dur:-0} -ge 6 ]] && [[ $gap -eq 0 ]] && dec=OK
  res=PASS; [[ $http == 200 && $bytes -ge 50000 && $dec == OK ]] && pass=$((pass+1)) || { res=FAIL; fail=$((fail+1)); }
  printf '%-14s %-6s %-9s %-8s %s\n' "$key" "$http" "$bytes" "${dur:-?}s" "$res (gaps=$gap)"
  rm -f "$out"
done

echo; echo "Lavalink load check (3 representative relay URLs):"
for key in rthk1 cr2 tvb-news; do
  url=$(station_url "$key"); enc=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$url")
  lt=$(curl -s -H "Authorization: $LL_AUTH" "http://127.0.0.1:2333/v4/loadtracks?identifier=$enc")
  echo "  $key: $(echo "$lt" | jq -r '"loadType=\(.loadType) isStream=\(.data.info.isStream)"' 2>/dev/null || echo "FAIL $lt")"
done

echo; echo "RESULT: $pass PASS / $fail FAIL"
(( fail == 0 ))
