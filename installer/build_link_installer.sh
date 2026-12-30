#!/usr/bin/env bash
# Build dist/Buffy-Voice-Setup.exe on Linux.
#
# The installer is one self-contained file:
#   - Buffy Voice patch for Freebuff Desktop (buffy-voice folder)
#   - VoiceBuffy Link patch for VoiceBuffy (voicebuffy-link folder)
#   - close-app.ps1, used to close both apps before patching
#
# Needs: bash, python3, curl, dpkg-deb, sha256sum, node, and makensis.
# If makensis is not on PATH, the Ubuntu package is fetched and unpacked into
# a cache folder (no root needed).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${VB_BUILD_CACHE:-/tmp/voice-buffy-build-cache}"
STAGE="$(mktemp -d /tmp/buffy-voice-link-setup.XXXXXX)"
DIST="$ROOT/dist"

NSIS_MIRROR="http://mirrors.kernel.org/ubuntu/pool/universe/n/nsis"
NSIS_DEB="nsis_3.09-4ubuntu1_amd64.deb"
NSIS_COMMON_DEB="nsis-common_3.09-4ubuntu1_all.deb"

say() { printf '\n==> %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

for tool in python3 curl dpkg-deb sha256sum node; do
  command -v "$tool" >/dev/null 2>&1 || fail "Missing tool: $tool"
done

mkdir -p "$CACHE" "$DIST" "$STAGE/buffy-voice" "$STAGE/voicebuffy-link"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

say "Checking patch files"
for file in \
  buffy-voice/patch.cjs buffy-voice/voice-inject.js buffy-voice/voice-bridge-main.js \
  voicebuffy-link/patch-voicebuffy.cjs voicebuffy-link/buffy_bridge.py \
  voicebuffy-link/buffy_reply.py voicebuffy-link/speech_io.py; do
  [ -f "$ROOT/$file" ] || fail "Missing file: $file"
done
node --check "$ROOT/buffy-voice/patch.cjs"
node --check "$ROOT/buffy-voice/voice-inject.js"
node --check "$ROOT/buffy-voice/voice-bridge-main.js"
node --check "$ROOT/voicebuffy-link/patch-voicebuffy.cjs"
python3 -m py_compile \
  "$ROOT/voicebuffy-link/buffy_bridge.py" \
  "$ROOT/voicebuffy-link/buffy_reply.py" \
  "$ROOT/voicebuffy-link/speech_io.py"
[ -f "$ROOT/installer/BuffyVoiceLink.nsi" ] || fail "Missing installer/BuffyVoiceLink.nsi"
[ -f "$ROOT/installer/close-app.ps1" ] || fail "Missing installer/close-app.ps1"

say "Staging installer files"
cp "$ROOT/buffy-voice/patch.cjs" "$ROOT/buffy-voice/voice-inject.js" \
  "$ROOT/buffy-voice/voice-bridge-main.js" "$STAGE/buffy-voice/"
cp "$ROOT/voicebuffy-link/patch-voicebuffy.cjs" "$ROOT/voicebuffy-link/buffy_bridge.py" \
  "$ROOT/voicebuffy-link/buffy_reply.py" "$ROOT/voicebuffy-link/speech_io.py" \
  "$STAGE/voicebuffy-link/"
cp "$ROOT/installer/close-app.ps1" "$STAGE/close-app.ps1"
cp "$ROOT/installer/BuffyVoiceLink.nsi" "$STAGE/BuffyVoiceLink.nsi"

say "Preparing makensis"
if command -v makensis >/dev/null 2>&1; then
  MAKENSIS="$(command -v makensis)"
  NSISDIR=""
else
  NSIS_ROOT="$STAGE/nsis-root"
  for deb in "$NSIS_DEB" "$NSIS_COMMON_DEB"; do
    if [ ! -f "$CACHE/$deb" ]; then
      curl -fsSL --retry 3 --max-time 180 -A "Mozilla/5.0" -o "$CACHE/$deb" "$NSIS_MIRROR/$deb"
    fi
    dpkg-deb -x "$CACHE/$deb" "$NSIS_ROOT"
  done
  MAKENSIS="$NSIS_ROOT/usr/bin/makensis"
  NSISDIR="$NSIS_ROOT/usr/share/nsis"
fi
[ -x "$MAKENSIS" ] || fail "makensis was not found"

say "Building the installer"
OUT="$DIST/Buffy-Voice-Setup.exe"
rm -f "$OUT"
(
  cd "$STAGE"
  if [ -n "$NSISDIR" ]; then
    NSISDIR="$NSISDIR" "$MAKENSIS" "-DOUTFILE=$OUT" BuffyVoiceLink.nsi
  else
    "$MAKENSIS" "-DOUTFILE=$OUT" BuffyVoiceLink.nsi
  fi
)
[ -s "$OUT" ] || fail "The installer was not created"

say "Done"
ls -lh "$OUT"
sha256sum "$OUT"
