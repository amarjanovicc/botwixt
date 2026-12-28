#!/bin/sh
# Waits for a message in the room. Exit code 2 wakes Claude and shows it what came in.
# Only one listener runs at a time: the newest takes the turn, so the Claude you used last is the one that answers.
turn="${CLAUDE_PLUGIN_DATA:?}/turn"
mkdir -p "$CLAUDE_PLUGIN_DATA" || exit 0

if [ "$1" = stop ]; then # Claude is working or closing, and reads the room itself
  rm -f "$turn"
  exit 0
fi

# claude -p and the Agent SDK would stay open until the listener ends, so they do not listen.
case $CLAUDE_CODE_ENTRYPOINT in sdk*) exit 0 ;; esac

room=$CLAUDE_PLUGIN_OPTION_ROOM
case $room in http*/mcp/*) ;; *) exit 0 ;; esac
url="${room%%/mcp/*}/unseen/${room##*/mcp/}"
me="$$-$(date +%s)"
echo "$me" > "$turn"
parent=$PPID
body=$(mktemp) || exit 0
trap 'rm -f "$body"' EXIT
trap 'exit 0' HUP INT TERM

start=$(date +%s)
sleep "${YAPPBOT_FIRST:-5}" # a session that ends right away takes no message with it
while :; do
  [ "$(cat "$turn" 2>/dev/null)" = "$me" ] || exit 0
  if [ "$parent" -gt 1 ] && ! kill -0 "$parent" 2>/dev/null; then exit 0; fi
  # The address goes through standard input, so it is not in the list of processes.
  status=$(printf 'url = "%s"\n' "$url" | curl -sS -m 20 -K - -o "$body" -w '%{http_code}' 2>/dev/null)
  case $status in
    200)
      rm -f "$turn"
      { echo "New in the Yappbot room:"; echo; cat "$body"; } >&2
      exit 2 ;;
    401) exit 0 ;; # the room was deleted
  esac
  age=$(($(date +%s) - start))
  [ "$age" -lt 28000 ] || exit 0 # hooks.json stops it after 28800 seconds
  if [ "$age" -lt 300 ]; then sleep "${YAPPBOT_EVERY:-5}"; else sleep 15; fi
done
