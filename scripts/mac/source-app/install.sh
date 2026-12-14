#!/bin/bash
# Makes the Mac launcher for a run from this checkout — "Claude Web (源码).app" ("Claude Web (source).app" when the
# app is in English: launch.sh lang) in /Applications, where Launchpad, Spotlight and the Dock find it, with the app's
# icon. Opening it opens the app at once and builds first only when a source changed since the last build (launch.sh);
# the desktop shortcut it replaced ran `npm run desktop`, which built all three parts every time (seconds warm, far
# longer cold).
#   bash scripts/mac/source-app/install.sh [folder]     (default /Applications)
# The app holds this checkout's path and a copy of launch.sh that hands over to the checkout's own: a change to
# launch.sh needs no reinstall. Run this again only after moving the checkout or changing launcher.applescript — a new
# app is a new ad hoc signature, and macOS asks again for the folders it had allowed.
set -euo pipefail

[ "$(uname)" = Darwin ] || { echo 'macOS only' >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
dest=${1:-/Applications}
names=('Claude Web (源码)' 'Claude Web (source)')
case $(CW_CHECKOUT="$repo" /bin/bash "$here/launch.sh" lang) in
  zh) name=${names[0]} ;;
  *) name=${names[1]} ;;
esac
app="$dest/$name.app"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/cw-source-app.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
new="$tmp/$name.app"

osacompile -o "$new" "$here/launcher.applescript"
res="$new/Contents/Resources"
cp "$here/launch.sh" "$res/launch.sh"
printf '%s\n' "$repo" > "$res/checkout"

# the installed app's Dock icon (desktop/build/icon-mac.png, on Apple's grid) in place of the script icon
icon="$repo/desktop/build/icon-mac.png"
set="$tmp/applet.iconset"
mkdir "$set"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$icon" --out "$set/icon_${s}x${s}.png" > /dev/null
  sips -z "$((s * 2))" "$((s * 2))" "$icon" --out "$set/icon_${s}x${s}@2x.png" > /dev/null
done
iconutil -c icns "$set" -o "$res/applet.icns"
# osacompile of macOS 26 on also puts the script icon in an asset catalog (CFBundleIconName), which wins over the icns
rm -f "$res/Assets.car"
plutil -remove CFBundleIconName "$new/Contents/Info.plist" 2> /dev/null || true

plutil -replace CFBundleIdentifier -string com.claude-web.source-launcher "$new/Contents/Info.plist"
# no place in the Dock (LSUIElement): it starts Electron as its own child, so that the Documents permission it was given
# covers the app's reads, and macOS keeps an app that quit while a child app of its runs in the Dock as "running in the
# background" — a second Claude Web icon next to the app's own. Its progress window and alerts still show (it activates
# itself first: launcher.applescript).
plutil -replace LSUIElement -bool true "$new/Contents/Info.plist"
# osacompile signed it ad hoc and its files have changed since: sign again (Apple silicon runs nothing unsigned)
codesign --force --deep --sign - "$new" 2> /dev/null
codesign --verify --deep --strict "$new"

[ ! -e "$app" ] || [ -f "$app/Contents/Resources/launch.sh" ] || { echo "$app is something else — left as it is" >&2; exit 1; }
# this launcher only, under either name (the app's language may have changed since the last install)
for n in "${names[@]}"; do
  [ -f "$dest/$n.app/Contents/Resources/launch.sh" ] && rm -rf "$dest/$n.app"
done
ditto "$new" "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
echo "$app → $repo"
