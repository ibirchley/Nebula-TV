#!/bin/sh
# Surfshark (WireGuard) for this add-on only. The internet goes through the VPN; the home network, Home Assistant
# and Tailscale stay direct. With no other way out, nothing reaches the internet if the VPN drops (kill switch).
#   vpn.sh up /data/wg0.conf   |   vpn.sh down
# DRY=1 prints the commands instead of running them.
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }
field() { grep -i "^[[:space:]]*$1[[:space:]]*=" "$CONF" | head -1 | cut -d= -f2- | tr -d ' \r' ; }
down() {
  [ -f /tmp/vpn_gw ] && read GW DEV < /tmp/vpn_gw
  run ip link del wg0 2>/dev/null
  if [ -n "$GW" ]; then run ip route replace default via "$GW" dev "$DEV"; fi
  [ -f /tmp/resolv.orig ] && run cp /tmp/resolv.orig /etc/resolv.conf
  rm -f /tmp/vpn_gw
  true
}
up() {
  [ -f "$CONF" ] || { echo "No WireGuard settings"; exit 2; }
  [ -f /tmp/vpn_gw ] && down
  GW=$(ip route | awk '/^default/ {print $3; exit}'); DEV=$(ip route | awk '/^default/ {print $5; exit}')
  [ -n "$GW" ] || { echo "No network route"; exit 3; }
  ADDR=$(field Address | cut -d, -f1); DNS=$(field DNS | cut -d, -f1)
  EP=$(field Endpoint); EPH=${EP%:*}
  [ -n "$ADDR" ] && [ -n "$EP" ] || { echo "The WireGuard settings need Address and Endpoint lines"; exit 4; }
  grep -viE '^[[:space:]]*(Address|DNS|MTU|Table|PreUp|PostUp|PreDown|PostDown|SaveConfig)[[:space:]]*=' "$CONF" | tr -d '\r' > /tmp/wg.conf
  EPIP=$(getent hosts "$EPH" | awk '{print $1; exit}'); [ -n "$EPIP" ] || EPIP=$EPH
  SUP=$(getent hosts supervisor | awk '{print $1; exit}')
  [ -z "$DRY" ] && echo "$GW $DEV" > /tmp/vpn_gw
  run ip link add wg0 type wireguard 2>/dev/null || { run wireguard-go wg0 && sleep 1; } || { echo "WireGuard isn't available on this system"; exit 5; }
  run wg setconf wg0 /tmp/wg.conf || { echo "Those WireGuard settings weren't accepted"; down; exit 6; }
  run ip address add "$ADDR" dev wg0
  run ip link set mtu 1380 up dev wg0
  run ip route replace "$EPIP" via "$GW" dev "$DEV"
  for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do run ip route replace "$n" via "$GW" dev "$DEV"; done
  run ip route replace default dev wg0
  if [ -n "$DNS" ]; then
    [ -z "$DRY" ] && cp /etc/resolv.conf /tmp/resolv.orig
    [ -n "$SUP" ] && [ -z "$DRY" ] && { grep -q ' supervisor$' /etc/hosts || echo "$SUP supervisor" >> /etc/hosts; }
    if [ -n "$DRY" ]; then echo "+ nameserver $DNS > /etc/resolv.conf"; else echo "nameserver $DNS" > /etc/resolv.conf; fi
  fi
  echo "up"
}
CONF=$2
case "$1" in up) up ;; down) down ;; *) echo "vpn.sh up CONF | down"; exit 1 ;; esac
