import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { BackdropManager } from './src/backdropManager.js';
import { BlurMyShellBridge } from './src/blurMyShell.js';
import { GlassCard } from './src/glassCard.js';
import {
    DEFAULT_WIDGET_ORDER,
    WIDGET_SPANS,
    cellToPixel,
    computeGridMetrics,
    findNearestFreeCell,
    getAvailableGridDirections,
    moveGridWidget,
    packGridBento,
    pixelToNearestCell,
    resolveGridCells,
} from './src/snapEngine.js';
import { SnapOverlay } from './src/snapOverlay.js';
import {
    destroyThemeHelper,
    readSystemPrefersDark,
    setSystemPrefersDarkOverride,
} from './src/theme.js';
import { CalendarWidget } from './src/widgets/calendarWidget.js';
import { WorldClockWidget } from './src/widgets/worldClockWidget.js';
import { WeatherWidget } from './src/widgets/weatherWidget.js';
import { MediaWidget } from './src/widgets/mediaWidget.js';
import { NotesWidget } from './src/widgets/notesWidget.js';
import { VitalsWidget } from './src/widgets/vitalsWidget.js';
import { SpotlightWidget } from './src/widgets/spotlightWidget.js';

const MARGIN = 24;
const UNIT = 176;

const WIDGET_DEFS = [
    { id: 'calendar', title: 'Calendar', settingKey: 'show-calendar', compact: true },
    { id: 'worldClock', title: 'World Clock', settingKey: 'show-world-clock', compact: true },
    { id: 'weather', title: 'Weather', settingKey: 'show-weather', compact: false },
    { id: 'vitals', title: 'System Vitals', settingKey: 'show-vitals', compact: true },
    { id: 'media', title: 'Now Playing', settingKey: 'show-media', compact: true },
    { id: 'notes', title: 'Quick Note', settingKey: 'show-notes', compact: true },
    { id: 'spotlight', title: 'Quick Search', settingKey: 'show-spotlight', compact: true },
];

function isDesktopWindowActor(actor) {
    if (!(actor instanceof Meta.WindowActor))
        return false;
    const win = actor.meta_window;
    if (!win)
        return false;
    return win.get_window_type() === Meta.WindowType.DESKTOP ||
        win.get_gtk_application_id() === 'com.rastersoft.ding';
}

