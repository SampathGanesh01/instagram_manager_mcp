#!/usr/bin/env bash
# Register this server with Claude Code as an MCP server, and make publishing ask for approval.
#
#   scripts/register-mcp.sh                 # user scope (all your projects), name "instagram-publishing"
#   scripts/register-mcp.sh --scope project # writes .mcp.json + .claude/settings.json in this repo
#   scripts/register-mcp.sh --name ig       # custom server name
#   scripts/register-mcp.sh --unregister    # remove the server (keeps the approval rule)
#
# Safe to run again: it replaces an existing registration with the same name and scope.
# It never prints your .env or token.
set -euo pipefail

NAME="instagram-publishing"
SCOPE="user"
ACTION="register"
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="${2:?--name needs a value}"; shift 2 ;;
    --scope) SCOPE="${2:?--scope needs user|project|local}"; shift 2 ;;
    --unregister) ACTION="unregister"; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
case "$SCOPE" in user|project|local) ;; *) echo "--scope must be user, project or local" >&2; exit 2 ;; esac
[[ "$NAME" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "--name may only use letters, digits, - and _" >&2; exit 2; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
say() { printf '• %s\n' "$*"; }

command -v claude >/dev/null || { echo "Claude Code CLI (claude) not found in PATH" >&2; exit 1; }
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "node not found in PATH" >&2; exit 1; }

if [ "$ACTION" = "unregister" ]; then
  claude mcp remove "$NAME" -s "$SCOPE" >/dev/null 2>&1 && say "removed $NAME ($SCOPE scope)" || say "$NAME was not registered in $SCOPE scope"
  exit 0
fi

# 1. Dependencies and build (rebuild when any source file is newer than dist/index.js).
[ -d node_modules ] || { say "installing dependencies"; npm install --no-audit --no-fund >/dev/null; }
if [ ! -f dist/index.js ] || [ -n "$(find src -newer dist/index.js -type f -print -quit)" ]; then
  say "building"; npm run --silent build
fi

# 2. Credentials file (checked, never printed).
if [ ! -f .env ]; then
  say "WARNING: no .env yet. Copy .env.example to .env (chmod 600) and add your Meta token, then run: npm run verify:account"
else
  [ "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)" = "600" ] || { chmod 600 .env; say "set .env to mode 600"; }
fi

# 3. Register (replace any previous registration with this name in this scope).
claude mcp remove "$NAME" -s "$SCOPE" >/dev/null 2>&1 || true
claude mcp add "$NAME" -s "$SCOPE" -- "$NODE" "$ROOT/dist/index.js" >/dev/null
say "registered $NAME ($SCOPE scope): $NODE $ROOT/dist/index.js"

# 4. Publishing must ask for approval: add the publish tool to permissions.ask.
case "$SCOPE" in
  user) SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" ;;
  project) SETTINGS="$ROOT/.claude/settings.json" ;;
  local) SETTINGS="$ROOT/.claude/settings.local.json" ;;
esac
RULE="mcp__${NAME}__instagram_publish_approved_post"
mkdir -p "$(dirname "$SETTINGS")"
[ -f "$SETTINGS" ] && cp -p "$SETTINGS" "$SETTINGS.bak-$(date +%Y%m%d-%H%M%S)"
RULE="$RULE" SETTINGS="$SETTINGS" "$NODE" -e '
const fs = require("fs"); const f = process.env.SETTINGS, rule = process.env.RULE;
let s = {}; try { s = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { if (e.code !== "ENOENT") { console.error("cannot parse " + f); process.exit(1); } }
s.permissions = s.permissions || {};
const ask = new Set(s.permissions.ask || []); ask.add(rule); s.permissions.ask = [...ask];
s.permissions.allow = (s.permissions.allow || []).filter(r => r !== rule);   // never auto-allowed
const tmp = f + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n"); fs.renameSync(tmp, f);'
say "publishing asks for approval ($RULE in ${SETTINGS/#$HOME/~})"

# 5. Check it starts and connects.
# User-scope servers are checked from $HOME; project/local ones only work in this (trusted) folder.
CHECK_DIR="$ROOT"; [ "$SCOPE" = "user" ] && CHECK_DIR="$HOME"
STATUS="$(cd "$CHECK_DIR" && claude mcp get "$NAME" 2>&1 || true)"
if grep -q "Connected" <<<"$STATUS"; then
  say "health check: connected"
elif grep -qi "not trusted" <<<"$STATUS"; then
  say "health check skipped: Claude Code doesn't trust ${CHECK_DIR/#$HOME/~} yet. Run 'claude' there once and accept, then: claude mcp get $NAME"
else
  say "health check: NOT connected. Details: claude mcp get $NAME"
  exit 1
fi
echo "Done. In a new Claude Code session, try: \"call instagram_get_account\"."
