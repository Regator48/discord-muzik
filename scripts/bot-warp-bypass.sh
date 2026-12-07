#!/usr/bin/env bash
# Exempt the bot's containers (music-bot, lavalink, lx-proxy) from the Cloudflare
# WARP tunnel. Discord's voice media is Cloudflare-fronted; WARP captures all
# traffic to it (table 65743) and the voice UDP dies silently ("no sound").
#
# Mechanism: WARP's own split-tunnel mark. Packets marked 0x100cf are excluded
# from the tunnel by WARP's own ip rule ("not fwmark 0x100cf lookup 65743") and
# egress via the physical NIC. We set that mark on packets coming from the
# bot containers' cgroups (iptables -m cgroup --path), so ONLY the bot bypasses
# WARP — the rest of the system keeps the tunnel.
#
# Re-applies every minute (docker recreates change the cgroup path).
#
# Source-based policy routing: the botnet subnet (172.31.0.0/24) always uses
# the main table (direct egress via the physical NIC), so the bot's traffic —
# including lavalink's voice UDP — never enters the WARP tunnel. Rule priority
# 99 sits above WARP's 4999/5270. Re-applied at boot by the systemd unit.
if ! ip rule show | grep -q "priority 99 from 172.31.0.0/24"; then
  ip rule add priority 99 from 172.31.0.0/24 lookup main && echo "ip rule: 172.31.0.0/24 -> main"
fi
#
# Containers now run on the `botnet` docker bridge (NOT host networking), so
# their traffic is FORWARDED by the host. WARP's ip rules would capture
# forwarded traffic too (rule 4999: unmarked -> table 65743), so mark it in
# PREROUTING on the botnet bridge with WARP's own bypass mark.
BOTNET_IF=$(ip link | grep -F "br-$(docker network inspect ${COMPOSE_PROJECT_NAME:-discord-bot}_botnet -f '{{.Id}}' | cut -c1-12)" | cut -d: -f2 | tr -d ' ' | head -1)
if [[ -n ${BOTNET_IF:-} ]]; then
  if ! iptables -t mangle -C PREROUTING -i "$BOTNET_IF" -j MARK --set-xmark $MARK/0xffffffff 2>/dev/null; then
    iptables -t mangle -A PREROUTING -i "$BOTNET_IF" -j MARK --set-xmark $MARK/0xffffffff \
      && echo "PREROUTING marked on $BOTNET_IF"
  fi
  if ! ip6tables -t mangle -C PREROUTING -i "$BOTNET_IF" -j MARK --set-xmark $MARK/0xffffffff 2>/dev/null; then
    ip6tables -t mangle -A PREROUTING -i "$BOTNET_IF" -j MARK --set-xmark $MARK/0xffffffff
  fi
fi
set -u
CONTAINERS="${BOT_WARP_BYPASS_CONTAINERS:-music-bot lavalink lx-proxy}"
MARK="0x100cf"


# WARP's own nftables firewall has policy drop on output/input and only
# accepts traffic through the tunnel. Let the marked (bot) packets out and
# let their replies back in. warp-svc rewrites this table on reconnects, so
# the timer re-adds these every run.
if command -v nft >/dev/null; then
  if ! nft list chain inet cloudflare-warp output 2>/dev/null | grep -q "meta mark 0x100cf"; then
    nft insert rule inet cloudflare-warp output meta mark 0x100cf accept \
      && echo "nft: output accept for mark 0x100cf"
  fi
  if ! nft list chain inet cloudflare-warp input 2>/dev/null | grep -q "ct state established,related"; then
    nft insert rule inet cloudflare-warp input ct state established,related accept \
      && echo "nft: input accept for established"
  fi
fi

applied=0
for c in $CONTAINERS; do
  pid=$(docker inspect -f '{{.State.Pid}}' "$c" 2>/dev/null) || continue
  [[ -z $pid || $pid == 0 ]] && continue
  path=$(awk 'NR==FNR{next} {sub(/^0::/,""); print; exit}' /dev/null "$(cat /proc/$pid/cgroup | tail -1)" 2>/dev/null)
  path=$(tail -1 "/proc/$pid/cgroup" | sed 's/^0:://')
  [[ -z $path ]] && continue
  for cmd in iptables ip6tables; do
    if ! $cmd -t mangle -C OUTPUT -m cgroup --path "$path" -j MARK --set-xmark $MARK/0xffffffff 2>/dev/null; then
      $cmd -t mangle -A OUTPUT -m cgroup --path "$path" -j MARK --set-xmark $MARK/0xffffffff && applied=$((applied+1)) \
        && echo "marked $c ($path)"
    fi
  done
done
(( applied == 0 )) && echo "bypass rules already in place"
