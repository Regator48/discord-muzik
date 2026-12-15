#!/usr/bin/env bash
# Exempt the bot's containers from the Cloudflare WARP tunnel — per service:
#
#   music-bot + lavalink  -> DIRECT (home IP): Discord voice UDP must not be
#                            WARP'd (voice media is Cloudflare-fronted; WARP
#                            swallowed it -> silent voice).
#   lx-proxy              -> VIA WARP: TVB's CDN 403s the home IP but accepts
#                            the WARP egress.
#
# Mechanism: source policy routing (ip rule priority 49/50, above WARP's
# 97/4999) + MASQUERADE for the WARP-routed container, plus accept rules in
# WARP's own nftables firewall (which has policy drop on output/input).
#
# Re-applied every minute + at boot: container IPs change on recreation and
# warp-svc rewrites its rules on reconnect.
set -u
MARK="0x100cf"
GUILD_NET="172.31.0.0/24"

# --- 1) botnet subnet -> direct egress (music-bot + lavalink voice) ---------
if ! ip rule show | grep -q "priority 50 from $GUILD_NET"; then
  ip rule add priority 50 from $GUILD_NET lookup main && echo "ip rule: $GUILD_NET -> main"
fi

# --- 2) lx-proxy -> WARP (TVB requires the WARP egress) ----------------------
LXIP=$(docker inspect lx-proxy -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' 2>/dev/null)
if [[ -n ${LXIP:-} ]]; then
  ip rule del priority 49 2>/dev/null || true
  ip rule add priority 49 from $LXIP lookup 65743 2>/dev/null \
    && echo "ip rule: $LXIP -> WARP (TVB)"
  iptables -t nat -C POSTROUTING -s "$LXIP/32" -o CloudflareWARP -j MASQUERADE 2>/dev/null ||
    iptables -t nat -A POSTROUTING -s "$LXIP/32" -o CloudflareWARP -j MASQUERADE
fi

# --- 3) let the marked/returning traffic through WARP's own firewall --------
if command -v nft >/dev/null; then
  if ! nft list chain inet cloudflare-warp output 2>/dev/null | grep -q "meta mark 0x100cf"; then
    nft insert rule inet cloudflare-warp output meta mark 0x100cf accept \
      && echo "nft: output accept for mark 0x100cf"
  fi
  # Direct (non-WARP) traffic from the bot containers must be allowed out —
  # warp-svc rewrites its nftables on every reconnect and drops it otherwise.
  if ! nft list chain inet cloudflare-warp output 2>/dev/null | grep -q "ip saddr $GUILD_NET accept"; then
    nft insert rule inet cloudflare-warp output ip saddr $GUILD_NET accept \
      && echo "nft: output accept for $GUILD_NET"
  fi
  if ! nft list chain inet cloudflare-warp input 2>/dev/null | grep -q "ct state established,related"; then
    nft insert rule inet cloudflare-warp input ct state established,related accept \
      && echo "nft: input accept for established"
  fi
fi
