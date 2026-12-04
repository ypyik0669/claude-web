#!/bin/bash
# The steps of the Mac launcher for a run from a checkout, "Claude Web (源码).app". install.sh (next to this) makes it
# with a copy of this file and the checkout's path inside; its AppleScript (launcher.applescript) calls the commands
# and does the talking — a progress window while it builds, an alert when something is wrong. That copy hands over to
# the checkout's own launch.sh when there is one (see `mine` below), so the AppleScript of an install made today calls
# whatever this file is later: keep these commands and what they print.
#   status    running   the app is open (open only brings it forward; never build under it: vite empties web/dist)
#             building  another open of the launcher is building
#             deps      the installed packages are not what package-lock.json says, or Electron's binary is missing
#             build     something npm run build:all is made from changed since the last build (or there was none)
#             fresh     open it as it is
#   build     npm run build:all, one at a time; the time it started is the stamp `status` compares with, so an edit
#             made while it runs gets the next open a build of its own
#   start     build in the background (the launcher polls progress)
#   progress  building <the log's last line> | ok | failed
#   open      the app; when one is open, a second one only hands over to it and quits
#   ack       open anyway after `deps`: not asked again for this package-lock.json
#   deps-command / log / tail   what the deps alert offers to copy, the log's path, the end of the log
#   lang      zh | en: the language the app itself shows (the launcher's words and its name follow it)
# `npm run desktop` built all three parts on every open: ~3 s when the disk cache is warm, far longer cold (after a
# restart, after npm install) — the window waited for it every time.
# Tests: desktop/src/source-app.test.ts (CW_CHECKOUT / CW_USER_DATA / CW_LOG / CLAUDE_WEB_DIR stand in
# for the real places).
set -u

here=$(cd "$(dirname "$0")" && pwd)
repo=${CW_CHECKOUT:-$(cat "$here/checkout" 2>/dev/null)}
# run from the checkout itself (scripts/mac/source-app/launch.sh), it is that checkout
[ -n "$repo" ] || [ ! -f "$here/../../../package.json" ] || repo=$(cd "$here/../../.." && pwd)
userdata=${CW_USER_DATA:-$HOME/Library/Application Support/claude-web} # app.getPath('userData'): the dev run and the installed app
log=${CW_LOG:-$HOME/Library/Logs/claude-web-dev.log}
cache=node_modules/.cache/claude-web-source-app
lockdir=$cache/build.lock
electron=node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
# opened from Finder, PATH is launchd's /usr/bin:/bin:/usr/sbin:/sbin; after it, so a PATH of the caller's comes first
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
unset ELECTRON_RUN_AS_NODE

# the app's own rule (i18n note): 设置 → 外观 → 语言 (meta.json ui.language), and for `auto` the Mac's — not Chinese
# is English. A Mac in English with the app in Chinese is common: the launcher talks like the app.
lang() {
  local l
  l=$(grep -o '"ui\.language"[[:space:]]*:[[:space:]]*"[a-z]*"' "${CLAUDE_WEB_DIR:-$HOME/.claude-web}/meta.json" 2>/dev/null | head -n 1 | sed 's/.*"\([a-z]*\)"$/\1/')
  case $l in zh | en) echo "$l" ;; *) case $(defaults read -g AppleLanguages 2>/dev/null | sed -n 2p) in *zh*) echo zh ;; *) echo en ;; esac ;; esac
}
die() { printf '%s\n' "$*" >&2; exit 1; }
say() { if [ "$(lang)" = zh ]; then die "$1"; else die "$2"; fi; } # die in the app's language: say <中文> <English>
# before the checkout is touched: the launcher asks first, and an alert about the checkout is worded with it
[ "${1:-}" = lang ] && { lang; exit 0; }

