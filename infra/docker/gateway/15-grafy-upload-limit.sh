#!/bin/sh
set -eu

invalid_limit() {
    echo 'GRAFY_STAGED_UPLOAD_MAX_BYTES must be a decimal integer from 1048576 to 2147483648' >&2
    exit 1
}

bytes=${GRAFY_STAGED_UPLOAD_MAX_BYTES-67108864}
case "$bytes" in
    ''|*[!0123456789]*) invalid_limit ;;
esac
# Strip leading zeros before shell arithmetic (which otherwise accepts octal).
bytes=${bytes#"${bytes%%[!0]*}"}
[ -n "$bytes" ] && [ "${#bytes}" -le 10 ] && [ "$bytes" -ge 1048576 ] && [ "$bytes" -le 2147483648 ] || invalid_limit

cd /etc/nginx/grafy-limits
printf 'client_max_body_size %s;\n' "$bytes" > storage.conf
printf 'client_max_body_size %s;\n' "$((bytes + 1048576))" > http.conf
