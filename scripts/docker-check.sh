#!/usr/bin/env bash
# Builds a starter's Docker image and runs it with its docker-compose.yml (the app and Postgres), as a user would
# with `docker compose up --build`, then checks that it serves: readiness, the page, a user, a change and its shape.
# The @bolide packages aren't published yet, so they go into the build as tarballs (vendor/).
set -euo pipefail
ui="${1:-react}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
project="bolide-docker-check-$$"
app="$work/app"
cleanup() {
  if [ -f "$app/docker-compose.yml" ]; then
    (cd "$app" && docker compose -p "$project" -f docker-compose.yml -f check.override.yml down -v --rmi local >/dev/null 2>&1) || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
cd "$root"
npm run build --silent
node packages/cli/bin/bolide.mjs create "$app" --template "$ui" >/dev/null
mkdir "$app/vendor"
npm pack -w @bolide/core -w @bolide/cli -w @bolide/data -w @bolide/client -w @bolide/react -w @bolide/vue -w @bolide/svelte -w @bolide/solid -w @bolide/vite --pack-destination "$app/vendor" --silent >/dev/null
cd "$app"
node -e "
const fs = require('fs')
const p = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const tgz = (name) => 'file:vendor/' + fs.readdirSync('vendor').find((f) => f.startsWith('bolide-' + name + '-'))
for (const deps of [p.dependencies, p.devDependencies]) for (const d of Object.keys(deps)) if (d.startsWith('@bolide/')) deps[d] = tgz(d.slice(8))
fs.writeFileSync('package.json', JSON.stringify(p, null, 2))
"
# Only for this check: the tarballs must be there before each npm install.
sed -i 's#^COPY package\*.json ./$#COPY package*.json ./\nCOPY vendor vendor#' Dockerfile
port=$(node -e "const s=require('net').createServer().listen(0,()=>{console.log(s.address().port);s.close()})")
cat > check.override.yml <<YML
services:
  postgres:
    ports: !reset []
  app:
    ports: !override
      - "$port:3000"
YML
compose() { docker compose -p "$project" -f docker-compose.yml -f check.override.yml "$@"; }
compose up -d --build --quiet-pull 2>&1 | tail -n 3
base="http://localhost:$port"
ready=
for _ in $(seq 1 60); do
  if curl -sf --max-time 2 "$base/health/ready" >/dev/null; then ready=1; break; fi
  sleep 1
done
if [ -z "$ready" ]; then
  echo "docker-check: the app never became ready" >&2
  compose logs app >&2
  exit 1
fi
BASE="$base" node --input-type=module -e "
const base = process.env.BASE
const fail = (m) => { console.error('docker-check: ' + m); process.exit(1) }
const ready = await (await fetch(base + '/health/ready')).json()
if (ready.checks['data database'] !== 'ok') fail('readiness: ' + JSON.stringify(ready))
const page = await fetch(base + '/', { headers: { accept: 'text/html' } })
if (!(await page.text()).includes('<title>Todos</title>')) fail('no page')
const me = await fetch(base + '/api/me')
const cookie = me.headers.get('set-cookie').split(';')[0]
const { userId } = await me.json()
const headers = { cookie, 'content-type': 'application/json' }
const id = crypto.randomUUID()
const res = await fetch(base + '/api/data/mutate', { method: 'POST', headers, body: JSON.stringify({ id: crypto.randomUUID(), name: 'lists.create', input: { id, name: 'Docker' } }) })
if (!res.ok) fail('mutate: ' + res.status + ' ' + (await res.text()))
const shape = await fetch(base + '/api/data/shape/lists.mine?offset=-1', { headers })
const rows = await shape.json()
if (!rows.some((m) => m.value?.id === id && m.value.name === 'Docker')) fail('the new list is not in the shape: ' + JSON.stringify(rows))
const health = await (await fetch(base + '/health')).json()
console.log('docker-check: ${ui} image serves the page, a user (' + userId.slice(0, 8) + '…), a change and its shape; health ' + health.status)
"
state=$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q app)")
[ "$state" = healthy ] || { sleep 12; state=$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q app)"); }
echo "docker-check: container health: $state"
[ "$state" = healthy ]
echo "docker-check: OK ($(docker image inspect --format '{{.Size}}' "$project-app" | awk '{printf "%.0f MB", $1/1e6}') image)"
