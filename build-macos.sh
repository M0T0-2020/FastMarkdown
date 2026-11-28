#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
  printf 'このスクリプトは macOS で実行してください。\n' >&2
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")"
export CARGO_TARGET_DIR="$PWD/target"

pnpm tauri:build --bundles app

bundle_dir="$CARGO_TARGET_DIR/release/bundle"
app="$bundle_dir/macos/FastMarkdown.app"
plist="$app/Contents/Info.plist"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")
case "$(lipo -archs "$app/Contents/MacOS/$executable")" in
  arm64) architecture=aarch64 ;;
  x86_64) architecture=x64 ;;
  *) printf 'アプリのアーキテクチャを特定できませんでした。\n' >&2; exit 1 ;;
esac

if ! codesign --verify --deep --strict "$app" 2>/dev/null; then
  codesign --force --sign - "$app"
fi
codesign --verify --deep --strict "$app"

output_dir="$bundle_dir/dmg"
mkdir -p "$output_dir"
work_dir=$(mktemp -d "$output_dir/.fastmarkdown.XXXXXX")
trap 'rm -rf "$work_dir"' EXIT

mkdir "$work_dir/staging"
ditto "$app" "$work_dir/staging/FastMarkdown.app"
ln -s /Applications "$work_dir/staging/Applications"
hdiutil create -volname FastMarkdown -srcfolder "$work_dir/staging" \
  -format UDZO "$work_dir/FastMarkdown.dmg"
hdiutil verify "$work_dir/FastMarkdown.dmg"

dmg="$output_dir/FastMarkdown_${version}_${architecture}.dmg"
mv -f "$work_dir/FastMarkdown.dmg" "$dmg"
printf '\nDMG: %s\n' "$dmg"
