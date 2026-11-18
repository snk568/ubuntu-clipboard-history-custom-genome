#!/usr/bin/env bash
# Remove Clipboard History and give Super+V back to GNOME notifications.
#   ./uninstall.sh            keeps your saved history
#   ./uninstall.sh --purge    also deletes the saved history
set -euo pipefail

UUID="clipboard-history@local"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
STATE_DIR="$HOME/.local/share/clipboard-history"
STATE="$STATE_DIR/install-state"

gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
enabled="$(gsettings get org.gnome.shell enabled-extensions)"
updated="$(python3 -c "import ast,sys; v=ast.literal_eval(sys.argv[1].replace('@as ','')); print(repr([x for x in v if x!=sys.argv[2]]))" "$enabled" "$UUID")"
gsettings set org.gnome.shell enabled-extensions "$updated"

if [[ -f "$STATE" ]]; then
  original="$(sed -n 's/^toggle-message-tray=//p' "$STATE")"
  [[ -n "$original" ]] && gsettings set org.gnome.shell.keybindings toggle-message-tray "$original"
  rm -f "$STATE"
else
  gsettings reset org.gnome.shell.keybindings toggle-message-tray
fi

rm -rf "$DEST"
if [[ "${1:-}" == "--purge" ]]; then
  rm -rf "$STATE_DIR"
  echo "Deleted saved history."
fi
echo "Clipboard History removed. Super+V opens notifications again. Log out and back in to finish."
