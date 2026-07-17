#!/bin/sh
set -eu

install -o postgres -g postgres -m 0644 /cert-source/server.crt /var/lib/postgresql/server.crt
install -o postgres -g postgres -m 0600 /cert-source/server.key /var/lib/postgresql/server.key
exec docker-entrypoint.sh "$@"