[ -n "$repo" ] && cd "$repo" 2>/dev/null || say "找不到源码文件夹 ${repo:-?}。挪过的话，在新位置运行一次 scripts/mac/source-app/install.sh。" "No checkout at ${repo:-?}. If it moved, run scripts/mac/source-app/install.sh in the new place."
# a checkout in ~/Documents or on the Desktop: the first read of a file asks macOS for that folder (and waits for the
# answer: stat and cd pass without asking); refused once, every read fails from then on
head -c 1 package.json > /dev/null 2>&1 || say "读不了 $repo/package.json。如果 macOS 问过能不能访问这个文件夹、被拒绝了：在「系统设置 → 隐私与安全性 → 文件和文件夹」里给这个应用打开。" "Can't read $repo/package.json. If macOS asked for access to that folder and it was refused, allow it for this app in System Settings → Privacy & Security → Files and Folders."
# the checkout's own copy when it has one: the launcher's steps follow the code (git pull) with no reinstall — a
# reinstall changes this app's ad hoc signature, and macOS ties the folder permissions above to it
mine="$repo/scripts/mac/source-app/launch.sh"
if [ -z "${CW_DELEGATED:-}" ] && [ -f "$mine" ] && [ "$mine" != "$here/launch.sh" ]; then
  CW_DELEGATED=1 CW_CHECKOUT="$repo" exec /bin/bash "$mine" "$@"
fi

# what npm run build:all is made from: tsc of server/src and desktop/src, vite of web/ (its aliases point into
# server/src and desktop/src); a test, a snapshot or Finder's .DS_Store changes nothing in it
INPUTS='package.json package-lock.json server/src server/*.json web/src web/public web/*.html web/*.ts web/*.json desktop/src desktop/*.json'
OUTPUTS='server/dist/index.js web/dist/index.html desktop/dist/main.js'

changed_since() { # the first file of the build newer than $1
  # shellcheck disable=SC2086 # word splitting and the globs are the point
  find $INPUTS -type f -newer "$1" ! -name '*.test.*' ! -name .DS_Store ! -path '*/__snapshots__/*' -print -quit 2>/dev/null
}

stale() {
  [ -f "$cache/built" ] || return 0
  local f
  for f in $OUTPUTS; do [ -f "$f" ] || return 0; done
  [ -n "$(changed_since "$cache/built")" ]
}

