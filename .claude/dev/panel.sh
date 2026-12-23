#!/bin/sh
# Runs a development panel with demo data on 127.0.0.1:4001: the browser
# review server (TestBrowserReview) on the settings and data in
# .claude/dev/state/panel (ignored). The first start saves the administrator
# email and password to administrator.json (mode 0600) there and seeds a fleet,
# imported nodes, rule sets, routing and keys; later starts keep every change
# and bring the online demo nodes back with live readings. Nodes can enroll
# beside them. Remove that directory to start over.
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
state=.claude/dev/state
instance=$state/panel
settings=$instance/setting.json

# The review serves the Web build; any build will do, Vite serves the pages.
[ -f web/apps/panel/dist/index.html ] || make build-frontend
go test -c -o "$state/bin/panel-review" ./internal/sing-box-panel/server

if [ ! -f "$settings" ]; then
  go build -o "$state/bin/" ./cmd/sing-box-panel
  mkdir -p "$instance"
  (umask 077 && "$state/bin/sing-box-panel" config init --config "$settings" -f json >"$instance/administrator.json")
  # Relative to the settings file: $instance/data.
  "$state/bin/sing-box-panel" config set data_dir data --config "$settings" >/dev/null
  "$state/bin/sing-box-panel" config set server.port 4001 --config "$settings" >/dev/null
  echo "Administrator credentials saved to $instance/administrator.json"
fi

# The review finds the Web build relative to its package.
cd internal/sing-box-panel/server
exec env SBP_BROWSER_REVIEW=1 SBP_BROWSER_FLEET=12 SBP_BROWSER_SETTINGS="$root/$settings" \
  "$root/$state/bin/panel-review" -test.run '^TestBrowserReview$' -test.v -test.timeout 0
