import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { resolveTheme } from '../theme.js';

export class SpotlightWidget {
    constructor(contentBox, settings, card) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card;
        this._destroyed = false;
        this._results = [];
        this._selectedIndex = 0;
        this._popup = null;

        this._build();
        this._syncPopupTheme();
    }

    _build() {
        const row = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'padding: 0 8px;',
        });
        this._contentBox.add_child(row);

        row.add_child(new St.Icon({
            icon_name: 'system-search-symbolic',
            icon_size: 16,
            style_class: 'pane-spotlight-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._entry = new St.Entry({
            style_class: 'pane-spotlight-entry',
            hint_text: 'Quick Search',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
        });
        row.add_child(this._entry);

        this._popup = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'pane-spotlight-results',
            style: 'border-radius: 18px; min-width: 340px;',
            visible: false,
            reactive: true,
        });
        Main.uiGroup.add_child(this._popup);

        this._textChangedId = this._entry.clutter_text.connect('text-changed', () => this._updateResults());
        this._activateId = this._entry.clutter_text.connect('activate', () => this._launchSelected());
        this._keyPressId = this._entry.clutter_text.connect('key-press-event', (_a, event) => this._onKeyPress(event));
        this._focusOutId = this._entry.clutter_text.connect('key-focus-out', () => {
            if (!this._destroyed)
                this._hidePopup();
        });
    }

    _syncPopupTheme() {
        if (!this._popup)
            return;
        const theme = resolveTheme(this._settings);
        this._popup.remove_style_class_name('pane-light-mode');
        this._popup.remove_style_class_name('pane-dark-mode');
        this._popup.remove_style_class_name('pane-spotlight-popup-light');
        this._popup.remove_style_class_name('pane-spotlight-popup-dark');
        this._popup.add_style_class_name(theme.isLight ? 'pane-light-mode' : 'pane-dark-mode');
        this._popup.add_style_class_name(theme.isLight ? 'pane-spotlight-popup-light' : 'pane-spotlight-popup-dark');
    }

    onThemeChanged() {
        this._syncPopupTheme();
    }

    _onKeyPress(event) {
        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Escape) {
            this._entry.set_text('');
            this._hidePopup();
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Down && this._results.length > 0) {
            this._selectedIndex = (this._selectedIndex + 1) % this._results.length;
            this._highlightSelection();
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Up && this._results.length > 0) {
            this._selectedIndex = (this._selectedIndex - 1 + this._results.length) % this._results.length;
            this._highlightSelection();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _updateResults() {
        if (this._destroyed)
            return;
        const query = this._entry.get_text().trim().toLowerCase();
        if (!query) {
            this._hidePopup();
            return;
        }

        const allApps = Gio.AppInfo.get_all().filter(info => info.should_show());
        const scored = [];

        for (const info of allApps) {
            const name = (info.get_name() || '').toLowerCase();
            const desc = (info.get_description() || '').toLowerCase();
            let score = 0;
            if (name.startsWith(query)) score = 100;
            else if (name.includes(query)) score = 60;
            else if (desc.includes(query)) score = 20;
            if (score > 0)
                scored.push({ info, score });
        }

        scored.sort((a, b) => b.score - a.score);
        this._results = scored.slice(0, 6).map(s => s.info);
        this._selectedIndex = 0;

        this._popup.destroy_all_children();
        if (this._results.length === 0) {
            this._hidePopup();
            return;
        }

        this._syncPopupTheme();

        this._results.forEach((info, idx) => {
            const btn = new St.Button({
                style_class: idx === 0 ? 'pane-spotlight-item pane-spotlight-item-selected' : 'pane-spotlight-item',
                can_focus: false,
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
            });
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'spacing: 10px;',
            });
            row.add_child(new St.Icon({
                gicon: info.get_icon(),
                icon_size: 24,
            }));
            const textCol = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            textCol.add_child(new St.Label({
                text: info.get_name() || 'App',
                style_class: 'pane-spotlight-item-name',
                x_align: Clutter.ActorAlign.START,
            }));
            const desc = info.get_description();
            if (desc) {
                const descLbl = new St.Label({
                    text: desc,
                    style_class: 'pane-spotlight-item-desc',
                    x_align: Clutter.ActorAlign.START,
                });
                descLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
                textCol.add_child(descLbl);
            }
            row.add_child(textCol);
            btn.set_child(row);
            btn.connect('clicked', () => {
                try {
                    info.launch([], null);
                } catch (_e) {
                    // Ignore launch error
                }
                this._entry.set_text('');
                this._hidePopup();
            });
            this._popup.add_child(btn);
        });

        const [tx, ty] = this._card.get_transformed_position();
        this._popup.set_position(Math.round(tx), Math.round(ty + this._card.height + 10));
        this._popup.set_width(Math.max(300, this._card.width));
        this._popup.show();
    }

    _highlightSelection() {
        const children = this._popup.get_children();
        children.forEach((child, i) => {
            if (i === this._selectedIndex)
                child.add_style_class_name('pane-spotlight-item-selected');
            else
                child.remove_style_class_name('pane-spotlight-item-selected');
        });
    }

    _launchSelected() {
        const info = this._results[this._selectedIndex];
        if (!info)
            return;
        try {
            info.launch([], null);
        } catch (_e) {
            // Ignore
        }
        this._entry.set_text('');
        this._hidePopup();
    }

    _hidePopup() {
        this._results = [];
        this._popup?.hide();
    }

    refresh() {
        this._syncPopupTheme();
        this._hidePopup();
    }

    destroy() {
        this._destroyed = true;
        if (this._entry?.clutter_text) {
            for (const id of [this._textChangedId, this._activateId, this._keyPressId, this._focusOutId]) {
                if (id) {
                    try {
                        this._entry.clutter_text.disconnect(id);
                    } catch (_e) {
                        // Ignore
                    }
                }
            }
        }
        if (this._popup) {
            this._popup.destroy();
            this._popup = null;
        }
    }
}
