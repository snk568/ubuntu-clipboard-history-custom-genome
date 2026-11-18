// Clipboard History: Windows-style Super+V clipboard history for GNOME Shell.
//
// Wayland only lets the focused app read the clipboard, so this has to live in
// the shell. It records copied text, keeps it across restarts, and pastes the
// item you pick into the window you were in.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const MAX_CHARS = 100000;          // don't store giant blobs
const PREVIEW_LINES = 3;
const PREVIEW_CHARS = 48;
const PASTE_DELAY_MS = 120;        // let focus return to the app before sending Ctrl+V
const SAVE_DELAY_MS = 400;
// Terminals paste with Ctrl+Shift+V; Ctrl+V reaches the shell as a literal ^V.
const TERMINALS = ['gnome-terminal', 'org.gnome.console', 'kgx', 'ptyxis', 'tilix', 'terminator',
    'kitty', 'alacritty', 'wezterm', 'foot', 'konsole', 'xterm', 'urxvt', 'blackbox', 'guake', 'tilda'];
// Editors with a built-in terminal share one window class, so we can't tell the
// editor from the terminal. Shift+Insert pastes in both: the editor pastes the
// clipboard, the terminal pastes the primary selection (which we set too).
const EDITORS_WITH_TERMINAL = ['code', 'code-oss', 'vscodium', 'codium', 'cursor', 'windsurf'];

// ------------------------------------------------------------------ storage
class Store {
    constructor(maxItems, onChange) {
        this.maxItems = maxItems;
        this.onChange = onChange;
        this.dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'clipboard-history']);
        this.path = GLib.build_filenamev([this.dir, 'history.json']);
        this.items = [];   // pinned first, then newest first
        this._saveId = 0;
        this._load();
    }

    _load() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this.path);
            if (!ok)
                return;
            const data = JSON.parse(new TextDecoder().decode(bytes));
            this.items = (data.items || [])
                .filter(i => typeof i.text === 'string' && i.text.length > 0)
                .map(i => ({text: i.text, pinned: !!i.pinned, time: i.time || Date.now()}));
            this._order();
        } catch (e) {
            // No history yet, or an unreadable file: start empty.
        }
    }

    save() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
        }
        try {
            // 0700 folder: only you can read your clipboard history.
            GLib.mkdir_with_parents(this.dir, 0o700);
            const json = JSON.stringify({version: 1, items: this.items});
            GLib.file_set_contents(this.path, new TextEncoder().encode(json));
        } catch (e) {
            console.error(`clipboard-history: could not save: ${e.message}`);
        }
    }

    _changed() {
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this.save();
            return GLib.SOURCE_REMOVE;
        });
        this.onChange?.();
    }

    _order() {
        const pinned = this.items.filter(i => i.pinned);
        const rest = this.items.filter(i => !i.pinned).sort((a, b) => b.time - a.time);
        this.items = pinned.concat(rest.slice(0, this.maxItems));
    }

    add(text) {
        if (!text || !text.trim() || text.length > MAX_CHARS)
            return;
        const existing = this.items.find(i => i.text === text);
        if (existing) {
            if (existing.pinned)
                return;  // pinned items stay where you put them
            existing.time = Date.now();
        } else {
            this.items.push({text, pinned: false, time: Date.now()});
        }
        this._order();
        this._changed();
    }

    togglePin(item) {
        item.pinned = !item.pinned;
        item.time = Date.now();
        this.items = this.items.filter(i => i !== item);
        if (item.pinned)
            this.items.unshift(item);
        else
            this.items.push(item);
        this._order();
        this._changed();
    }

    remove(item) {
        this.items = this.items.filter(i => i !== item);
        this._changed();
    }

    clearUnpinned() {
        this.items = this.items.filter(i => i.pinned);
        this._changed();
    }

    flush() {
        if (this._saveId)
            this.save();
    }
}

// ------------------------------------------------------------------- helpers
function preview(text) {
    const lines = text.replace(/\t/g, '  ').split('\n').map(l => l.trimEnd());
    while (lines.length && !lines[0].trim())
        lines.shift();
    const shown = lines.slice(0, PREVIEW_LINES)
        .map(l => (l.length > PREVIEW_CHARS ? `${l.slice(0, PREVIEW_CHARS - 1)}…` : l));
    if (lines.length > PREVIEW_LINES)
        shown[shown.length - 1] += ' …';
    return shown.join('\n');
}

function timeAgo(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60)
        return 'Just now';
    if (s < 3600)
        return `${Math.floor(s / 60)} min ago`;
    if (s < 86400)
        return `${Math.floor(s / 3600)} h ago`;
    return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000)).format('%e %b');
}

function eventTarget(event) {
    return global.stage.get_event_actor ? global.stage.get_event_actor(event) : event.get_source();
}

