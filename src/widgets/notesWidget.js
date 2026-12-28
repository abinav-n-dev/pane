import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'gi://cairo';

import { drawNoteBadgeIcon } from '../icons.js';
import { isLightThemeActive } from '../theme.js';

function parseChecklist(jsonStr) {
    try {
        const arr = JSON.parse(jsonStr);
        if (Array.isArray(arr)) {
            return arr
                .filter(it => it && typeof it.text === 'string' && it.text.trim().length > 0)
                .slice(0, 5)
                .map(it => ({ text: it.text.trim(), done: Boolean(it.done) }));
        }
    } catch (_e) {
        // Fallback
    }
    return [{ text: 'Call Mom', done: false }];
}

export class NotesWidget {
    constructor(contentBox, settings, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card;
        this._destroyed = false;
        this._editing = false;
        this._blurIdleId = 0;

        this._build();
    }

    _build() {
        this._root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox.add_child(this._root);
        this.refresh();
    }

    onThemeChanged() {
        this.refresh();
    }

    refresh() {
        if (this._destroyed)
            return;
        if (this._blurIdleId) {
            GLib.source_remove(this._blurIdleId);
            this._blurIdleId = 0;
        }
        this._editing = false;
        this._root.destroy_all_children();

        const mode = this._settings.get_string('notes-mode');
        if (mode === 'checklist')
            this._buildChecklistMode();
        else
            this._buildNoteMode();
    }

    _createBadge(size = 34) {
        const iconName = this._settings.get_string('notes-icon') || 'smile';
        const bin = new St.Bin({
            style_class: 'pane-notes-badge',
            width: size,
            height: size,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
        });
        const area = new St.DrawingArea({
            width: size,
            height: size,
            reactive: false,
        });
        area.connect('repaint', a => {
            const cr = a.get_context();
            try {
                const [w, h] = a.get_surface_size();
                cr.setOperator(Cairo.Operator.CLEAR);
                cr.paint();
                cr.setOperator(Cairo.Operator.OVER);
                drawNoteBadgeIcon(cr, Math.min(w, h), iconName, isLightThemeActive(this._settings));
            } finally {
                cr.$dispose();
            }
        });
        bin.set_child(area);
        return bin;
    }

    _buildNoteMode() {
        const topRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        topRow.add_child(this._createBadge(36));
        topRow.add_child(new St.Widget({ x_expand: true }));

        const editBtn = new St.Button({
            style_class: 'pane-icon-btn',
            can_focus: false,
            opacity: 165,
            child: new St.Icon({
                icon_name: 'document-edit-symbolic',
                icon_size: 12,
            }),
        });
        editBtn.connect('clicked', () => this._enterInlineEdit());
        topRow.add_child(editBtn);

        this._root.add_child(topRow);
        this._root.add_child(new St.Widget({ y_expand: true }));

        const text = this._settings.get_string('notes-text') || 'Add a note…';
        this._noteBtn = new St.Button({
            can_focus: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            style: 'background-color: transparent; padding: 2px 0;',
            child: new St.Label({
                text,
                style_class: 'pane-notes-text',
                x_align: Clutter.ActorAlign.START,
            }),
        });
        this._noteBtn.child.clutter_text.set_line_wrap(true);
        this._noteBtn.child.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._noteBtn.connect('clicked', () => this._enterInlineEdit());
        this._root.add_child(this._noteBtn);

        this._entryContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._root.add_child(this._entryContainer);
    }

    _enterInlineEdit() {
        if (this._editing || this._destroyed)
            return;
        this._editing = true;
        this._noteBtn.hide();
        this._entryContainer.destroy_all_children();
        this._entryContainer.show();

        const entry = new St.Entry({
            style_class: 'pane-notes-entry',
            text: this._settings.get_string('notes-text') || '',
            hint_text: 'Quick note…',
            can_focus: true,
            x_expand: true,
        });

        const commit = () => {
            if (!this._editing || this._destroyed) return;
            this._editing = false;
            const val = entry.get_text().trim();
            this._settings.set_string('notes-text', val || 'Quick Note');
            this.refresh();
        };
        const cancel = () => {
            if (!this._editing || this._destroyed) return;
            this._editing = false;
            this.refresh();
        };

        entry.clutter_text.connect('activate', commit);
        entry.clutter_text.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                cancel();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        entry.clutter_text.connect('key-focus-out', () => {
            if (this._blurIdleId)
                GLib.source_remove(this._blurIdleId);
            this._blurIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._blurIdleId = 0;
                if (this._editing && !this._destroyed)
                    commit();
                return GLib.SOURCE_REMOVE;
            });
        });

        this._entryContainer.add_child(entry);
        entry.grab_key_focus();
    }

    _buildChecklistMode() {
        const items = parseChecklist(this._settings.get_string('notes-checklist'));
        const pendingCount = items.filter(i => !i.done).length;

        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-bottom: 6px;',
        });
        header.add_child(new St.Label({
            text: 'Reminders',
            style_class: 'pane-notes-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        header.add_child(new St.Label({
            text: String(pendingCount),
            style_class: 'pane-notes-count',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._root.add_child(header);

        const listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            style: 'spacing: 2px;',
        });

        items.forEach((item, idx) => {
            const rowBtn = new St.Button({
                can_focus: false,
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                style_class: 'pane-notes-check-row',
            });
            const inner = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'spacing: 6px;',
            });
            inner.add_child(new St.Icon({
                icon_name: item.done ? 'emblem-ok-symbolic' : 'radio-symbolic',
                icon_size: 13,
                style_class: item.done ? 'pane-notes-check-icon-done' : 'pane-notes-check-icon',
            }));
            const lbl = new St.Label({
                text: item.text,
                style_class: item.done ? 'pane-notes-check-label pane-notes-check-done' : 'pane-notes-check-label',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            lbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            inner.add_child(lbl);
            rowBtn.set_child(inner);

            rowBtn.connect('clicked', () => {
                const updated = parseChecklist(this._settings.get_string('notes-checklist'));
                if (updated[idx]) {
                    updated[idx].done = !updated[idx].done;
                    this._settings.set_string('notes-checklist', JSON.stringify(updated));
                    this.refresh();
                }
            });
            listBox.add_child(rowBtn);
        });

        this._root.add_child(listBox);
    }

    destroy() {
        this._destroyed = true;
        if (this._blurIdleId) {
            GLib.source_remove(this._blurIdleId);
            this._blurIdleId = 0;
        }
    }
}
