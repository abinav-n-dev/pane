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
                .map(it => ({ text: it.text.trim(), done: Boolean(it.done) }));
        }
    } catch (_e) {
        // Fallback only when stored JSON is invalid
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
        this._editingChecklist = false;
        this._lastMode = settings.get_string('notes-mode');
        this._focusIdleId = 0;
        this._rev = 0;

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

    _clearFocusIdle() {
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = 0;
        }
    }

    _scheduleFocus(entry) {
        this._clearFocusIdle();
        this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._focusIdleId = 0;
            if (!this._destroyed && entry) {
                try {
                    entry.grab_key_focus();
                } catch (_e) {
                    // Ignore if destroyed during transition
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _toggleMode(openEdit = false) {
        const nextMode = this._settings.get_string('notes-mode') === 'checklist' ? 'note' : 'checklist';
        this._editing = false;
        this._editingChecklist = openEdit && nextMode === 'checklist';
        this._lastMode = nextMode;
        const prev = this._rev;
        this._settings.set_string('notes-mode', nextMode);
        if (this._rev === prev)
            this.refresh();
    }

    _saveChecklist(items) {
        const prev = this._rev;
        this._settings.set_string('notes-checklist', JSON.stringify(items));
        if (this._rev === prev)
            this.refresh();
    }

    _saveNoteText(text) {
        const prev = this._rev;
        this._settings.set_string('notes-text', text);
        if (this._rev === prev)
            this.refresh();
    }

    refresh() {
        if (this._destroyed)
            return;
        this._rev++;
        this._clearFocusIdle();

        const mode = this._settings.get_string('notes-mode');
        if (mode !== this._lastMode) {
            this._lastMode = mode;
            this._editing = false;
            this._editingChecklist = false;
        }

        this._root.destroy_all_children();

        if (mode === 'checklist')
            this._buildChecklistMode();
        else
            this._buildNoteMode();
    }

    _createBadgeButton(size = 36, compact = false) {
        const iconName = this._settings.get_string('notes-icon') || 'smile';
        const btn = new St.Button({
            style_class: compact ? 'pane-notes-badge pane-notes-badge-sm pane-notes-badge-btn' : 'pane-notes-badge pane-notes-badge-btn',
            can_focus: false,
            width: size,
            height: size,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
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
        btn.set_child(area);
        btn.connect('clicked', () => this._toggleMode(false));
        return btn;
    }

    _buildNoteMode() {
        const topRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        topRow.add_child(this._createBadgeButton(36, false));
        topRow.add_child(new St.Widget({ x_expand: true }));

        const editBtn = new St.Button({
            style_class: this._editing ? 'pane-icon-btn pane-notes-edit-btn-active' : 'pane-icon-btn',
            can_focus: false,
            opacity: this._editing ? 255 : 180,
            child: new St.Icon({
                icon_name: this._editing ? 'emblem-ok-symbolic' : 'document-edit-symbolic',
                icon_size: 12,
            }),
        });
        editBtn.connect('clicked', () => {
            if (this._editing) {
                this._editing = false;
                this.refresh();
            } else {
                this._editing = true;
                this.refresh();
            }
        });
        topRow.add_child(editBtn);

        this._root.add_child(topRow);
        this._root.add_child(new St.Widget({ y_expand: true }));

        const savedText = (this._settings.get_string('notes-text') || '').trim();
        if (this._editing) {
            this._buildNoteEditor(savedText);
            return;
        }

        const displayText = savedText || 'Add a note…';
        const noteBtn = new St.Button({
            can_focus: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            style: 'background-color: transparent; padding: 2px 0;',
            child: new St.Label({
                text: displayText,
                style_class: savedText ? 'pane-notes-text' : 'pane-notes-text pane-notes-placeholder',
                x_align: Clutter.ActorAlign.START,
            }),
        });
        noteBtn.child.clutter_text.set_line_wrap(true);
        noteBtn.child.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        noteBtn.connect('clicked', () => {
            this._editing = true;
            this.refresh();
        });
        this._root.add_child(noteBtn);
    }

    _buildNoteEditor(savedText) {
        const entry = new St.Entry({
            style_class: 'pane-notes-entry',
            text: savedText,
            hint_text: 'Type a note…',
            can_focus: true,
            x_expand: true,
        });

        const commit = () => {
            if (this._destroyed) return;
            this._editing = false;
            this._saveNoteText(entry.get_text().trim());
        };
        const cancel = () => {
            if (this._destroyed) return;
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

        this._root.add_child(entry);

        const actions = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'pane-notes-action-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const saveBtn = new St.Button({
            label: 'Save',
            style_class: 'pane-notes-action-btn pane-notes-action-btn-primary',
            can_focus: false,
            x_expand: true,
        });
        saveBtn.connect('clicked', commit);
        actions.add_child(saveBtn);

        const taskBtn = new St.Button({
            label: '+ Task',
            style_class: 'pane-notes-action-btn',
            can_focus: false,
        });
        taskBtn.connect('clicked', () => this._toggleMode(true));
        actions.add_child(taskBtn);

        const delBtn = new St.Button({
            style_class: 'pane-notes-action-btn pane-notes-action-btn-danger',
            can_focus: false,
            child: new St.Icon({
                icon_name: 'user-trash-symbolic',
                icon_size: 12,
            }),
        });
        delBtn.connect('clicked', () => {
            this._editing = false;
            this._saveNoteText('');
        });
        actions.add_child(delBtn);

        this._root.add_child(actions);
        this._scheduleFocus(entry);
    }

    _buildChecklistMode() {
        const items = parseChecklist(this._settings.get_string('notes-checklist'));
        const pendingCount = items.filter(i => !i.done).length;

        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'margin-bottom: 5px; spacing: 5px;',
        });
        header.add_child(this._createBadgeButton(22, true));
        header.add_child(new St.Label({
            text: 'Tasks',
            style_class: 'pane-notes-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        header.add_child(new St.Label({
            text: String(pendingCount),
            style_class: 'pane-notes-count',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const editBtn = new St.Button({
            style_class: this._editingChecklist ? 'pane-icon-btn pane-notes-edit-btn-active' : 'pane-icon-btn',
            can_focus: false,
            opacity: this._editingChecklist ? 255 : 180,
            child: new St.Icon({
                icon_name: this._editingChecklist ? 'emblem-ok-symbolic' : 'document-edit-symbolic',
                icon_size: 11,
            }),
        });
        editBtn.connect('clicked', () => {
            this._editingChecklist = !this._editingChecklist;
            this.refresh();
        });
        header.add_child(editBtn);

        this._root.add_child(header);

        const scroll = new St.ScrollView({
            x_expand: true,
            y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });

        const listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'spacing: 2px;',
        });

        if (items.length === 0) {
            const emptyBtn = new St.Button({
                can_focus: false,
                x_expand: true,
                style_class: 'pane-notes-empty',
                label: this._editingChecklist ? 'No tasks yet' : 'No tasks — tap pen to add',
            });
            emptyBtn.connect('clicked', () => {
                this._editingChecklist = true;
                this.refresh();
            });
            listBox.add_child(emptyBtn);
        } else {
            items.forEach((item, idx) => {
                const rowContainer = new St.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                    style: 'spacing: 2px;',
                });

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
                    style: 'spacing: 5px;',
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
                        this._saveChecklist(updated);
                    }
                });
                rowContainer.add_child(rowBtn);

                if (this._editingChecklist) {
                    const delBtn = new St.Button({
                        can_focus: false,
                        style_class: 'pane-notes-del-btn',
                        child: new St.Icon({
                            icon_name: 'window-close-symbolic',
                            icon_size: 11,
                        }),
                    });
                    delBtn.connect('clicked', () => {
                        const updated = parseChecklist(this._settings.get_string('notes-checklist'))
                            .filter((_, i) => i !== idx);
                        this._saveChecklist(updated);
                    });
                    rowContainer.add_child(delBtn);
                }

                listBox.add_child(rowContainer);
            });
        }

        scroll.set_child(listBox);
        this._root.add_child(scroll);

        if (this._editingChecklist) {
            const addRow = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'pane-notes-add-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const entry = new St.Entry({
                style_class: 'pane-notes-entry pane-notes-add-entry',
                hint_text: 'Add task…',
                can_focus: true,
                x_expand: true,
            });
            const addTask = () => {
                const text = entry.get_text().trim();
                if (!text) return;
                const updated = parseChecklist(this._settings.get_string('notes-checklist'));
                updated.push({ text, done: false });
                this._saveChecklist(updated);
            };
            entry.clutter_text.connect('activate', addTask);
            entry.clutter_text.connect('key-press-event', (_actor, event) => {
                if (event.get_key_symbol() === Clutter.KEY_Escape) {
                    this._editingChecklist = false;
                    this.refresh();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });

            const addBtn = new St.Button({
                can_focus: false,
                style_class: 'pane-notes-add-btn',
                child: new St.Icon({
                    icon_name: 'list-add-symbolic',
                    icon_size: 12,
                }),
            });
            addBtn.connect('clicked', addTask);

            addRow.add_child(entry);
            addRow.add_child(addBtn);
            this._root.add_child(addRow);
            this._scheduleFocus(entry);
        }
    }

    destroy() {
        this._destroyed = true;
        this._clearFocusIdle();
    }
}
