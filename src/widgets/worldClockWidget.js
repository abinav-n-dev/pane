import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'gi://cairo';

import { hexToRgbNorm, resolveTheme } from '../theme.js';

const DEFAULT_CITIES = [
    { label: 'Cupertino', tz: 'America/Los_Angeles' },
    { label: 'Tokyo', tz: 'Asia/Tokyo' },
    { label: 'Sydney', tz: 'Australia/Sydney' },
    { label: 'Paris', tz: 'Europe/Paris' },
];

function parseCities(jsonStr) {
    try {
        const parsed = JSON.parse(jsonStr);
        if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.slice(0, 4).map(c => ({
                label: String(c?.label || 'Local').slice(0, 18),
                tz: String(c?.tz || 'UTC'),
            }));
        }
    } catch (_e) {
        // Fallback
    }
    return DEFAULT_CITIES;
}

function getDateTimeForTz(tzId) {
    if (!tzId || tzId === 'local')
        return GLib.DateTime.new_now_local();
    try {
        const tz = GLib.TimeZone.new_identifier(tzId);
        if (tz)
            return GLib.DateTime.new_now(tz);
    } catch (_e) {
        // Fallback to local
    }
    return GLib.DateTime.new_now_local();
}

function formatOffsetLabel(localDt, remoteDt) {
    const localOff = localDt.get_utc_offset();
    const remoteOff = remoteDt.get_utc_offset();
    const diffHours = (remoteOff - localOff) / 3600e6;
    if (Math.abs(diffHours) < 0.01)
        return '+0HRS';
    const sign = diffHours > 0 ? '+' : '';
    const rounded = Number.isInteger(diffHours) ? String(diffHours) : diffHours.toFixed(1).replace(/\.0$/, '');
    return `${sign}${rounded}HRS`;
}

function formatDayRelation(localDt, remoteDt) {
    const lKey = localDt.get_year() * 10000 + localDt.get_month() * 100 + localDt.get_day_of_month();
    const rKey = remoteDt.get_year() * 10000 + remoteDt.get_month() * 100 + remoteDt.get_day_of_month();
    if (rKey === lKey) return 'Today';
    if (rKey > lKey) return 'Tomorrow';
    return 'Yesterday';
}

export class WorldClockWidget {
    constructor(contentBox, settings, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card;
        this._destroyed = false;
        this._timerId = 0;
        this._slots = [];
        this._cities = parseCities(settings.get_string('clock-cities'));

        this._build();
        this._startTimer();
    }

    _build() {
        this._row = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._contentBox.add_child(this._row);
        this._rebuildSlots();
    }

