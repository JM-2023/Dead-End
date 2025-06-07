#!/usr/bin/env bash
# Converts the original Maze-Hunt sound effects (made by the author) into small mono MP3s for the web build.
set -euo pipefail
SRC="${1:-../Maze-Hunt/Assets}"
OUT="assets/audio"
mkdir -p "$OUT"
conv() { ffmpeg -hide_banner -loglevel error -y -i "$1" -ac 1 -ar 44100 -af "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse" -codec:a libmp3lame -b:a "${3:-80k}" "$OUT/$2"; }
ROARS="$SRC/Models/Creep Horror Creature/Monster Roars"
conv "$SRC/Sounds/HeartBeat.mp3"                heartbeat.mp3 96k
conv "$SRC/Sounds/Hurt.mp3"                     hurt.mp3
conv "$SRC/Sounds/FlashSound_1.mp3"             blink.mp3
conv "$SRC/Sounds/10. Attack Roar_EDITED.wav"   bite.mp3
conv "$ROARS/04. Signal Roar.wav"               roar_spot.mp3
conv "$ROARS/01. Primal Roar.wav"               roar_far.mp3 64k
conv "$ROARS/12. Ambush Growl.wav"              growl_ambush.mp3 64k
conv "$ROARS/21. Lurking Growl.wav"             growl_lurk.mp3 64k
conv "$ROARS/22. Searching Growl.wav"           growl_search.mp3 64k
conv "$ROARS/25. Warning Growl.wav"             growl_warn.mp3 64k
ls -l "$OUT"
