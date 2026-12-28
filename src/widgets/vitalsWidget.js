import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'gi://cairo';

import { drawArcGauge } from '../icons.js';
import { isLightThemeActive } from '../theme.js';

function readTextFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (ok)
            return new TextDecoder().decode(bytes);
    } catch (_e) {
        // Ignore
    }
    return null;
}

function readCpuTimes() {
    const content = readTextFile('/proc/stat');
    if (!content) return null;
    const firstLine = content.split('\n')[0];
    const parts = firstLine.trim().split(/\s+/).slice(1).map(Number);
    if (parts.length < 4 || parts.some(Number.isNaN))
        return null;
    const idle = parts[3] + (parts[4] || 0);
    const total = parts.reduce((acc, v) => acc + v, 0);
    return { idle, total };
}

function readRamFraction() {
    const content = readTextFile('/proc/meminfo');
    if (!content) return 0;
    const matchTotal = /MemTotal:\s+(\d+)/.exec(content);
    const matchAvail = /MemAvailable:\s+(\d+)/.exec(content);
    if (!matchTotal || !matchAvail) return 0;
    const total = parseInt(matchTotal[1], 10);
    const avail = parseInt(matchAvail[1], 10);
    if (total <= 0) return 0;
    return Math.max(0, Math.min(1, (total - avail) / total));
}

function readDiskFraction() {
    try {
        const root = Gio.File.new_for_path('/');
        const info = root.query_filesystem_info('filesystem::size,filesystem::free', null);
        const size = info.get_attribute_uint64('filesystem::size');
        const free = info.get_attribute_uint64('filesystem::free');
        if (size > 0)
            return Math.max(0, Math.min(1, (size - free) / size));
    } catch (_e) {
        // Ignore
    }
    return 0;
}

function readBatteryFraction() {
    const base = '/sys/class/power_supply';
    try {
        const dir = Gio.File.new_for_path(base);
        const iter = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = iter.next_file(null)) !== null) {
            const name = info.get_name();
            if (/^BAT/i.test(name)) {
                const cap = readTextFile(`${base}/${name}/capacity`);
                if (cap !== null) {
                    const pct = parseInt(cap.trim(), 10);
                    if (!Number.isNaN(pct))
                        return { found: true, value: Math.max(0, Math.min(1, pct / 100)) };
                }
            }
        }
    } catch (_e) {
        // Desktop without battery
    }
    return { found: false, value: 0 };
}

export class VitalsWidget {
    constructor(contentBox, settings, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._card = card;
        this._destroyed = false;
        this._timerId = 0;
        this._prevCpu = readCpuTimes();
        this._gauges = [];

        this._build();
        this._poll();
        this._startTimer();
    }

    _build() {
        const root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox.add_child(root);

        const titleLbl = new St.Label({
            text: 'SYSTEM VITALS',
            style_class: 'pane-vitals-title',
            x_align: Clutter.ActorAlign.START,
        });
        titleLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
        titleLbl.clutter_text.set_single_line_mode(true);
        root.add_child(titleLbl);

        const grid = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 6px;',
        });
        root.add_child(grid);

        const defs = [
            { id: 'cpu', label: 'CPU', color: [0.04, 0.52, 1.0] },
            { id: 'ram', label: 'RAM', color: [0.69, 0.32, 0.87] },
            { id: 'disk', label: 'DISK', color: [0.20, 0.78, 0.55] },
            { id: 'bat', label: 'BAT', color: [1.0, 0.62, 0.04] },
        ];

        for (let rowIdx = 0; rowIdx < 2; rowIdx++) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
            });
            for (let colIdx = 0; colIdx < 2; colIdx++) {
                const def = defs[rowIdx * 2 + colIdx];
                const cell = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });

                const g = {
                    ...def,
                    value: 0,
                    na: false,
                    area: null,
                    valLbl: null,
                };

                const overlay = new St.Widget({
                    layout_manager: new Clutter.BinLayout(),
                    width: 44,
                    height: 44,
                    x_align: Clutter.ActorAlign.CENTER,
                });
                const area = new St.DrawingArea({
                    width: 44,
                    height: 44,
                    reactive: false,
                });
                area.connect('repaint', a => {
                    const cr = a.get_context();
                    try {
                        const [w, h] = a.get_surface_size();
                        cr.setOperator(Cairo.Operator.CLEAR);
                        cr.paint();
                        cr.setOperator(Cairo.Operator.OVER);
                        drawArcGauge(cr, Math.min(w, h), g.na ? 0 : g.value, g.color, 0.16, isLightThemeActive(this._settings));
                    } finally {
                        cr.$dispose();
                    }
                });
                overlay.add_child(area);

                const valLbl = new St.Label({
                    text: '--',
                    style_class: 'pane-vitals-val',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                overlay.add_child(valLbl);
                cell.add_child(overlay);

                cell.add_child(new St.Label({
                    text: def.label,
                    style_class: 'pane-vitals-label',
                    x_align: Clutter.ActorAlign.CENTER,
                    style: 'margin-top: 2px;',
                }));

                g.area = area;
                g.valLbl = valLbl;
                this._gauges.push(g);
                row.add_child(cell);
            }
            grid.add_child(row);
        }
    }

    _poll() {
        if (this._destroyed)
            return;

        const curCpu = readCpuTimes();
        let cpuFrac = 0;
        if (curCpu && this._prevCpu) {
            const dTotal = curCpu.total - this._prevCpu.total;
            const dIdle = curCpu.idle - this._prevCpu.idle;
            if (dTotal > 0)
                cpuFrac = Math.max(0, Math.min(1, (dTotal - dIdle) / dTotal));
        }
        this._prevCpu = curCpu;

        const ramFrac = readRamFraction();
        const diskFrac = readDiskFraction();
        const bat = readBatteryFraction();

        for (const g of this._gauges) {
            if (g.id === 'cpu') {
                g.value = cpuFrac;
                g.na = false;
            } else if (g.id === 'ram') {
                g.value = ramFrac;
                g.na = false;
            } else if (g.id === 'disk') {
                g.value = diskFrac;
                g.na = false;
            } else if (g.id === 'bat') {
                g.na = !bat.found;
                g.value = bat.value;
            }
            g.valLbl.set_text(g.na ? 'AC' : `${Math.round(g.value * 100)}`);
            g.area.queue_repaint();
        }
    }

    _startTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        const secs = Math.max(1, Math.min(30, this._settings.get_int('vitals-interval')));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            if (this._destroyed) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    onThemeChanged() {
        for (const g of this._gauges)
            g.area?.queue_repaint();
    }

    refresh() {
        this._poll();
        this._startTimer();
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        this._gauges = [];
    }
}
