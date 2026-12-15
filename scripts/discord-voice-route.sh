#!/usr/bin/env bash
# Keep Discord VOICE UDP off the Cloudflare WARP tunnel.
#
# Discord's voice media moved behind Cloudflare (c-*.discord.media -> CF IPs),
# and WARP claims the entire internet (table 65743) — so the bot's voice UDP
# gets tunneled into WARP and never reaches Discord (out-only, zero replies:
# "no sound" for everyone). Music/HTTP through WARP is unaffected.
#
# Fix: pin host-routes for the voice endpoint IPs via the physical NIC inside
# WARP's own routing table (most-specific wins). Runs every 5 min + at boot.
set -u
IFACE="${VOICE_ROUTE_IFACE:-enp8s0}"
GW="${VOICE_ROUTE_GW:-192.168.50.1}"
TABLE=65743

# Voice endpoint host from the live Lavalink voice payload, else the default set
EP=$(docker logs lavalink --since 24h 2>/dev/null | grep -oE '"endpoint":"[^"]+"' | tail -1 | cut -d'"' -f4 | cut -d: -f1)
[[ -z $EP ]] && EP="c-hkg10-398b5dad.discord.media"

changed=0
for host in "$EP" "discord.media"; do
  for ip in $(getent ahostsv4 "$host" | awk '{print $1}' | sort -u); do
    [[ $ip == 127.* || $ip == 192.168.* ]] && continue
    cur=$(ip route show table $TABLE | grep -F "$ip/" || true)
    want="$ip via $GW dev $IFACE table $TABLE"
    [[ $cur == *"$want"* ]] && continue
    ip route replace "$ip/32" via "$GW" dev "$IFACE" table $TABLE 2>/dev/null && changed=$((changed+1)) \
      && echo "routed $ip via $IFACE"
  done
done
[[ $changed -eq 0 ]] && echo "routes already correct for $EP"