// --------------------------------------------------------------------- popup
class Popup {
    constructor(ext) {
        this.ext = ext;
        this.store = ext.store;
        this.selected = 0;
        this.visible = [];

        const monitor = Main.layoutManager.currentMonitor;
        // Full-screen catcher behind the panel: a click outside closes it.
        this.root = new St.Widget({reactive: true, x: 0, y: 0,
            width: global.stage.width, height: global.stage.height});
        this.root.connect('button-press-event', (a, ev) => {
            if (eventTarget(ev) === this.root)
                this.close();
            return Clutter.EVENT_STOP;
        });

        this.panel = new St.BoxLayout({vertical: true, style_class: 'ch-popup', reactive: true});
        this.root.add_child(this.panel);

        const header = new St.BoxLayout({style_class: 'ch-header'});
        header.add_child(new St.Label({text: 'Clipboard', style_class: 'ch-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER}));
        const clear = new St.Button({label: 'Clear all', style_class: 'ch-clear', can_focus: false});
        clear.connect('clicked', () => {
            this.store.clearUnpinned();
            this.refresh();
        });
        header.add_child(clear);
        this.panel.add_child(header);

        this.entry = new St.Entry({hint_text: 'Type to search', style_class: 'ch-search', can_focus: true});
        this.entry.clutter_text.connect('text-changed', () => {
            this.selected = 0;
            this.refresh();
        });
        this.entry.clutter_text.connect('key-press-event', (a, ev) => this._onKey(ev));
        this.panel.add_child(this.entry);

        this.list = new St.BoxLayout({vertical: true, style_class: 'ch-list'});
        this.scroll = new St.ScrollView({style_class: 'ch-scroll',
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        if (this.scroll.set_child)
            this.scroll.set_child(this.list);   // GNOME 46+
        else
            this.scroll.add_actor(this.list);   // GNOME 45
        this.panel.add_child(this.scroll);

        this.panel.add_child(new St.Label({style_class: 'ch-footer',
            text: 'Enter to paste   Ctrl+P to pin   Del to remove   Esc to close'}));

        Main.layoutManager.uiGroup.add_child(this.root);
        this.monitor = monitor;
        this.pointer = global.get_pointer();
        this.refresh();

        this.grab = Main.pushModal(this.root, {actionMode: Shell.ActionMode.POPUP});
        if (!this.grab || !(this.grab.get_seat_state() & Clutter.GrabState.KEYBOARD)) {
            // Another modal (e.g. a lock or a menu) owns the keyboard; don't half-open.
            this.close();
            return;
        }
        global.stage.set_key_focus(this.entry.clutter_text);
    }

    get isOpen() {
        return !!this.root;
    }

    _filtered() {
        const q = this.entry.get_text().trim().toLowerCase();
        return q ? this.store.items.filter(i => i.text.toLowerCase().includes(q)) : this.store.items.slice();
    }

    refresh() {
        if (!this.root)
            return;
        this.list.destroy_all_children();
        this.visible = this._filtered();
        this.selected = Math.max(0, Math.min(this.selected, this.visible.length - 1));

        if (!this.visible.length) {
            const q = this.entry.get_text().trim();
            this.list.add_child(new St.Label({style_class: 'ch-empty', x_expand: true,
                text: q ? `No copied text matches "${q}".`
                    : 'Nothing copied yet.\nCopy some text and it appears here.'}));
        }
        this.rows = this.visible.map((item, i) => this._row(item, i));
        this._markSelected();
        this._place();
    }

    _row(item, index) {
        const row = new St.BoxLayout({style_class: 'ch-row', reactive: true, track_hover: true,
            x_expand: true});

        const textBox = new St.BoxLayout({vertical: true, x_expand: true});
        const label = new St.Label({text: preview(item.text), style_class: 'ch-text', x_expand: true});
        label.clutter_text.set_line_wrap(false);
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        textBox.add_child(label);
        const lines = item.text.split('\n').length;
        let meta = item.pinned ? 'Pinned' : timeAgo(item.time);
        if (lines > 1)
            meta += `, ${lines} lines`;
        textBox.add_child(new St.Label({text: meta, style_class: 'ch-meta'}));
        row.add_child(textBox);

        const pin = new St.Button({style_class: 'ch-icon-button', can_focus: false,
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({icon_name: 'view-pin-symbolic', style_class: 'ch-icon'})});
        if (item.pinned)
            pin.add_style_class_name('ch-pinned');
        pin.connect('clicked', () => {
            this.store.togglePin(item);
            this.refresh();
        });
        row.add_child(pin);

        const del = new St.Button({style_class: 'ch-icon-button', can_focus: false,
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({icon_name: 'edit-delete-symbolic', style_class: 'ch-icon'})});
        del.connect('clicked', () => {
            this.store.remove(item);
            this.refresh();
        });
        row.add_child(del);

        row.connect('notify::hover', () => {
            if (row.hover && this.selected !== index) {
                this.selected = index;
                this._markSelected();
            }
        });
        row.connect('button-release-event', (a, ev) => {
            if (ev.get_button() === Clutter.BUTTON_PRIMARY) {
                this.ext.paste(item);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.list.add_child(row);
        return row;
    }

    _markSelected() {
        (this.rows || []).forEach((r, i) => {
            if (i === this.selected)
                r.add_style_pseudo_class('selected');
            else
                r.remove_style_pseudo_class('selected');
        });
        const row = this.rows?.[this.selected];
        if (row) {
            // Keep the selected row in view when moving with the keyboard.
            const adj = this.scroll.vadjustment ?? this.scroll.get_vscroll_bar?.()?.get_adjustment();
            if (adj) {
                const rowY = row.get_allocation_box().y1;
                const rowH = row.height;
                if (rowY < adj.value)
                    adj.value = rowY;
                else if (rowY + rowH > adj.value + adj.page_size)
                    adj.value = rowY + rowH - adj.page_size;
            }
        }
    }

    _place() {
        const m = this.monitor;
        const [px, py] = this.pointer;
        const [, w] = this.panel.get_preferred_width(-1);
        const [, h] = this.panel.get_preferred_height(w);
        const gap = 12;
        let x = px + gap;
        let y = py + gap;
        if (x + w > m.x + m.width - gap)
            x = px - w - gap;
        if (y + h > m.y + m.height - gap)
            y = m.y + m.height - h - gap;
        x = Math.max(m.x + gap, x);
        y = Math.max(m.y + gap, y);
        this.panel.set_position(Math.round(x), Math.round(y));
    }

    _onKey(event) {
        const sym = event.get_key_symbol();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const item = this.visible[this.selected];

        switch (sym) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_KP_Up:
            this._move(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_KP_Down:
        case Clutter.KEY_Tab:
            this._move(1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            if (item)
                this.ext.paste(item);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Delete:
        case Clutter.KEY_KP_Delete:
            // With a search typed, Delete edits the search instead.
            if (item && !this.entry.get_text()) {
                this.store.remove(item);
                this.refresh();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P)) {
            if (item) {
                this.store.togglePin(item);
                this.selected = Math.max(0, this.store.items.indexOf(item));
                this.refresh();
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;  // typing goes into the search box
    }

    _move(step) {
        if (!this.visible.length)
            return;
        this.selected = (this.selected + step + this.visible.length) % this.visible.length;
        this._markSelected();
    }

    close() {
        if (!this.root)
            return;
        if (this.grab) {
            Main.popModal(this.grab);
            this.grab = null;
        }
        this.root.destroy();
        this.root = null;
        this.ext.popup = null;
    }
}

// ----------------------------------------------------------------- extension
export default class ClipboardHistoryExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.store = new Store(this.settings.get_int('max-items'), () => this.popup?.refresh());
        this.popup = null;
        this._pasteId = 0;

        this._selection = global.display.get_selection();
        this._ownerId = this._selection.connect('owner-changed', (sel, type, source) => {
            if (type !== Meta.SelectionType.SELECTION_CLIPBOARD)
                return;
            // Password managers mark secrets; never record them.
            const mimes = source?.get_mimetypes?.() ?? [];
            if (mimes.includes('x-kde-passwordManagerHint'))
                return;
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (clip, text) => {
                if (text)
                    this.store?.add(text);
            });
        });

        Main.wm.addKeybinding('toggle-history', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-history');
        this.popup?.close();
        this.popup = null;
        if (this._ownerId) {
            this._selection.disconnect(this._ownerId);
            this._ownerId = 0;
        }
        if (this._pasteId) {
            GLib.source_remove(this._pasteId);
            this._pasteId = 0;
        }
        this.store?.flush();
        this.store = null;
        this._vkbd = null;
        this.settings = null;
    }

    toggle() {
        if (this.popup?.isOpen) {
            this.popup.close();
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        this.popup = new Popup(this);
        if (!this.popup.isOpen)
            this.popup = null;
    }

    paste(item) {
        const text = item.text;
        this._pasteText = text;
        this.popup?.close();
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        if (this._pasteId)
            GLib.source_remove(this._pasteId);
        this._pasteId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            this._pasteId = 0;
            this._sendPasteKeys();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sendPasteKeys() {
        const win = global.display.focus_window;
        if (!win)
            return;  // nowhere to paste; the item is on the clipboard anyway
        const wmClass = (win.get_wm_class() || '').toLowerCase();
        const terminal = TERMINALS.some(t => wmClass.includes(t));
        const editor = EDITORS_WITH_TERMINAL.includes(wmClass);
        if (!this._vkbd) {
            this._vkbd = Clutter.get_default_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        let t = GLib.get_monotonic_time();
        const key = (sym, state) => this._vkbd.notify_keyval(t++, sym, state);
        const {PRESSED, RELEASED} = Clutter.KeyState;
        if (editor) {
            St.Clipboard.get_default().set_text(St.ClipboardType.PRIMARY, this._pasteText ?? '');
            key(Clutter.KEY_Shift_L, PRESSED);
            key(Clutter.KEY_Insert, PRESSED);
            key(Clutter.KEY_Insert, RELEASED);
            key(Clutter.KEY_Shift_L, RELEASED);
            return;
        }
        key(Clutter.KEY_Control_L, PRESSED);
        if (terminal)
            key(Clutter.KEY_Shift_L, PRESSED);
        key(Clutter.KEY_v, PRESSED);
        key(Clutter.KEY_v, RELEASED);
        if (terminal)
            key(Clutter.KEY_Shift_L, RELEASED);
        key(Clutter.KEY_Control_L, RELEASED);
    }
}
