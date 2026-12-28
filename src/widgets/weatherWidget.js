import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import Cairo from 'gi://cairo';

import { drawWeatherIcon, describeWeatherCode } from '../icons.js';
import { resolveTheme } from '../theme.js';

const DesktopAppInfo = GioUnix?.DesktopAppInfo ?? Gio.DesktopAppInfo;

const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pane-widgets']);
const CACHE_FILE = GLib.build_filenamev([CACHE_DIR, 'weather.json']);

function formatHourLabel(isoStr) {
    const match = /T(\d{2}):/.exec(isoStr);
    if (!match)
        return '';
    const h = parseInt(match[1], 10);
    if (h === 0) return '12 AM';
    if (h === 12) return '12 PM';
    return h > 12 ? `${h - 12} PM` : `${h} AM`;
}

function drawRoundedPath(cr, x, y, w, h, r) {
    const crR = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - crR, y + crR, crR, -Math.PI / 2, 0);
    cr.arc(x + w - crR, y + h - crR, crR, 0, Math.PI / 2);
    cr.arc(x + crR, y + h - crR, crR, Math.PI / 2, Math.PI);
    cr.arc(x + crR, y + crR, crR, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

export class WeatherWidget {
    constructor(contentBox, settings, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card ?? contentBox.get_parent();
        this._destroyed = false;
        this._session = new Soup.Session({ timeout: 12 });
        this._cancellable = new Gio.Cancellable();
        this._timerId = 0;
        this._retryId = 0;
        this._data = null;
        this._suppressSettingsRefresh = false;

        this._build();
        this._syncSkySurface();
        this._loadCache();
        this._scheduleRefresh(true);
    }

    _build() {
        this._root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox.add_child(this._root);

        // Register custom macOS Weather sky gradient painter (used in Paper mode!)
        if (this._card?.setCustomSurfacePainter) {
            this._card.setCustomSurfacePainter((cr, w, h, r, theme) => {
                if (!theme?.isPaper)
                    return false;
                const code = this._data?.currentCode ?? 0;
                const isDay = this._data?.isDay ?? true;

                drawRoundedPath(cr, 0.5, 0.5, w - 1, h - 1, r);
                const grad = new Cairo.LinearGradient(0, 0, 0, h);
                if (!isDay) {
                    // Deep macOS Night Weather indigo gradient
                    grad.addColorStopRGBA(0, 0.08, 0.13, 0.28, 0.98);
                    grad.addColorStopRGBA(0.6, 0.16, 0.23, 0.42, 0.98);
                    grad.addColorStopRGBA(1, 0.24, 0.29, 0.46, 0.98);
                } else if (code >= 51 || code === 3 || code === 45 || code === 48) {
                    // Soft slate overcast/rainy macOS Weather gradient
                    grad.addColorStopRGBA(0, 0.28, 0.37, 0.49, 0.98);
                    grad.addColorStopRGBA(1, 0.42, 0.51, 0.62, 0.98);
                } else {
                    // Crisp iconic macOS Sunny Blue Sky gradient (matches Image 2!)
                    grad.addColorStopRGBA(0, 0.16, 0.44, 0.78, 0.98);
                    grad.addColorStopRGBA(0.55, 0.32, 0.58, 0.85, 0.98);
                    grad.addColorStopRGBA(1, 0.50, 0.70, 0.88, 0.98);
                }
                cr.setSource(grad);
                cr.fill();
                return true;
            });
        }

        const topRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        this._root.add_child(topRow);

        const leftCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(leftCol);

        this._cityBtn = new St.Button({
            can_focus: false,
            x_align: Clutter.ActorAlign.START,
            style: 'background-color: transparent; padding: 0; border: none;',
            child: new St.Label({
                text: this._settings.get_string('weather-city') || 'Weather',
                style_class: 'pane-weather-city',
                x_align: Clutter.ActorAlign.START,
            }),
        });
        this._cityLabel = this._cityBtn.child;
        this._cityLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._cityBtn.connect('clicked', () => {
            try {
                const app = DesktopAppInfo.new('org.gnome.Weather.desktop');
                app?.launch([], null);
            } catch (_e) {
                // GNOME Weather not installed
            }
        });
        leftCol.add_child(this._cityBtn);

        this._tempLabel = new St.Label({
            text: '--°',
            style_class: 'pane-weather-temp',
            x_align: Clutter.ActorAlign.START,
        });
        leftCol.add_child(this._tempLabel);

        const rightCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        topRow.add_child(rightCol);

        this._currentIcon = new St.DrawingArea({
            width: 30,
            height: 30,
            x_align: Clutter.ActorAlign.END,
            reactive: false,
        });
        this._currentIcon.connect('repaint', area => {
            const cr = area.get_context();
            try {
                const [w, h] = area.get_surface_size();
                cr.setOperator(Cairo.Operator.CLEAR);
                cr.paint();
                cr.setOperator(Cairo.Operator.OVER);
                const code = this._data?.currentCode ?? 2;
                const isDay = this._data?.isDay ?? true;
                drawWeatherIcon(cr, Math.min(w, h), code, isDay);
            } finally {
                cr.$dispose();
            }
        });
        rightCol.add_child(this._currentIcon);

        this._condLabel = new St.Label({
            text: 'Updating…',
            style_class: 'pane-weather-cond',
            x_align: Clutter.ActorAlign.END,
        });
        rightCol.add_child(this._condLabel);

        this._hlLabel = new St.Label({
            text: 'H:--° L:--°',
            style_class: 'pane-weather-hl',
            x_align: Clutter.ActorAlign.END,
        });
        rightCol.add_child(this._hlLabel);

        this._root.add_child(new St.Widget({ y_expand: true }));

        this._divider = new St.Widget({
            style_class: 'pane-weather-divider',
            x_expand: true,
        });
        this._root.add_child(this._divider);

        this._hourlyRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        this._root.add_child(this._hourlyRow);

        this._hourlySlots = [];
        for (let i = 0; i < 6; i++) {
            const col = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: 'spacing: 2px;',
            });
            const timeLbl = new St.Label({
                text: '--',
                style_class: 'pane-weather-hour',
                x_align: Clutter.ActorAlign.CENTER,
            });
            col.add_child(timeLbl);

            const slotData = { code: 2, isDay: true, timeLbl, tempLbl: null, iconArea: null };
            const iconArea = new St.DrawingArea({
                width: 24,
                height: 24,
                x_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            iconArea.connect('repaint', area => {
                const cr = area.get_context();
                try {
                    const [w, h] = area.get_surface_size();
                    cr.setOperator(Cairo.Operator.CLEAR);
                    cr.paint();
                    cr.setOperator(Cairo.Operator.OVER);
                    drawWeatherIcon(cr, Math.min(w, h), slotData.code, slotData.isDay);
                } finally {
                    cr.$dispose();
                }
            });
            col.add_child(iconArea);

            const tempLbl = new St.Label({
                text: '--°',
                style_class: 'pane-weather-htemp',
                x_align: Clutter.ActorAlign.CENTER,
            });
            col.add_child(tempLbl);

            slotData.iconArea = iconArea;
            slotData.tempLbl = tempLbl;
            this._hourlySlots.push(slotData);
            this._hourlyRow.add_child(col);
        }
    }

    _syncSkySurface() {
        const theme = resolveTheme(this._settings);
        if (theme.isPaper)
            this._root?.add_style_class_name('pane-weather-on-sky');
        else
            this._root?.remove_style_class_name('pane-weather-on-sky');
        this._card?.repaintSurface?.();
        this._currentIcon?.queue_repaint();
        for (const s of this._hourlySlots)
            s.iconArea?.queue_repaint();
    }

    onThemeChanged() {
        this._syncSkySurface();
    }

    _loadCache() {
        try {
            if (!GLib.file_test(CACHE_FILE, GLib.FileTest.EXISTS))
                return;
            const [ok, bytes] = GLib.file_get_contents(CACHE_FILE);
            if (!ok)
                return;
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            if (parsed && typeof parsed.temp === 'number') {
                this._data = parsed;
                this._renderData();
            }
        } catch (_e) {
            // Ignore malformed cache
        }
    }

    _saveCache(data) {
        try {
            GLib.mkdir_with_parents(CACHE_DIR, 0o755);
            GLib.file_set_contents(CACHE_FILE, JSON.stringify(data));
        } catch (_e) {
            // Ignore cache write errors
        }
    }

    _renderData() {
        if (this._destroyed || !this._data)
            return;
        const d = this._data;
        const city = this._settings.get_string('weather-city') || d.city || 'Weather';
        this._cityLabel.set_text(city);
        this._tempLabel.set_text(`${Math.round(d.temp)}°`);
        this._condLabel.set_text(describeWeatherCode(d.currentCode));
        this._hlLabel.set_text(`H:${Math.round(d.high)}°  L:${Math.round(d.low)}°`);
        this._currentIcon.queue_repaint();
        this._card?.repaintSurface?.();

        const hourly = Array.isArray(d.hourly) ? d.hourly : [];
        for (let i = 0; i < this._hourlySlots.length; i++) {
            const slot = this._hourlySlots[i];
            const item = hourly[i];
            if (item) {
                slot.timeLbl.set_text(item.label);
                slot.tempLbl.set_text(`${Math.round(item.temp)}°`);
                slot.code = item.code;
                slot.isDay = item.isDay;
                slot.iconArea.queue_repaint();
            }
        }
    }

    _scheduleRefresh(immediate = false) {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }

        if (immediate)
            this.fetchNow();

        const mins = Math.max(5, Math.min(180, this._settings.get_int('weather-refresh-minutes')));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, mins * 60, () => {
            if (this._destroyed) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this.fetchNow();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _fetchJson(url, callback) {
        if (this._destroyed || !this._session)
            return;
        const msg = Soup.Message.new('GET', url);
        if (!msg) {
            callback(null);
            return;
        }
        msg.request_headers.append('User-Agent', 'Pane/1.0');
        this._session.send_and_read_async(
            msg,
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (session, res) => {
                if (this._destroyed)
                    return;
                try {
                    const bytes = session.send_and_read_finish(res);
                    if (msg.get_status() !== Soup.Status.OK || !bytes) {
                        callback(null);
                        return;
                    }
                    const text = new TextDecoder().decode(bytes.get_data());
                    callback(JSON.parse(text));
                } catch (_e) {
                    callback(null);
                }
            }
        );
    }

    fetchNow() {
        if (this._destroyed)
            return;

        if (this._settings.get_boolean('weather-auto-location')) {
            this._fetchJson('https://ipwho.is/', geo => {
                if (this._destroyed)
                    return;
                if (geo && geo.success !== false && typeof geo.latitude === 'number' && typeof geo.longitude === 'number') {
                    const detectedCity = geo.city || geo.region || this._settings.get_string('weather-city');
                    const detectedTz = geo.timezone?.id || '';
                    if (detectedCity && detectedCity !== this._settings.get_string('weather-city')) {
                        this._suppressSettingsRefresh = true;
                        this._settings.set_string('weather-city', detectedCity);
                        this._suppressSettingsRefresh = false;
                    }
                    if (detectedTz && this._settings.settings_schema?.has_key?.('weather-timezone') &&
                        detectedTz !== this._settings.get_string('weather-timezone')) {
                        this._suppressSettingsRefresh = true;
                        this._settings.set_string('weather-timezone', detectedTz);
                        this._suppressSettingsRefresh = false;
                    }
                    this._fetchForecast(geo.latitude, geo.longitude, detectedCity);
                } else {
                    this._fetchForecast(
                        this._settings.get_double('weather-latitude'),
                        this._settings.get_double('weather-longitude'),
                        this._settings.get_string('weather-city')
                    );
                }
            });
        } else {
            this._fetchForecast(
                this._settings.get_double('weather-latitude'),
                this._settings.get_double('weather-longitude'),
                this._settings.get_string('weather-city')
            );
        }
    }

    _fetchForecast(lat, lon, cityLabel) {
        const unit = this._settings.get_string('weather-unit') === 'celsius' ? 'celsius' : 'fahrenheit';
        const url =
            `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
            `&current=temperature_2m,weather_code,is_day` +
            `&hourly=temperature_2m,weather_code,is_day` +
            `&daily=temperature_2m_max,temperature_2m_min` +
            `&temperature_unit=${unit}&timezone=auto&forecast_days=2`;

        this._fetchJson(url, json => {
            if (this._destroyed)
                return;
            if (!json || !json.current || !json.hourly || !json.daily) {
                if (!this._data)
                    this._condLabel.set_text('Offline');
                if (!this._retryId) {
                    this._retryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 90, () => {
                        this._retryId = 0;
                        if (!this._destroyed)
                            this.fetchNow();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return;
            }

            const curTime = json.current.time || '';
            const times = json.hourly.time || [];
            let startIdx = times.findIndex(t => t >= curTime);
            if (startIdx < 0) startIdx = 0;

            const hourly = [];
            for (let i = startIdx; i < Math.min(times.length, startIdx + 6); i++) {
                hourly.push({
                    label: i === startIdx ? 'NOW' : formatHourLabel(times[i]),
                    temp: json.hourly.temperature_2m[i],
                    code: json.hourly.weather_code[i] ?? 2,
                    isDay: (json.hourly.is_day?.[i] ?? 1) === 1,
                });
            }

            if (json.timezone && typeof json.timezone === 'string' &&
                this._settings.settings_schema?.has_key?.('weather-timezone') &&
                json.timezone !== this._settings.get_string('weather-timezone')) {
                this._suppressSettingsRefresh = true;
                this._settings.set_string('weather-timezone', json.timezone);
                this._suppressSettingsRefresh = false;
            }

            const parsed = {
                city: cityLabel || 'Weather',
                unit,
                temp: json.current.temperature_2m,
                currentCode: json.current.weather_code ?? 2,
                isDay: (json.current.is_day ?? 1) === 1,
                high: json.daily.temperature_2m_max?.[0] ?? json.current.temperature_2m,
                low: json.daily.temperature_2m_min?.[0] ?? json.current.temperature_2m,
                hourly,
                updatedAt: Date.now(),
            };

            this._data = parsed;
            this._saveCache(parsed);
            this._renderData();
        });
    }

    refresh() {
        if (this._suppressSettingsRefresh)
            return;
        this._cityLabel.set_text(this._settings.get_string('weather-city') || 'Weather');
        this._syncSkySurface();
        this._scheduleRefresh(true);
    }

    destroy() {
        this._destroyed = true;
        this._card?.setCustomSurfacePainter?.(null);
        this._card = null;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        try {
            this._cancellable?.cancel();
        } catch (_e) {
            // Ignore
        }
        this._session?.abort?.();
        this._session = null;
        this._cancellable = null;
    }
}
