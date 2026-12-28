import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

const MONTHS = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
];

export class CalendarWidget {
    constructor(contentBox, settings, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card ?? contentBox.get_parent();
        this._destroyed = false;
        this._monthOffset = 0;
        this._timeoutId = 0;
        this._lastDayKey = '';

        this._build();
        this._scheduleMidnightRefresh();
    }

    _build() {
        this._root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox.add_child(this._root);

        // BinLayout header so hidden hover arrows NEVER steal width from the month name
        const header = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'pane-cal-header',
            x_expand: true,
        });
        this._root.add_child(header);

        this._monthBtn = new St.Button({
            style_class: 'pane-cal-month-btn',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: false,
            child: new St.Label({
                text: '',
                style_class: 'pane-cal-month',
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        this._monthLabel = this._monthBtn.child;
        this._monthLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
        this._monthLabel.clutter_text.set_single_line_mode(true);
        this._monthBtn.connect('clicked', () => {
            if (this._monthOffset !== 0) {
                this._monthOffset = 0;
                this.refresh();
            }
        });
        header.add_child(this._monthBtn);

        this._navBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            opacity: 0,
            style: 'spacing: 1px;',
        });

        this._prevBtn = new St.Button({
            style_class: 'pane-icon-btn pane-cal-nav-btn',
            can_focus: false,
            child: new St.Icon({
                icon_name: 'go-previous-symbolic',
                icon_size: 11,
            }),
        });
        this._prevBtn.connect('clicked', () => {
            this._monthOffset -= 1;
            this.refresh();
        });
        this._navBox.add_child(this._prevBtn);

        this._nextBtn = new St.Button({
            style_class: 'pane-icon-btn pane-cal-nav-btn',
            can_focus: false,
            child: new St.Icon({
                icon_name: 'go-next-symbolic',
                icon_size: 11,
            }),
        });
        this._nextBtn.connect('clicked', () => {
            this._monthOffset += 1;
            this.refresh();
        });
        this._navBox.add_child(this._nextBtn);
        header.add_child(this._navBox);

        if (this._card) {
            this._hoverId = this._card.connect('notify::hover', () => {
                const hovering = Boolean(this._card?.hover);
                this._navBox.remove_all_transitions();
                if (hovering) {
                    this._navBox.show();
                    this._navBox.ease({
                        opacity: 245,
                        duration: 140,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                } else {
                    this._navBox.ease({
                        opacity: 0,
                        duration: 140,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        onComplete: () => {
                            if (!this._destroyed && !this._card?.hover)
                                this._navBox?.hide();
                        },
                    });
                }
            });
        }

        // Weekday row
        this._weekRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._root.add_child(this._weekRow);

        // Date grid container (5 or 6 rows x 7 cols)
        this._grid = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._root.add_child(this._grid);

        this.refresh();
    }

    _scheduleMidnightRefresh() {
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            if (this._destroyed) {
                this._timeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            const now = GLib.DateTime.new_now_local();
            const key = now.format('%Y-%m-%d');
            if (key !== this._lastDayKey)
                this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    onThemeChanged() {
        this.refresh();
    }

    refresh() {
        if (this._destroyed)
            return;

        const now = GLib.DateTime.new_now_local();
        this._lastDayKey = now.format('%Y-%m-%d');

        const weekStart = this._settings.get_int('calendar-week-start');
        const showYear = this._settings.get_boolean('calendar-show-year');

        const baseYear = now.get_year();
        const baseMonth = now.get_month();
        const totalMonths = (baseYear * 12 + (baseMonth - 1)) + this._monthOffset;
        const year = Math.floor(totalMonths / 12);
        const month = ((totalMonths % 12) + 12) % 12 + 1;

        this._monthLabel.set_text(showYear ? `${MONTHS[month - 1]} ${year}` : MONTHS[month - 1]);

        this._weekRow.destroy_all_children();
        const headers = weekStart === 1
            ? ['M', 'T', 'W', 'T', 'F', 'S', 'S']
            : ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        for (const h of headers) {
            this._weekRow.add_child(new St.Label({
                text: h,
                style_class: 'pane-cal-weekday',
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }

        const firstDay = GLib.DateTime.new_local(year, month, 1, 12, 0, 0);
        const nextYear = month === 12 ? year + 1 : year;
        const nextMonth = month === 12 ? 1 : month + 1;
        const daysInMonth = GLib.DateTime.new_local(nextYear, nextMonth, 1, 12, 0, 0)
            .add_days(-1).get_day_of_month();
        const prevMonthLast = firstDay.add_days(-1).get_day_of_month();

        const glibDow = firstDay.get_day_of_week();
        const startOffset = weekStart === 1 ? (glibDow - 1) : (glibDow % 7);

        this._grid.destroy_all_children();

        const todayY = now.get_year();
        const todayM = now.get_month();
        const todayD = now.get_day_of_month();

        const rowCount = startOffset + daysInMonth > 35 ? 6 : 5;

        for (let r = 0; r < rowCount; r++) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            for (let c = 0; c < 7; c++) {
                const cellIndex = r * 7 + c;
                const dayNum = cellIndex - startOffset + 1;

                let labelText = '';
                let styleClass = 'pane-cal-day';

                if (dayNum < 1) {
                    labelText = String(prevMonthLast + dayNum);
                    styleClass += ' pane-cal-day-muted';
                } else if (dayNum > daysInMonth) {
                    labelText = String(dayNum - daysInMonth);
                    styleClass += ' pane-cal-day-muted';
                } else {
                    labelText = String(dayNum);
                    const isToday = (year === todayY && month === todayM && dayNum === todayD);
                    const isWeekend = weekStart === 1 ? (c >= 5) : (c === 0 || c === 6);
                    if (isToday)
                        styleClass += ' pane-cal-day-today';
                    else if (isWeekend)
                        styleClass += ' pane-cal-day-weekend';
                }

                const lbl = new St.Label({
                    text: labelText,
                    style_class: styleClass,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                row.add_child(lbl);
            }
            this._grid.add_child(row);
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
        if (this._hoverId && this._card) {
            try {
                this._card.disconnect(this._hoverId);
            } catch (_e) {
                // Ignore
            }
            this._hoverId = 0;
        }
        this._card = null;
    }
}