export default class PaneExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._cards = new Map();
        this._widgets = new Map();
        this._cells = {}; // widgetId -> { col, row, colSpan, rowSpan }
        this._settingsSignals = [];
        this._shellSignals = [];
        this._idleId = 0;
        this._restacking = false;
        this._layerTargetVisible = true;

        setSystemPrefersDarkOverride(readSystemPrefersDark(this._interfaceSettings));

        this._layer = new Clutter.Actor({
            name: 'PaneWidgetsLayer',
            reactive: false,
            clip_to_allocation: false,
        });
        this._syncLayerToMonitor();

        this._desktopParent = global.window_group;
        this._desktopParent.add_child(this._layer);
        this._ensureLayerOrder();

        this._bmsBridge = new BlurMyShellBridge(() => this._syncBlurRadius());
        this._backdropManager = new BackdropManager(
            this._layer,
            this._settings.get_int('monitor-index'),
            this._getEffectiveBlurRadius()
        );

        this._snapOverlay = new SnapOverlay(this._layer, this._settings);
        this._arrangeBar = null;

        this._buildAllWidgets();
        this._connectSignals();
        this._syncOverviewVisibility(false);
        this._syncAdjustMode();

        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            this._ensureLayerOrder();
            this._backdropManager?.refreshAll();
            for (const card of this._cards.values())
                card.updateBackdropOffset(true);
            this._syncOverviewVisibility(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _getEffectiveBlurRadius() {
        if (this._settings?.get_boolean('sync-blur-my-shell') && this._bmsBridge?.available) {
            const sigma = this._bmsBridge.sigma;
            if (typeof sigma === 'number')
                return sigma;
        }
        return this._settings?.get_int('blur-radius') ?? 24;
    }

    _syncBlurRadius() {
        this._backdropManager?.setBlurRadius(this._getEffectiveBlurRadius());
        this._syncGlassAll(false);
    }

    _ensureLayerOrder() {
        if (!this._layer || !this._desktopParent || this._restacking)
            return;
        this._restacking = true;
        try {
            const parent = this._layer.get_parent();
            if (!parent)
                return;

            const children = parent.get_children();
            const bgGroup = Main.layoutManager._backgroundGroup;

            let firstNormalWindow = null;
            let topDesktopActor = (bgGroup && bgGroup.get_parent() === parent) ? bgGroup : null;

            for (const child of children) {
                if (child === this._layer)
                    continue;
                if (child instanceof Meta.WindowActor) {
                    if (isDesktopWindowActor(child))
                        topDesktopActor = child;
                    else if (!firstNormalWindow)
                        firstNormalWindow = child;
                }
            }

            if (firstNormalWindow) {
                const layerIdx = children.indexOf(this._layer);
                const winIdx = children.indexOf(firstNormalWindow);
                const desktopIdx = topDesktopActor ? children.indexOf(topDesktopActor) : -1;
                if (layerIdx > winIdx || (desktopIdx >= 0 && layerIdx < desktopIdx && desktopIdx < winIdx))
                    parent.set_child_below_sibling(this._layer, firstNormalWindow);
            } else if (topDesktopActor) {
                if (children.indexOf(this._layer) < children.indexOf(topDesktopActor))
                    parent.set_child_above_sibling(this._layer, topDesktopActor);
            }
        } catch (_e) {
            // Ignore transient hierarchy states
        } finally {
            this._restacking = false;
        }
    }

    _getTargetMonitor() {
        const monitors = Main.layoutManager.monitors;
        if (!monitors || monitors.length === 0)
            return { x: 0, y: 0, width: 1920, height: 1080, index: 0 };
        const idx = Math.max(0, Math.min(this._settings.get_int('monitor-index'), monitors.length - 1));
        return monitors[idx];
    }

    _getWorkareaBounds() {
        const mon = this._getTargetMonitor();
        const workarea = Main.layoutManager.getWorkAreaForMonitor(mon.index ?? 0) ?? mon;
        const minX = Math.max(12, (workarea.x - mon.x) + MARGIN);
        const minY = Math.max(12, (workarea.y - mon.y) + MARGIN);
        const maxX = Math.max(minX + 180, (workarea.x - mon.x) + workarea.width - MARGIN);
        const maxY = Math.max(minY + 180, (workarea.y - mon.y) + workarea.height - MARGIN);
        return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
    }

    _getGridMetrics() {
        const scale = this._settings.get_double('widget-scale');
        const unit = Math.round(UNIT * scale);
        const gap = this._settings.get_int('grid-gap');
        return computeGridMetrics(this._getWorkareaBounds(), unit, gap);
    }

    _widgetHeightOverride(id, scale) {
        return id === 'spotlight' ? Math.round(52 * scale) : null;
    }

    _loadSavedCells(visibleIds, metrics) {
        let parsed = {};
        try {
            const raw = JSON.parse(this._settings.get_string('widget-positions'));
            if (raw && typeof raw === 'object')
                parsed = raw;
        } catch (_e) {
            parsed = {};
        }

        const desired = {};
        let hasAny = false;
        for (const id of visibleIds) {
            const entry = parsed[id];
            const span = WIDGET_SPANS[id] ?? { colSpan: 1, rowSpan: 1 };
            if (entry && Number.isInteger(entry.col) && Number.isInteger(entry.row)) {
                desired[id] = { col: entry.col, row: entry.row, ...span };
                hasAny = true;
            } else if (entry && typeof entry.x === 'number' && typeof entry.y === 'number') {
                // Seamless migration from legacy pixel coordinates to nearest 2D grid cell
                desired[id] = pixelToNearestCell(entry.x, entry.y, span, metrics);
                hasAny = true;
            }
        }

        if (!hasAny)
            return packGridBento(visibleIds, metrics.cols, metrics.rows, DEFAULT_WIDGET_ORDER);

        // Place any newly enabled widgets cleanly next to existing ones
        const resolved = resolveGridCells(desired, visibleIds.filter(id => desired[id]), metrics.cols, metrics.rows);
        const placed = Object.entries(resolved).map(([id, c]) => ({ id, ...c }));
        for (const id of visibleIds) {
            if (!resolved[id]) {
                const span = WIDGET_SPANS[id] ?? { colSpan: 1, rowSpan: 1 };
                const effSpan = {
                    colSpan: Math.min(span.colSpan, metrics.cols),
                    rowSpan: Math.min(span.rowSpan, metrics.rows),
                };
                const slot = findNearestFreeCell(effSpan, 0, 0, placed, metrics.cols, metrics.rows);
                const cell = { id, col: slot.col, row: slot.row, ...effSpan };
                placed.push(cell);
                resolved[id] = { col: cell.col, row: cell.row, ...effSpan };
            }
        }
        return resolved;
    }

    _saveCells(cells) {
        const out = {};
        for (const [id, c] of Object.entries(cells)) {
            out[id] = { col: c.col, row: c.row };
        }
        this._settings.set_string('widget-positions', JSON.stringify(out));
    }

    _applyCells(nextCells, animate = true, springId = null) {
        this._cells = nextCells;
        const metrics = this._getGridMetrics();
        const scale = this._settings.get_double('widget-scale');

        for (const [id, cell] of Object.entries(nextCells)) {
            const card = this._cards.get(id);
            if (!card || card._destroyed) continue;
            const px = cellToPixel(cell, metrics, this._widgetHeightOverride(id, scale));
            if (animate)
                card.animateTo(px.x, px.y, { spring: id === springId, duration: 220 });
            else
                card.setCardGeometry(px.x, px.y, px.width, px.height);
        }

        this._saveCells(nextCells);
        this._syncArrowStates();
    }

    _syncArrowStates() {
        const metrics = this._getGridMetrics();
        for (const [id, card] of this._cards.entries()) {
            if (!card || card._destroyed) continue;
            card.syncArrowAvailability(getAvailableGridDirections(this._cells[id], metrics.cols, metrics.rows));
        }
    }

    _handleMoveDirection(widgetId, direction) {
        const metrics = this._getGridMetrics();
        const { cells: nextCells, moved } = moveGridWidget(
            this._cells,
            widgetId,
            direction,
            metrics.cols,
            metrics.rows
        );
        if (!moved)
            return;
        this._applyCells(nextCells, true, widgetId);
    }

    _autoSpaceWidgets(animate = true) {
        const metrics = this._getGridMetrics();
        const visibleIds = [...this._cards.keys()];
        const nextCells = packGridBento(visibleIds, metrics.cols, metrics.rows, DEFAULT_WIDGET_ORDER);
        this._applyCells(nextCells, animate, null);
    }

    _resetLayout() {
        this._autoSpaceWidgets(true);
    }

    _syncAdjustMode() {
        const active = this._settings.get_boolean('adjust-mode');
        const metrics = this._getGridMetrics();
        this._snapOverlay?.syncSize(this._layer.width, this._layer.height);
        this._snapOverlay?.setMetrics(metrics);
        this._snapOverlay?.setAdjustMode(active);
        this._syncGlassAll(false);
        this._syncArrowStates();

        if (active) {
            if (!this._arrangeBar) {
                this._arrangeBar = new St.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    style_class: 'pane-arrange-bar',
                    reactive: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                this._arrangeBar.add_child(new St.Label({
                    text: 'Use arrows to move widgets',
                    style_class: 'pane-arrange-title',
                    y_align: Clutter.ActorAlign.CENTER,
                }));

                const tidyBtn = new St.Button({
                    label: 'Tidy Up',
                    style_class: 'pane-arrange-btn',
                    can_focus: false,
                });
                tidyBtn.connect('clicked', () => this._autoSpaceWidgets(true));
                this._arrangeBar.add_child(tidyBtn);

                const resetBtn = new St.Button({
                    label: 'Reset',
                    style_class: 'pane-arrange-btn',
                    can_focus: false,
                });
                resetBtn.connect('clicked', () => this._resetLayout());
                this._arrangeBar.add_child(resetBtn);

                const doneBtn = new St.Button({
                    label: 'Done',
                    style_class: 'pane-arrange-btn pane-arrange-btn-done',
                    can_focus: false,
                });
                doneBtn.connect('clicked', () => this._settings.set_boolean('adjust-mode', false));
                this._arrangeBar.add_child(doneBtn);

                Main.uiGroup.add_child(this._arrangeBar);
            }
            const mon = this._getTargetMonitor();
            const workarea = Main.layoutManager.getWorkAreaForMonitor(mon.index ?? 0) ?? mon;
            const barW = Math.max(360, this._arrangeBar.width || 410);
            this._arrangeBar.set_position(
                Math.round(mon.x + (mon.width - barW) / 2),
                Math.round(workarea.y + 14)
            );
            this._arrangeBar.show();
        } else if (this._arrangeBar) {
            this._arrangeBar.hide();
        }
    }

    _syncLayerToMonitor() {
        if (!this._layer)
            return;
        const mon = this._getTargetMonitor();
        this._layer.set_position(mon.x, mon.y);
        this._layer.set_size(mon.width, mon.height);
        this._snapOverlay?.syncSize(mon.width, mon.height);
    }

    _createWidgetInstance(id, box, card) {
        switch (id) {
        case 'calendar':
            return new CalendarWidget(box, this._settings, card);
        case 'worldClock':
            return new WorldClockWidget(box, this._settings, card);
        case 'weather':
            return new WeatherWidget(box, this._settings, card);
        case 'media':
            return new MediaWidget(box, this._settings, visible => {
                if (card && !card._destroyed)
                    card.visible = visible;
            }, card);
        case 'notes':
            return new NotesWidget(box, this._settings, card);
        case 'vitals':
            return new VitalsWidget(box, this._settings, card);
        case 'spotlight':
            return new SpotlightWidget(box, this._settings, card);
        default:
            return null;
        }
    }

    _mountSingleWidget(def, px, animate = false) {
        const card = new GlassCard({
            widgetId: def.id,
            title: def.title,
            width: px.width,
            height: px.height,
            x: px.x,
            y: px.y,
            settings: this._settings,
            backdropManager: this._backdropManager,
            compactPadding: def.compact,
            onMoveDirection: (id, dir) => this._handleMoveDirection(id, dir),
            onAutoSpace: () => this._autoSpaceWidgets(true),
            onToggleAdjust: () => {
                this._settings.set_boolean('adjust-mode', !this._settings.get_boolean('adjust-mode'));
            },
            onRefresh: () => this._widgets.get(def.id)?.refresh?.(),
            onOpenPrefs: () => this.openPreferences(),
            onResetLayout: () => this._resetLayout(),
        });

        this._layer.add_child(card);
        this._cards.set(def.id, card);

        const widget = this._createWidgetInstance(def.id, card.bodyBox, card);
        this._widgets.set(def.id, widget);

        if (animate)
            card.animateEntrance();
        this._ensureLayerOrder();
        return card;
    }

    _handleWidgetToggle(def) {
        const shouldShow = this._settings.get_boolean(def.settingKey);
        const existingCard = this._cards.get(def.id);
        const metrics = this._getGridMetrics();
        const scale = this._settings.get_double('widget-scale');

        if (shouldShow && !existingCard) {
            const span = WIDGET_SPANS[def.id] ?? { colSpan: 1, rowSpan: 1 };
            const effSpan = {
                colSpan: Math.min(span.colSpan, metrics.cols),
                rowSpan: Math.min(span.rowSpan, metrics.rows),
            };
            const placed = Object.entries(this._cells).map(([id, c]) => ({ id, ...c }));
            const slot = findNearestFreeCell(effSpan, 0, 0, placed, metrics.cols, metrics.rows);
            const cell = { col: slot.col, row: slot.row, ...effSpan };
            this._cells[def.id] = cell;

            const px = cellToPixel(cell, metrics, this._widgetHeightOverride(def.id, scale));
            this._mountSingleWidget(def, px, true);
            this._saveCells(this._cells);
            this._syncArrowStates();
        } else if (!shouldShow && existingCard) {
            const widget = this._widgets.get(def.id);
            this._widgets.delete(def.id);
            this._cards.delete(def.id);
            delete this._cells[def.id];
            this._saveCells(this._cells);

            existingCard.animateExit(() => {
                try { widget?.destroy(); } catch (_e) {}
                try {
                    existingCard.cleanup();
                    existingCard.destroy();
                } catch (_e) {}
            });
            this._syncArrowStates();
        }
    }

    _buildAllWidgets() {
        this._destroyAllWidgets();

        const metrics = this._getGridMetrics();
        const scale = this._settings.get_double('widget-scale');
        const activeDefs = WIDGET_DEFS.filter(d => this._settings.get_boolean(d.settingKey));
        const visibleIds = activeDefs.map(d => d.id);

        this._cells = this._loadSavedCells(visibleIds, metrics);
        this._snapOverlay?.setMetrics(metrics);

        for (const def of activeDefs) {
            const cell = this._cells[def.id];
            const px = cellToPixel(cell, metrics, this._widgetHeightOverride(def.id, scale));
            this._mountSingleWidget(def, px, false);
        }

        this._saveCells(this._cells);
        this._syncArrowStates();
        this._ensureLayerOrder();
    }

    _destroyAllWidgets() {
        for (const widget of this._widgets.values()) {
            try { widget.destroy(); } catch (e) { console.warn(`Pane: error destroying widget: ${e}`); }
        }
        this._widgets.clear();

        for (const card of this._cards.values()) {
            try {
                card.cleanup();
                card.destroy();
            } catch (e) {
                console.warn(`Pane: error destroying card: ${e}`);
            }
        }
        this._cards.clear();
        this._cells = {};
    }

    _syncGlassAll(repaintContents = false) {
        const prefersDark = readSystemPrefersDark(this._interfaceSettings);
        setSystemPrefersDarkOverride(prefersDark);

        for (const card of this._cards.values()) {
            try { card.syncGlassAppearance(prefersDark); } catch (_e) {}
        }

        if (repaintContents) {
            for (const [id, widget] of this._widgets.entries()) {
                try {
                    if (typeof widget.onThemeChanged === 'function')
                        widget.onThemeChanged(prefersDark);
                    else if (id === 'worldClock' || id === 'notes' || id === 'vitals' || id === 'calendar' || id === 'spotlight')
                        widget.refresh?.();
                } catch (_e) {}
            }
        }
        this._snapOverlay?.setAdjustMode(this._settings.get_boolean('adjust-mode'));
    }

    _syncOverviewVisibility(animate = true, forceRestart = false) {
        if (!this._layer)
            return;
        const showInOverview = this._settings.get_boolean('show-in-overview');
        const inOverview = Main.overview.visibleTarget;
        const visible = showInOverview || !inOverview;

        if (!animate) {
            this._layer.remove_all_transitions();
            this._layerTargetVisible = visible;
            this._layer.opacity = visible ? 255 : 0;
            this._layer.visible = visible;
            return;
        }

        if (!forceRestart && this._layerTargetVisible === visible) {
            const curTargetOpacity = visible ? 255 : 0;
            if (this._layer.get_transition('opacity') || this._layer.opacity === curTargetOpacity)
                return;
        }

        this._layerTargetVisible = visible;
        this._layer.remove_all_transitions();

        if (visible) {
            if (!this._layer.visible) {
                this._layer.opacity = 0;
                this._layer.show();
            }
            this._layer.ease({
                opacity: 255,
                delay: 90,
                duration: 360,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._layer.ease({
                opacity: 0,
                duration: 210,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (!this._layerTargetVisible && this._layer)
                        this._layer.hide();
                },
            });
        }
    }

    _pulseWorkspaceTransition() {
        if (!this._layer)
            return;
        this._ensureLayerOrder();
        if (!this._layerTargetVisible || Main.overview.visibleTarget)
            return;
        this._layer.remove_all_transitions();
        this._layer.show();
        this._layer.opacity = 0;
        this._layer.ease({
            opacity: 255,
            delay: 80,
            duration: 380,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _onSystemThemeChanged() {
        this._syncGlassAll(true);
        this._backdropManager?.refreshAll();
        this._backdropManager?.scheduleRefresh(80);
        this._backdropManager?.scheduleRefresh(260);
    }

    _connectSignals() {
        const bind = (key, fn) => {
            const id = this._settings.connect(`changed::${key}`, fn);
            this._settingsSignals.push(id);
        };

        for (const key of [
            'glass-preset', 'glass-opacity', 'glass-tint-color',
            'refraction-strength', 'specular-intensity', 'saturation-boost',
            'corner-radius', 'enable-shadow',
        ]) {
            bind(key, () => this._syncGlassAll(key === 'glass-preset'));
        }

        bind('blur-radius', () => this._syncBlurRadius());
        bind('sync-blur-my-shell', () => this._syncBlurRadius());
        bind('show-in-overview', () => this._syncOverviewVisibility(true));

        bind('monitor-index', () => {
            this._syncLayerToMonitor();
            this._backdropManager?.setMonitor(this._settings.get_int('monitor-index'));
            this._buildAllWidgets();
        });

        bind('widget-scale', () => this._buildAllWidgets());
        bind('grid-gap', () => {
            const metrics = this._getGridMetrics();
            this._snapOverlay?.setMetrics(metrics);
            this._applyCells(resolveGridCells(this._cells, [...this._cards.keys()], metrics.cols, metrics.rows), true, null);
        });
        bind('layout-reset-nonce', () => this._resetLayout());
        bind('auto-space-nonce', () => this._autoSpaceWidgets(true));
        bind('adjust-mode', () => this._syncAdjustMode());

        for (const def of WIDGET_DEFS)
            bind(def.settingKey, () => this._handleWidgetToggle(def));

        bind('calendar-week-start', () => this._widgets.get('calendar')?.refresh());
        bind('calendar-show-year', () => this._widgets.get('calendar')?.refresh());

        for (const key of ['clock-cities', 'clock-show-seconds', 'clock-accent-color', 'clock-link-weather'])
            bind(key, () => this._widgets.get('worldClock')?.refresh());

        for (const key of [
            'weather-city', 'weather-latitude', 'weather-longitude', 'weather-timezone',
            'weather-unit', 'weather-refresh-minutes', 'weather-auto-location',
            'weather-refresh-nonce',
        ]) {
            bind(key, () => {
                this._widgets.get('weather')?.refresh();
                if ((key === 'weather-city' || key === 'weather-timezone') &&
                    this._settings.get_boolean('clock-link-weather')) {
                    this._widgets.get('worldClock')?.refresh();
                }
            });
        }

        for (const key of ['media-show-progress', 'media-hide-when-idle'])
            bind(key, () => this._widgets.get('media')?.refresh());

        for (const key of ['notes-mode', 'notes-text', 'notes-icon', 'notes-checklist'])
            bind(key, () => this._widgets.get('notes')?.refresh());

        bind('vitals-interval', () => this._widgets.get('vitals')?.refresh());

        this._shellSignals.push([
            this._interfaceSettings,
            this._interfaceSettings.connect('changed::color-scheme', () => this._onSystemThemeChanged()),
        ]);
        if (!this._interfaceSettings.settings_schema?.has_key?.('color-scheme')) {
            this._shellSignals.push([
                this._interfaceSettings,
                this._interfaceSettings.connect('changed::gtk-theme', () => this._onSystemThemeChanged()),
            ]);
        }

        this._shellSignals.push([
            global.display,
            global.display.connect('restacked', () => this._ensureLayerOrder()),
        ]);
        this._shellSignals.push([
            global.window_group,
            global.window_group.connect('child-added', (_g, actor) => {
                if (actor !== this._layer)
                    this._ensureLayerOrder();
            }),
        ]);
        this._shellSignals.push([
            global.window_group,
            global.window_group.connect('child-removed', () => this._ensureLayerOrder()),
        ]);
        this._shellSignals.push([
            global.window_manager,
            global.window_manager.connect('switch-workspace', () => this._pulseWorkspaceTransition()),
        ]);

        this._shellSignals.push([
            Main.layoutManager,
            Main.layoutManager.connect('monitors-changed', () => {
                this._syncLayerToMonitor();
                this._ensureLayerOrder();
                for (const card of this._cards.values())
                    card.releaseGlassTarget?.();
                this._backdropManager?.setMonitor(this._settings.get_int('monitor-index'));
                this._buildAllWidgets();
            }),
        ]);
        this._shellSignals.push([
            Main.layoutManager,
            Main.layoutManager.connect('startup-complete', () => {
                this._ensureLayerOrder();
                this._backdropManager?.refreshAll();
                for (const card of this._cards.values())
                    card.updateBackdropOffset(true);
                this._syncOverviewVisibility(true);
            }),
        ]);
        this._shellSignals.push([
            Main.overview,
            Main.overview.connect('showing', () => this._syncOverviewVisibility(true)),
        ]);
        this._shellSignals.push([
            Main.overview,
            Main.overview.connect('hiding', () => this._syncOverviewVisibility(true)),
        ]);
        this._shellSignals.push([
            Main.overview,
            Main.overview.connect('hidden', () => {
                this._ensureLayerOrder();
                this._syncOverviewVisibility(true);
            }),
        ]);
    }

    disable() {
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }

        for (const id of this._settingsSignals) {
            try { this._settings?.disconnect(id); } catch (_e) {}
        }
        this._settingsSignals = [];

        for (const [obj, id] of this._shellSignals) {
            try { obj.disconnect(id); } catch (_e) {}
        }
        this._shellSignals = [];

        this._destroyAllWidgets();

        if (this._arrangeBar) {
            this._arrangeBar.destroy();
            this._arrangeBar = null;
        }
        if (this._snapOverlay) {
            this._snapOverlay.destroy();
            this._snapOverlay = null;
        }
        if (this._bmsBridge) {
            this._bmsBridge.destroy();
            this._bmsBridge = null;
        }
        if (this._backdropManager) {
            this._backdropManager.destroy();
            this._backdropManager = null;
        }
        if (this._layer) {
            this._layer.destroy();
            this._layer = null;
        }

        destroyThemeHelper();
        this._desktopParent = null;
        this._interfaceSettings = null;
        this._settings = null;
    }
}
