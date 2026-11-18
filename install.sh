#!/usr/bin/env bash
# Install Clipboard History (GNOME Shell 45+). Safe to re-run; ./uninstall.sh undoes it.
set -euo pipefail

UUID="clipboard-history@local"
SRC="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/extension/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
STATE_DIR="$HOME/.local/share/clipboard-history"
STATE="$STATE_DIR/install-state"

die() { echo "install: $*" >&2; exit 1; }
for t in gsettings glib-compile-schemas python3; do
  command -v "$t" >/dev/null || die "'$t' is required"
done
[[ "${XDG_CURRENT_DESKTOP:-}" == *GNOME* ]] || die "this needs the GNOME desktop (found '${XDG_CURRENT_DESKTOP:-none}')"

# 1. Copy the extension and compile its settings schema.
rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
cp -r "$SRC" "$DEST"
glib-compile-schemas "$DEST/schemas"

# 2. Free Super+V: GNOME uses it (with Super+M) to open notifications.
#    Remember the original once, so uninstall can put it back.
mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"
current="$(gsettings get org.gnome.shell.keybindings toggle-message-tray)"
[[ -e "$STATE" ]] || printf 'toggle-message-tray=%s\n' "$current" >"$STATE"
freed="$(python3 -c "import ast,sys; v=ast.literal_eval(sys.argv[1].replace('@as ','')); print(repr([k for k in v if k.lower()!='<super>v']))" "$current")"
gsettings set org.gnome.shell.keybindings toggle-message-tray "$freed"

# 3. Turn the extension on (takes effect at next login on Wayland).
enabled="$(gsettings get org.gnome.shell enabled-extensions)"
updated="$(python3 -c "import ast,sys; v=ast.literal_eval(sys.argv[1].replace('@as ','')); u=sys.argv[2]; print(repr(v if u in v else v+[u]))" "$enabled" "$UUID")"
gsettings set org.gnome.shell enabled-extensions "$updated"
gnome-extensions enable "$UUID" >/dev/null 2>&1 || true

cat <<EOF
Clipboard History installed.

  extension  $DEST
  shortcut   Super+V  (notifications are still on Super+M)
  history    $STATE_DIR/history.json  (only you can read it)

Log out and back in once to start it (GNOME on Wayland loads new extensions at login).
Then copy some text and press Super+V.
EOF
