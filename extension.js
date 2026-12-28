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
    computeAutoSpacedLayout,
    computeDropLayout,
    computeSmartSnap,
    findBestSlot,
    getAvailableDirections,
    moveWidgetByDirection,
    normalizeWidgetOrder,
    rectsOverlap,
    resolveAllOverlaps,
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

const GAP = 14;
const MARGIN = 24;
const UNIT = 176;
const WIDE = UNIT * 2 + GAP; // 366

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
        this._settingsSignals = [];
        this._shellSignals = [];
        this._idleId = 0;
        this._restacking = false;
        this._layerTargetVisible = true;

        // Seed exact system Light/Dark state before building any card
        setSystemPrefersDarkOverride(readSystemPrefersDark(this._interfaceSettings));

        this._layer = new Clutter.Actor({
            name: 'PaneWidgetsLayer',
            reactive: false,
            clip_to_allocation: false,
        });
        this._syncLayerToMonitor();

        // Mount in global.window_group, strictly above wallpaper/desktop icons and
        // strictly BELOW every normal application window.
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
                    if (isDesktopWindowActor(child)) {
                        topDesktopActor = child;
                    } else if (!firstNormalWindow) {
                        firstNormalWindow = child;
                    }
                }
            }

            if (firstNormalWindow) {
                const layerIdx = children.indexOf(this._layer);
                const winIdx = children.indexOf(firstNormalWindow);
                const desktopIdx = topDesktopActor ? children.indexOf(topDesktopActor) : -1;
                if (layerIdx > winIdx || (desktopIdx >= 0 && layerIdx < desktopIdx && desktopIdx < winIdx)) {
                    parent.set_child_below_sibling(this._layer, firstNormalWindow);
                }
            } else if (topDesktopActor) {
                const layerIdx = children.indexOf(this._layer);
                const desktopIdx = children.indexOf(topDesktopActor);
                if (layerIdx < desktopIdx) {
                    parent.set_child_above_sibling(this._layer, topDesktopActor);
                }
            }
        } catch (_e) {
            // Ignore transient hierarchy states
        } finally {
            this._restacking = false;
        }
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
        const radius = this._getEffectiveBlurRadius();
        this._backdropManager?.setBlurRadius(radius);
        this._syncGlassAll(false);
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
        const pad = 20;
        const minX = Math.max(8, (workarea.x - mon.x) + pad);
        const minY = Math.max(8, (workarea.y - mon.y) + pad);
        const maxX = Math.max(minX + 120, (workarea.x - mon.x) + workarea.width - pad);
        const maxY = Math.max(minY + 120, (workarea.y - mon.y) + workarea.height - pad);
        return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
    }

    _getOtherRects(excludeId) {
        const others = [];
        for (const [id, card] of this._cards.entries()) {
            if (id !== excludeId && card.visible && !card._destroyed) {
                others.push({ id, x: card.x, y: card.y, width: card.width, height: card.height });
            }
        }
        return others;
    }

    _handleDragSnap(widgetId, rawX, rawY, width, height, prevSnapState) {
        const others = this._getOtherRects(widgetId);
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');
        const threshold = this._settings.get_int('snap-distance');
        const result = computeSmartSnap(
            { x: rawX, y: rawY, width, height },
            others,
            bounds,
            gap,
            threshold,
            prevSnapState
        );
        this._snapOverlay?.setSnapPreview(result.guides, result.didSnap ? result.targetRect : null);
        return result;
    }

    _handleDragDrop(widgetId, targetX, targetY, width, height, didSnap) {
        const others = this._getOtherRects(widgetId);
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');

        const { moving, displaced } = computeDropLayout(
            widgetId,
            { x: targetX, y: targetY, width, height },
            others,
            bounds,
            gap
        );

        const saved = this._loadSavedPositions();
        saved[widgetId] = { x: moving.x, y: moving.y };

        // Smoothly glide any colliding neighbor cards out of the way!
        for (const [otherId, pos] of Object.entries(displaced)) {
            const otherCard = this._cards.get(otherId);
            if (otherCard && !otherCard._destroyed) {
                saved[otherId] = { x: pos.x, y: pos.y };
                otherCard.animateTo(pos.x, pos.y, { spring: false, duration: 240, scale: 1.0 });
            }
        }

        this._settings.set_string('widget-positions', JSON.stringify(saved));
        this._snapOverlay?.clearGuides();
        if (didSnap) {
            this._snapOverlay?.triggerSnapPulse({ x: moving.x, y: moving.y, width, height });
        }
        this._snapOverlay?.raiseOverlays?.();
        return moving;
    }

    _loadWidgetOrder() {
        try {
            const parsed = JSON.parse(this._settings.get_string('widget-order'));
            if (Array.isArray(parsed))
                return parsed;
        } catch (_e) {
            // Fall back to default order
        }
        return [...DEFAULT_WIDGET_ORDER];
    }

    _saveWidgetOrder(order) {
        this._settings.set_string('widget-order', JSON.stringify(order));
    }

    _getVisibleEntries() {
        const entries = [];
        for (const [id, card] of this._cards.entries()) {
            if (card.visible && !card._destroyed) {
                entries.push({
                    id,
                    x: card.targetX ?? card.x,
                    y: card.targetY ?? card.y,
                    width: card.width,
                    height: card.height,
                });
            }
        }
        return entries;
    }

    _syncArrowStates() {
        if (!this._settings?.get_boolean('adjust-mode'))
            return;
        const entries = this._getVisibleEntries();
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');
        const order = normalizeWidgetOrder(this._loadWidgetOrder(), entries.map(e => e.id));
        for (const e of entries) {
            const card = this._cards.get(e.id);
            if (!card || card._destroyed) continue;
            card.syncArrowAvailability(getAvailableDirections(entries, order, e.id, bounds, gap));
        }
    }

    _handleMoveDirection(widgetId, direction) {
        const entries = this._getVisibleEntries();
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');
        const currentOrder = this._loadWidgetOrder();

        const { order: nextOrder, positions, moved } = moveWidgetByDirection(
            entries,
            currentOrder,
            widgetId,
            direction,
            bounds,
            gap
        );
        if (!moved)
            return;

        // Preserve any currently hidden widgets in order too
        const visibleSet = new Set(nextOrder);
        const fullOrder = [...nextOrder, ...currentOrder.filter(id => !visibleSet.has(id))];
        this._saveWidgetOrder(fullOrder);

        const saved = this._loadSavedPositions();
        for (const [id, pos] of Object.entries(positions)) {
            const card = this._cards.get(id);
            if (!card || card._destroyed) continue;
            saved[id] = { x: pos.x, y: pos.y };
            card.animateTo(pos.x, pos.y, { spring: id === widgetId, duration: 240 });
        }
        this._settings.set_string('widget-positions', JSON.stringify(saved));
        this._syncArrowStates();
    }

    _autoSpaceWidgets(animate = true) {
        const entries = this._getVisibleEntries();
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');
        const order = this._loadWidgetOrder();
        const nextPositions = computeAutoSpacedLayout(entries, bounds, gap, order);
        const saved = this._loadSavedPositions();

        for (const [id, pos] of Object.entries(nextPositions)) {
            const card = this._cards.get(id);
            if (!card || card._destroyed) continue;
            saved[id] = { x: pos.x, y: pos.y };
            if (animate)
                card.animateTo(pos.x, pos.y, { spring: false, duration: 230 });
            else
                card.setCardGeometry(pos.x, pos.y, card.width, card.height);
        }
        this._settings.set_string('widget-positions', JSON.stringify(saved));
        this._snapOverlay?.clearGuides();
        this._syncArrowStates();
    }

    _syncAdjustMode() {
        const active = this._settings.get_boolean('adjust-mode');
        this._snapOverlay?.syncSize(this._layer.width, this._layer.height);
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
                    text: 'Tap arrows to reorder',
                    style_class: 'pane-arrange-title',
                    y_align: Clutter.ActorAlign.CENTER,
                }));

                const autoBtn = new St.Button({
                    label: 'Tidy Up',
                    style_class: 'pane-arrange-btn',
                    can_focus: false,
                });
                autoBtn.connect('clicked', () => this._autoSpaceWidgets(true));
                this._arrangeBar.add_child(autoBtn);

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
            const barW = Math.max(330, this._arrangeBar.width || 380);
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

    _getDefaultLayout() {
        const mon = this._getTargetMonitor();
        const workarea = Main.layoutManager.getWorkAreaForMonitor(mon.index ?? 0) ?? mon;
        const scale = this._settings.get_double('widget-scale');

        const s = v => Math.round(v * scale);
        const topPad = Math.max(MARGIN, (workarea.y - mon.y) + MARGIN);
        const leftPad = Math.max(MARGIN, (workarea.x - mon.x) + MARGIN);

        const u = s(UNIT);
        const w = s(WIDE);
        const g = s(GAP);
        const weatherH = s(170);
        const pillW = s(380);
        const pillH = s(50);

        return {
            calendar: { x: leftPad, y: topPad, width: u, height: u },
            worldClock: { x: leftPad + u + g, y: topPad, width: w, height: u },
            weather: { x: leftPad, y: topPad + u + g, width: w, height: weatherH },
            vitals: { x: leftPad + w + g, y: topPad + u + g, width: u, height: weatherH },
            media: { x: leftPad, y: topPad + u + g + weatherH + g, width: u, height: u },
            notes: { x: leftPad + u + g, y: topPad + u + g + weatherH + g, width: u, height: u },
            spotlight: {
                x: Math.round((mon.width - pillW) / 2),
                y: Math.round(mon.height * 0.36),
                width: pillW,
                height: pillH,
            },
        };
    }

    _loadSavedPositions() {
        try {
            const parsed = JSON.parse(this._settings.get_string('widget-positions'));
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (_e) {
            return {};
        }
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

    _mountSingleWidget(def, geo, x, y, animate = false) {
        const card = new GlassCard({
            widgetId: def.id,
            title: def.title,
            width: geo.width,
            height: geo.height,
            x,
            y,
            settings: this._settings,
            backdropManager: this._backdropManager,
            compactPadding: def.compact,
            onDragSnap: (id, nx, ny, w, h, prev) => this._handleDragSnap(id, nx, ny, w, h, prev),
            onDragDrop: (id, nx, ny, w, h, didSnap) => this._handleDragDrop(id, nx, ny, w, h, didSnap),
            onDragCancel: () => this._snapOverlay?.clearGuides(),
            onMoveDirection: (id, dir) => this._handleMoveDirection(id, dir),
            onAutoSpace: () => this._autoSpaceWidgets(true),
            onToggleAdjust: () => {
                this._settings.set_boolean('adjust-mode', !this._settings.get_boolean('adjust-mode'));
            },
            onRefresh: () => this._widgets.get(def.id)?.refresh?.(),
            onOpenPrefs: () => this.openPreferences(),
            onResetLayout: () => this._resetLayout(),
            onToggleLock: () => {
                const cur = this._settings.get_boolean('positions-locked');
                this._settings.set_boolean('positions-locked', !cur);
            },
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

    /**
     * Incrementally adds or removes a widget when toggled in Settings:
     *   - Added:   smartly picks the cleanest non-overlapping slot & fades/springs in.
     *   - Removed: fades out & smoothly compacts remaining widgets to close the gap!
     */
    _handleWidgetToggle(def) {
        const shouldShow = this._settings.get_boolean(def.settingKey);
        const existingCard = this._cards.get(def.id);
        const defaults = this._getDefaultLayout();
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');

        if (shouldShow && !existingCard) {
            const geo = defaults[def.id];
            const placed = this._getOtherRects(null);
            // Smart placement: pick the cleanest open slot; if scattered widgets leave
            // no room on a compact screen, reflow cleanly into the bento grid so it never overlaps!
            const slot = findBestSlot({ width: geo.width, height: geo.height }, placed, bounds, gap, null);
            const candidate = { x: slot.x, y: slot.y, width: geo.width, height: geo.height };
            const collides = placed.some(p => rectsOverlap(candidate, p, 0));

            const saved = this._loadSavedPositions();
            saved[def.id] = { x: slot.x, y: slot.y };
            this._settings.set_string('widget-positions', JSON.stringify(saved));
            this._mountSingleWidget(def, geo, slot.x, slot.y, true);
            if (collides)
                this._autoSpaceWidgets(true);
            else
                this._syncArrowStates();
        } else if (!shouldShow && existingCard) {
            const widget = this._widgets.get(def.id);
            this._widgets.delete(def.id);
            this._cards.delete(def.id);

            const saved = this._loadSavedPositions();
            delete saved[def.id];
            this._settings.set_string('widget-positions', JSON.stringify(saved));

            existingCard.animateExit(() => {
                try {
                    widget?.destroy();
                } catch (e) {
                    console.warn(`Pane: error destroying widget ${def.id}: ${e}`);
                }
                try {
                    existingCard.cleanup();
                    existingCard.destroy();
                } catch (e) {
                    console.warn(`Pane: error destroying card ${def.id}: ${e}`);
                }
            });

            // Smoothly compact remaining widgets to fill the freed space!
            this._autoSpaceWidgets(true);
        }
    }

    _buildAllWidgets() {
        this._destroyAllWidgets();

        const defaults = this._getDefaultLayout();
        const saved = this._loadSavedPositions();
        const bounds = this._getWorkareaBounds();
        const gap = this._settings.get_int('grid-gap');

        const activeDefs = WIDGET_DEFS.filter(d => this._settings.get_boolean(d.settingKey));
        const desired = activeDefs.map(def => {
            const geo = defaults[def.id];
            const ov = saved[def.id];
            return {
                id: def.id,
                x: (ov && typeof ov.x === 'number') ? ov.x : geo.x,
                y: (ov && typeof ov.y === 'number') ? ov.y : geo.y,
                width: geo.width,
                height: geo.height,
            };
        });

        // Guarantee ZERO overlaps on startup/reload/scale change
        const resolved = resolveAllOverlaps(desired, bounds, gap);
        let changed = false;
        const nextSaved = { ...saved };

        for (const def of activeDefs) {
            const geo = defaults[def.id];
            const pos = resolved[def.id] ?? { x: geo.x, y: geo.y };
            if (!nextSaved[def.id] || nextSaved[def.id].x !== pos.x || nextSaved[def.id].y !== pos.y) {
                nextSaved[def.id] = { x: pos.x, y: pos.y };
                changed = true;
            }
            this._mountSingleWidget(def, geo, pos.x, pos.y, false);
        }

        if (changed)
            this._settings.set_string('widget-positions', JSON.stringify(nextSaved));

        this._ensureLayerOrder();
    }

    _destroyAllWidgets() {
        for (const widget of this._widgets.values()) {
            try {
                widget.destroy();
            } catch (e) {
                console.warn(`Pane: error destroying widget: ${e}`);
            }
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
    }

    _resetLayout() {
        this._saveWidgetOrder([...DEFAULT_WIDGET_ORDER]);
        this._settings.set_string('widget-positions', '{}');
        this._autoSpaceWidgets(true);
    }

    _syncGlassAll(repaintContents = false) {
        const prefersDark = readSystemPrefersDark(this._interfaceSettings);
        setSystemPrefersDarkOverride(prefersDark);

        for (const card of this._cards.values()) {
            try {
                card.syncGlassAppearance(prefersDark);
            } catch (e) {
                console.warn(`Pane: syncGlassAppearance error: ${e}`);
            }
        }

        if (repaintContents) {
            for (const [id, widget] of this._widgets.entries()) {
                try {
                    if (typeof widget.onThemeChanged === 'function')
                        widget.onThemeChanged(prefersDark);
                    else if (id === 'worldClock' || id === 'notes' || id === 'vitals' || id === 'calendar' || id === 'spotlight')
                        widget.refresh?.();
                } catch (e) {
                    console.warn(`Pane: widget theme refresh error (${id}): ${e}`);
                }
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
            // Slight delay so the fade-in is actually visible as Overview pulls back!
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
        // Soft, unmistakable fade-in as the new workspace settles (zero abrupt blink!)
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
        // Immediate 0ms synchronous flip — zero debounce!
        this._syncGlassAll(true);
        // Quick wallpaper backdrop follow-up in case GNOME swaps picture-uri-dark right after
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
            'corner-radius', 'enable-shadow', 'positions-locked',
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
        bind('layout-reset-nonce', () => this._resetLayout());
        bind('auto-space-nonce', () => this._autoSpaceWidgets(true));
        bind('adjust-mode', () => this._syncAdjustMode());
        bind('grid-gap', () => {
            if (this._settings.get_boolean('adjust-mode'))
                this._snapOverlay?.setAdjustMode(true);
        });

        // Smart incremental add/remove (zero overlap, animated compaction!)
        for (const def of WIDGET_DEFS) {
            bind(def.settingKey, () => this._handleWidgetToggle(def));
        }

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

        // Instant system Dark/Light switch
        this._shellSignals.push([
            this._interfaceSettings,
            this._interfaceSettings.connect('changed::color-scheme', () => this._onSystemThemeChanged()),
        ]);
        // Only listen to gtk-theme if color-scheme key doesn't exist
        if (!this._interfaceSettings.settings_schema?.has_key?.('color-scheme')) {
            this._shellSignals.push([
                this._interfaceSettings,
                this._interfaceSettings.connect('changed::gtk-theme', () => this._onSystemThemeChanged()),
            ]);
        }

        // Rock-solid stacking enforcement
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
                // Smoothly continue/ensure fade-in instead of snapping opacity to 255!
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
            try {
                this._settings?.disconnect(id);
            } catch (_e) {
                // Ignore
            }
        }
        this._settingsSignals = [];

        for (const [obj, id] of this._shellSignals) {
            try {
                obj.disconnect(id);
            } catch (_e) {
                // Ignore
            }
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
