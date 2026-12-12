#!/bin/sh
set -eu

host=${CONSOLE_FRONTEND_HOST:?Set the Console Tailscale IPv4 address}
case "$host" in
    *[!0-9.]*)
        echo 'Console frontend requires a Tailscale IPv4 address' >&2
        exit 1
        ;;
esac
if ! printf '%s\n' "$host" \
    | grep -Exq '100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])(\.(0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])){2}'; then
    echo 'Console frontend requires a Tailscale IPv4 address' >&2
    exit 1
fi

envsubst '${CONSOLE_FRONTEND_HOST}' </etc/nginx/console.conf.template >/tmp/console-nginx.conf
exec nginx -c /tmp/console-nginx.conf -g 'daemon off;'
