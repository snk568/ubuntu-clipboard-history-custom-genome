# Clipboard History

Windows-style clipboard history for Ubuntu (GNOME). Press **Super+V** to see what you've copied, then paste any item into the app you're using.

## Use it

1. Copy text as usual (`Ctrl+C`).
2. Press **Super+V**. A panel opens next to your mouse pointer with your recent copies, newest first and pinned items on top.
3. Pick one with the keyboard or the mouse:

| Key | Does |
| --- | --- |
| `↑` / `↓` (or `Tab`) | Move through the list |
| `Enter` or click | Paste the item into the app you were in |
| Type anything | Search your history |
| `Ctrl+P` or the pin icon | Pin or unpin. Pinned items stay on top and are never pushed out |
| `Delete` or the bin icon | Remove the item. While a search is typed, `Delete` edits the search instead |
| **Clear all** | Remove everything except pinned items |
| `Esc`, `Super+V` or click outside | Close |

The panel keeps your newest 50 copies plus everything you've pinned. In terminals it pastes with `Ctrl+Shift+V`, because that's the paste shortcut terminals use.

## Install

```bash
./install.sh
```

Then **log out and back in once**, because GNOME on Wayland only loads new extensions at login.

What install does:
- Copies the extension to `~/.local/share/gnome-shell/extensions/clipboard-history@local/` and turns it on.
- Moves GNOME's notification list off `Super+V`. It stays on `Super+M`. The original shortcut is saved, so uninstall restores it.

Needs GNOME Shell 45 or later (Ubuntu 23.10 and newer).

## Privacy

- History is saved to `~/.local/share/clipboard-history/history.json`, so it survives restarts. Only your user can read that folder.
- Copies that password managers mark as passwords (for example KeePassXC) are never recorded.
- Only text is recorded; images and files aren't.
- To wipe the history, press Super+V → **Clear all** (pinned items stay), or delete `history.json`.

## Remove

```bash
./uninstall.sh            # remove it; keep the saved history
./uninstall.sh --purge    # remove it and delete the saved history
```

Super+V opens notifications again after you log out and back in.

## Change the shortcut or history size

```bash
SCHEMA=~/.local/share/gnome-shell/extensions/clipboard-history@local/schemas
gsettings --schemadir $SCHEMA set org.gnome.shell.extensions.clipboard-history toggle-history "['<Super><Shift>v']"
gsettings --schemadir $SCHEMA set org.gnome.shell.extensions.clipboard-history max-items 100
```

The new history size applies at the next login.