running() { # Chromium's single-instance lock in the app's data folder: a link to "<host>-<pid>"
  local t pid
  t=$(readlink "$userdata/SingletonLock" 2>/dev/null) || return 1
  pid=${t##*-}
  case $pid in '' | *[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  # a pid the system gave to something else after a crash is not the app
  case $(ps -p "$pid" -o comm= 2>/dev/null) in *Electron* | *'Claude Web'*) return 0 ;; esac
  return 1
}

building() {
  local pid
  pid=$(cat "$lockdir/pid" 2>/dev/null) || return 1
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

lockhash() { shasum -a 256 package-lock.json 2>/dev/null | cut -d' ' -f1; }
version_of() { sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -n 1; }

deps() {
  [ -x "$electron" ] || return 0
  # npm 11 skips electron's own install script (it is not in package.json's allowScripts): a newer electron package
  # can sit next to the old binary
  [ "$(cat node_modules/electron/dist/version 2>/dev/null)" = "$(version_of node_modules/electron/package.json)" ] || return 0
  [ -f node_modules/.package-lock.json ] || return 0
  [ package-lock.json -nt node_modules/.package-lock.json ] || return 1
  # the lock file is newer than the last install — a version bump of the workspaces alone does that, so compare what
  # is installed (npm's own record) with what the lock file asks for
  local h
  h=$(lockhash)
  [ "$(cat "$cache/deps-ok" 2>/dev/null)" = "$h" ] && return 1
  command -v node > /dev/null || return 1 # cannot tell: the build says it if something is missing
  if node - 2> /dev/null << 'JS'; then
const fs = require('fs');
const want = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages || {};
const have = JSON.parse(fs.readFileSync('node_modules/.package-lock.json', 'utf8')).packages || {};
for (const [k, w] of Object.entries(want)) {
  if (!k.includes('node_modules/')) continue; // the root and the workspaces: their versions are not installed packages
  const h = have[k];
  if (!h) { if (w.optional || w.devOptional) continue; process.exit(1); } // another system's optional package
  if (h.version !== w.version) process.exit(1); // not `resolved`: a registry mirror's URLs differ from the lock's
}
JS
    mkdir -p "$cache" && printf '%s\n' "$h" > "$cache/deps-ok"
    return 1
  fi
  return 0
}

status() {
  if running; then echo running
  elif building; then echo building
  elif deps; then echo deps
  elif stale; then echo build
  else echo fresh
  fi
}

new_log() { # the build starts a log; the one before is kept as .1
  mkdir -p "$(dirname "$log")"
  [ -f "$log" ] && mv -f "$log" "$log.1"
  printf '=== %s build %s ===\n' "$(date '+%F %T')" "$(git rev-parse --short HEAD 2>/dev/null)" > "$log"
}

build() {
  mkdir -p "$cache" || die "Cannot write $repo/$cache"
  if ! mkdir "$lockdir" 2> /dev/null; then
    building && die 'Another build is running'
    rm -rf "$lockdir" && mkdir "$lockdir" || die "Cannot write $repo/$lockdir"
  fi
  echo $$ > "$lockdir/pid"
  trap 'rm -rf "$lockdir"' EXIT
  rm -f "$cache/result"
  new_log
  touch "$cache/built.next"
  if NO_COLOR=1 npm run build:all >> "$log" 2>&1; then
    mv -f "$cache/built.next" "$cache/built"
    echo ok > "$cache/result"
  else
    [ "$(command -v npm)" ] || echo "npm is not on PATH ($PATH)" >> "$log"
    echo failed > "$cache/result"
    exit 1
  fi
}

start() {
  building && return 0
  rm -f "$cache/result"
  nohup /bin/bash "$here/$(basename "$0")" build > /dev/null 2>&1 < /dev/null &
  local i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    { building || [ -f "$cache/result" ]; } && return 0
    sleep 0.1
  done
  say "编译没能开始，日志：$log" "The build didn't start. Log: $log"
}

progress() {
  if building; then
    printf 'building %s\n' "$(tail -n 1 "$log" 2>/dev/null | tr -d '\r' | cut -c1-100)"
  else
    cat "$cache/result" 2>/dev/null || echo failed
  fi
}

open_app() {
  [ -x "$electron" ] || say "没有 Electron（$repo/$electron）。在终端里运行：$(deps_command)" "No Electron at $repo/$electron. Run this in Terminal: $(deps_command)"
  if running; then
    nohup "$PWD/$electron" . > /dev/null 2>&1 < /dev/null &
    return 0
  fi
  mkdir -p "$(dirname "$log")"
  # the app's own output after the build's; a long-lived log is cut at 5 MB (one older copy)
  [ -f "$log" ] && [ "$(($(wc -c < "$log")))" -gt 5000000 ] && mv -f "$log" "$log.1"
  printf '\n=== %s open %s ===\n' "$(date '+%F %T')" "$(git rev-parse --short HEAD 2>/dev/null)" >> "$log"
  # by its full path: Electron relaunches itself (GPU fallback, app.relaunch) with the argv[0] it was given
  nohup "$PWD/$electron" . >> "$log" 2>&1 < /dev/null &
}

deps_command() { printf "cd '%s' && npm install && node node_modules/electron/install.js\n" "$repo"; }

case ${1:-} in
  status) status ;;
  build) build ;;
  start) start ;;
  progress) progress ;;
  open) open_app ;;
  ack) mkdir -p "$cache" && lockhash > "$cache/deps-ok" ;;
  deps-command) deps_command ;;
  log) printf '%s\n' "$log" ;;
  tail) tail -n 15 "$log" 2>/dev/null ;;
  lang) lang ;;
  *) die 'usage: launch.sh status | build | start | progress | open | ack | deps-command | log | tail | lang' ;;
esac
