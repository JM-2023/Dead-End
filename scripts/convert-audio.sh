#!/usr/bin/env bash
# Converts the original Maze-Hunt sound effects (made by the author) into small mono MP3s for the web build.
# Each creature sound has several takes (name.mp3, name_2.mp3, ...); the game picks one at random.
set -euo pipefail
SRC="${1:-../Maze-Hunt/Assets}"
OUT="assets/audio"
mkdir -p "$OUT"
TRIM="silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse"
# conv <source> <output> [bitrate] [max seconds: longer takes are cut there with a fade]
conv() {
  local af="$TRIM"
  local cut=()
  if [ -n "${4:-}" ]; then
    af="$af,afade=t=out:st=$(echo "$4 - 0.7" | bc):d=0.7"
    cut=(-t "$4")
  fi
  ffmpeg -hide_banner -loglevel error -y -i "$1" -ac 1 -ar 44100 -af "$af" ${cut[@]+"${cut[@]}"} -codec:a libmp3lame -b:a "${3:-80k}" "$OUT/$2"
}
ROARS="$SRC/Models/Creep Horror Creature/Monster Roars"
conv "$SRC/Sounds/HeartBeat.mp3"                heartbeat.mp3 96k
conv "$SRC/Sounds/Hurt.mp3"                     hurt.mp3
conv "$SRC/Sounds/FlashSound_1.mp3"             blink.mp3
# the attack
conv "$SRC/Sounds/10. Attack Roar_EDITED.wav"   bite.mp3
conv "$ROARS/06. Battle Roar.wav"               bite_2.mp3 64k
conv "$ROARS/08. Titan Roar.wav"                bite_3.mp3 64k
# spotting the player
conv "$ROARS/04. Signal Roar.wav"               roar_spot.mp3
conv "$ROARS/02. Ferocious Roar.wav"            roar_spot_2.mp3 64k 2.4
conv "$ROARS/05. Chilling Roar.wav"             roar_spot_3.mp3 64k
# far away, through the walls
conv "$ROARS/01. Primal Roar.wav"               roar_far.mp3 64k
conv "$ROARS/09. Mythic Roar.wav"               roar_far_2.mp3 48k
conv "$ROARS/03. Defiant Roar.wav"              roar_far_3.mp3 48k 3.2
conv "$ROARS/07. Behemoth Roar.wav"             roar_far_4.mp3 48k 3.6
# close, in the chase
conv "$ROARS/12. Ambush Growl.wav"              growl_ambush.mp3 64k
conv "$ROARS/18. Rumbling Growl.wav"            growl_ambush_2.mp3 56k 3.0
conv "$ROARS/19. Intimidation Growl.wav"        growl_ambush_3.mp3 56k
# wandering
conv "$ROARS/21. Lurking Growl.wav"             growl_lurk.mp3 64k
conv "$ROARS/15. Haunting Growl.wav"            growl_lurk_2.mp3 56k 3.4
conv "$ROARS/14. Guttural Growl.wav"            growl_lurk_3.mp3 56k 3.4
conv "$ROARS/16. Feral Growl.wav"               growl_lurk_4.mp3 56k 3.4
# searching where it lost you
conv "$ROARS/22. Searching Growl.wav"           growl_search.mp3 64k
conv "$ROARS/13. Tentative Growl.wav"           growl_search_2.mp3 56k
conv "$ROARS/23. Untethered Growl.wav"          growl_search_3.mp3 56k 3.6
# hearing something
conv "$ROARS/25. Warning Growl.wav"             growl_warn.mp3 64k
conv "$ROARS/11. Menacing Growl.wav"            growl_warn_2.mp3 56k 3.0
# over a body
conv "$ROARS/20. Sleeping Dragon Growl.wav"     growl_feed.mp3 56k 3.6
conv "$ROARS/24. Sinister Slumber Growl.wav"    growl_feed_2.mp3 56k 3.6
conv "$ROARS/17. Bloodthirsty Growl.wav"        growl_feed_3.mp3 56k 3.6
ls -l "$OUT"