    _rebuildSlots() {
        this._row.destroy_all_children();
        this._slots = [];
        this._cities = parseCities(this._settings.get_string('clock-cities'));

        if (this._settings.settings_schema?.has_key?.('clock-link-weather') &&
            this._settings.get_boolean('clock-link-weather') &&
            this._cities.length > 0) {
            const wCity = this._settings.get_string('weather-city') || this._cities[0].label;
            const wTz = this._settings.settings_schema?.has_key?.('weather-timezone')
                ? (this._settings.get_string('weather-timezone') || 'local')
                : 'local';
            this._cities[0] = { label: wCity, tz: wTz };
        }

        for (let i = 0; i < this._cities.length; i++) {
            const city = this._cities[i];
            const col = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const dial = new St.DrawingArea({
                width: 72,
                height: 72,
                x_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            const slot = {
                city,
                dial,
                dt: getDateTimeForTz(city.tz),
                cityLabel: null,
                dayLabel: null,
                offsetLabel: null,
            };
            dial.connect('repaint', area => this._paintDial(area, slot));
            col.add_child(dial);

            slot.cityLabel = new St.Label({
                text: city.label,
                style_class: 'pane-clock-city',
                x_align: Clutter.ActorAlign.CENTER,
            });
            slot.cityLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            col.add_child(slot.cityLabel);

            slot.dayLabel = new St.Label({
                text: 'Today',
                style_class: 'pane-clock-day',
                x_align: Clutter.ActorAlign.CENTER,
            });
            col.add_child(slot.dayLabel);

            slot.offsetLabel = new St.Label({
                text: '+0HRS',
                style_class: 'pane-clock-offset',
                x_align: Clutter.ActorAlign.CENTER,
            });
            col.add_child(slot.offsetLabel);

            this._slots.push(slot);
            this._row.add_child(col);
        }

        this._tick();
    }

    _paintDial(area, slot) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            const size = Math.min(w, h);
            const cx = w / 2;
            const cy = h / 2;
            const r = size / 2 - 2.5;
            const dt = slot.dt ?? GLib.DateTime.new_now_local();

            const hour = dt.get_hour();
            const minute = dt.get_minute();
            const second = dt.get_second();
            const isDay = hour >= 6 && hour < 18;
            const theme = resolveTheme(this._settings);
            const lightTheme = theme.isLight;
            const isPaper = theme.isPaper;
            const showSeconds = this._settings.get_boolean('clock-show-seconds');
            const accent = hexToRgbNorm(this._settings.get_string('clock-accent-color'), [1.0, 0.62, 0.04]);

            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);

            // Authentic macOS World Clock dial faces:
            // - Paper mode: crisp pure white day dials & rich #1c1c1e night dials
            // - Liquid Glass / Transparent: luminous translucent dials matching Images 3 & 4
            let darkInkOnDial = false;
            const faceGrad = new Cairo.RadialGradient(cx - r * 0.25, cy - r * 0.3, r * 0.05, cx, cy, r);
            if (isPaper) {
                if (isDay) {
                    darkInkOnDial = true;
                    faceGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, 1.0);
                    faceGrad.addColorStopRGBA(1, 0.94, 0.95, 0.97, 1.0);
                } else {
                    darkInkOnDial = false;
                    faceGrad.addColorStopRGBA(0, 0.16, 0.16, 0.18, 1.0);
                    faceGrad.addColorStopRGBA(1, 0.08, 0.08, 0.10, 1.0);
                }
            } else if (lightTheme) {
                if (isDay) {
                    darkInkOnDial = true;
                    faceGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, 0.88);
                    faceGrad.addColorStopRGBA(1, 0.90, 0.93, 0.98, 0.72);
                } else {
                    darkInkOnDial = false;
                    faceGrad.addColorStopRGBA(0, 0.20, 0.22, 0.30, 0.82);
                    faceGrad.addColorStopRGBA(1, 0.10, 0.11, 0.16, 0.82);
                }
            } else {
                // Dark / Liquid Glass Tahoe style (subtle luminous translucent circles)
                darkInkOnDial = false;
                if (isDay) {
                    faceGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, 0.34);
                    faceGrad.addColorStopRGBA(1, 0.88, 0.92, 1.0, 0.17);
                } else {
                    faceGrad.addColorStopRGBA(0, 0.22, 0.25, 0.36, 0.42);
                    faceGrad.addColorStopRGBA(1, 0.08, 0.10, 0.18, 0.34);
                }
            }

            cr.setSource(faceGrad);
            cr.arc(cx, cy, r, 0, Math.PI * 2);
            cr.fill();

            // Delicate dial ring
            const rimGrad = new Cairo.LinearGradient(cx - r, cy - r, cx + r, cy + r);
            if (isPaper && isDay) {
                rimGrad.addColorStopRGBA(0, 0.06, 0.08, 0.14, 0.13);
                rimGrad.addColorStopRGBA(1, 0.06, 0.08, 0.14, 0.08);
            } else if (darkInkOnDial) {
                rimGrad.addColorStopRGBA(0, 0.08, 0.10, 0.16, 0.18);
                rimGrad.addColorStopRGBA(1, 1, 1, 1, 0.72);
            } else {
                rimGrad.addColorStopRGBA(0, 1, 1, 1, 0.46);
                rimGrad.addColorStopRGBA(0.5, 1, 1, 1, 0.12);
                rimGrad.addColorStopRGBA(1, 1, 1, 1, 0.30);
            }
            cr.setSource(rimGrad);
            cr.setLineWidth(1.0);
            cr.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
            cr.stroke();

            // 12 crisp Apple-style numerals/ticks
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let i = 0; i < 12; i++) {
                const angle = (i * Math.PI) / 6 - Math.PI / 2;
                const isMajor = i % 3 === 0;
                const innerR = isMajor ? r - 6.8 : r - 4.6;
                const outerR = r - 2.6;
                if (darkInkOnDial)
                    cr.setSourceRGBA(0.08, 0.10, 0.14, isMajor ? 0.88 : 0.38);
                else
                    cr.setSourceRGBA(1, 1, 1, isMajor ? 0.90 : 0.46);
                cr.setLineWidth(isMajor ? 1.55 : 0.95);
                cr.moveTo(cx + Math.cos(angle) * innerR, cy + Math.sin(angle) * innerR);
                cr.lineTo(cx + Math.cos(angle) * outerR, cy + Math.sin(angle) * outerR);
                cr.stroke();
            }

            // Hour hand
            const hAngle = (((hour % 12) + minute / 60) * Math.PI) / 6 - Math.PI / 2;
            if (darkInkOnDial)
                cr.setSourceRGBA(0.07, 0.09, 0.12, 0.96);
            else
                cr.setSourceRGBA(1, 1, 1, 0.97);
            cr.setLineWidth(2.6);
            cr.moveTo(cx - Math.cos(hAngle) * 3.0, cy - Math.sin(hAngle) * 3.0);
            cr.lineTo(cx + Math.cos(hAngle) * (r * 0.50), cy + Math.sin(hAngle) * (r * 0.50));
            cr.stroke();

            // Minute hand
            const mAngle = ((minute + second / 60) * Math.PI) / 30 - Math.PI / 2;
            if (darkInkOnDial)
                cr.setSourceRGBA(0.07, 0.09, 0.12, 0.90);
            else
                cr.setSourceRGBA(1, 1, 1, 0.95);
            cr.setLineWidth(1.8);
            cr.moveTo(cx - Math.cos(mAngle) * 3.5, cy - Math.sin(mAngle) * 3.5);
            cr.lineTo(cx + Math.cos(mAngle) * (r * 0.74), cy + Math.sin(mAngle) * (r * 0.74));
            cr.stroke();

            // Second hand
            if (showSeconds) {
                const sAngle = (second * Math.PI) / 30 - Math.PI / 2;
                cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.98);
                cr.setLineWidth(1.1);
                cr.moveTo(cx - Math.cos(sAngle) * 5.0, cy - Math.sin(sAngle) * 5.0);
                cr.lineTo(cx + Math.cos(sAngle) * (r * 0.80), cy + Math.sin(sAngle) * (r * 0.80));
                cr.stroke();

                cr.setSourceRGBA(accent[0], accent[1], accent[2], 1.0);
                cr.arc(cx, cy, 2.2, 0, Math.PI * 2);
                cr.fill();
            }

            // Center pivot cap (contrasts properly on both light & dark dials!)
            if (darkInkOnDial)
                cr.setSourceRGBA(0.07, 0.09, 0.12, 0.96);
            else
                cr.setSourceRGBA(1, 1, 1, 0.96);
            cr.arc(cx, cy, showSeconds ? 1.05 : 2.1, 0, Math.PI * 2);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }

    _tick() {
        if (this._destroyed)
            return;
        const localDt = GLib.DateTime.new_now_local();
        for (const slot of this._slots) {
            const remoteDt = getDateTimeForTz(slot.city.tz);
            slot.dt = remoteDt;
            slot.dayLabel.set_text(formatDayRelation(localDt, remoteDt));
            slot.offsetLabel.set_text(formatOffsetLabel(localDt, remoteDt));
            slot.dial.queue_repaint();
        }
    }

    _startTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        const showSeconds = this._settings.get_boolean('clock-show-seconds');
        const intervalSec = showSeconds ? 1 : 15;
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, intervalSec, () => {
            if (this._destroyed) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    onThemeChanged() {
        this._tick();
    }

    refresh() {
        if (this._destroyed)
            return;
        this._rebuildSlots();
        this._startTimer();
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        this._slots = [];
    }
}
