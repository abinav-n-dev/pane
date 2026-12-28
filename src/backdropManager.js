import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Manages real-time GPU-blurred wallpaper slices per widget card.
 * Watches both Meta.BackgroundGroup changes AND gsettings wallpaper URIs so
 * switching system Light/Dark theme or wallpaper refreshes glass instantly.
 */
export class BackdropManager {
    constructor(parentLayer, monitorIndex, blurRadius) {
        this._parentLayer = parentLayer;
        this._monitorIndex = monitorIndex;
        this._blurRadius = Math.max(0, Math.min(60, Math.round(blurRadius)));
        this._bgSignals = [];
        this._bgSettingsSignals = [];
        this._bgSettings = null;
        this._refreshTimeoutId = 0;
        this._slices = new Set();
        this._destroyed = false;

        try {
            this._bgSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
        } catch (_e) {
            this._bgSettings = null;
        }

        this._connectBgGroupSignals();
        this._connectWallpaperSignals();
    }

    get monitor() {
        const monitors = Main.layoutManager.monitors;
        if (!monitors || monitors.length === 0)
            return { x: 0, y: 0, width: 1920, height: 1080, index: 0 };
        const idx = Math.max(0, Math.min(this._monitorIndex, monitors.length - 1));
        return monitors[idx];
    }

    _getBackgroundActor() {
        const bgGroup = Main.layoutManager._backgroundGroup;
        if (!bgGroup)
            return null;

        const children = bgGroup.get_children().filter(child =>
            child !== this._parentLayer &&
            !(child.name && (child.name.startsWith('Pane') || child.name.startsWith('TahoeGlass'))) &&
            child.visible
        );
        if (children.length === 0)
            return null;

        const mon = this.monitor;
        for (const child of children) {
            if (child.x === mon.x && child.y === mon.y &&
                child.width === mon.width && child.height === mon.height) {
                return child;
            }
        }
        return children[Math.min(this._monitorIndex, children.length - 1)] ?? children[0];
    }

    _connectBgGroupSignals() {
        this._disconnectBgGroupSignals();
        const bgGroup = Main.layoutManager._backgroundGroup;
        if (!bgGroup)
            return;

        const rebuild = (_group, actor) => {
            if (this._destroyed || actor === this._parentLayer)
                return;
            if (actor?.name && (actor.name.startsWith('Pane') || actor.name.startsWith('TahoeGlass')))
                return;
            this._refreshSource();
            this.scheduleRefresh(120);
        };

        this._bgSignals.push([bgGroup, bgGroup.connect('child-added', rebuild)]);
        this._bgSignals.push([bgGroup, bgGroup.connect('child-removed', rebuild)]);
    }

    _connectWallpaperSignals() {
        if (!this._bgSettings)
            return;
        for (const key of ['picture-uri', 'picture-uri-dark', 'primary-color', 'secondary-color', 'picture-options']) {
            try {
                const id = this._bgSettings.connect(`changed::${key}`, () => {
                    this.scheduleRefresh(80);
                    this.scheduleRefresh(350);
                });
                this._bgSettingsSignals.push(id);
            } catch (_e) {
                // Key absent on some systems
            }
        }
    }

    _disconnectBgGroupSignals() {
        for (const [obj, id] of this._bgSignals) {
            try {
                obj.disconnect(id);
            } catch (_e) {
                // Already destroyed
            }
        }
        this._bgSignals = [];
    }

    _refreshSource() {
        if (this._destroyed)
            return;
        const mon = this.monitor;
        const bgActor = this._getBackgroundActor();
        for (const slice of this._slices) {
            if (slice.clone) {
                slice.clone.set_source(bgActor);
                slice.clone.set_size(mon.width, mon.height);
            }
            if (slice.actor)
                slice.actor.queue_redraw();
        }
    }

    scheduleRefresh(delayMs = 150) {
        if (this._destroyed)
            return;
        if (this._refreshTimeoutId) {
            GLib.source_remove(this._refreshTimeoutId);
            this._refreshTimeoutId = 0;
        }
        this._refreshTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._refreshTimeoutId = 0;
            this._refreshSource();
            return GLib.SOURCE_REMOVE;
        });
    }

    setMonitor(monitorIndex) {
        this._monitorIndex = monitorIndex;
        this._refreshSource();
    }

    setBlurRadius(radius) {
        this._blurRadius = Math.max(0, Math.min(60, Math.round(radius)));
        for (const slice of this._slices) {
            this._applyBlurToSlice(slice, slice.overrideBlur ?? null);
        }
    }

    setSliceBlurOverride(slice, radiusOrNull) {
        if (!slice)
            return;
        slice.overrideBlur = (typeof radiusOrNull === 'number')
            ? Math.max(0, Math.min(60, Math.round(radiusOrNull)))
            : null;
        this._applyBlurToSlice(slice, slice.overrideBlur);
    }

    _applyBlurToSlice(slice, overrideRadius = null) {
        if (!slice.actor)
            return;

        const targetRadius = (overrideRadius !== null) ? overrideRadius : this._blurRadius;

        if (targetRadius <= 0) {
            if (slice.blurEffect) {
                try {
                    slice.actor.remove_effect(slice.blurEffect);
                } catch (_e) {
                    // Ignore
                }
                slice.blurEffect = null;
            }
            slice.actor.queue_redraw();
            return;
        }

        if (!slice.blurEffect) {
            slice.blurEffect = new Shell.BlurEffect({
                name: 'pane-glass-blur',
                mode: Shell.BlurMode.ACTOR,
                radius: targetRadius,
                brightness: 1.0,
            });
            slice.actor.add_effect(slice.blurEffect);
        } else if (slice.blurEffect.radius !== targetRadius) {
            slice.blurEffect.radius = targetRadius;
        }
        slice.actor.queue_redraw();
    }

    createSlice(cardX, cardY, width, height) {
        const mon = this.monitor;
        const bgActor = this._getBackgroundActor();

        const actor = new Clutter.Actor({
            name: 'PaneGlassSlice',
            x: 0,
            y: 0,
            width,
            height,
            reactive: false,
            clip_to_allocation: true,
        });

        const clone = new Clutter.Clone({
            source: bgActor,
            x: -cardX,
            y: -cardY,
            width: mon.width,
            height: mon.height,
            reactive: false,
        });

        actor.add_child(clone);

        const slice = {
            actor,
            clone,
            blurEffect: null,
            overrideBlur: null,
            lastX: Math.round(cardX),
            lastY: Math.round(cardY),
            lastW: Math.round(width),
            lastH: Math.round(height),
            lastMonW: mon.width,
            lastMonH: mon.height,
        };
        this._applyBlurToSlice(slice);
        this._slices.add(slice);
        return slice;
    }

    updateSlice(slice, cardX, cardY, width, height) {
        if (!slice || !slice.actor || !slice.clone)
            return;
        const rx = Math.round(cardX);
        const ry = Math.round(cardY);
        const rw = Math.round(width);
        const rh = Math.round(height);
        const mon = this.monitor;

        if (slice.lastW !== rw || slice.lastH !== rh) {
            slice.actor.set_size(rw, rh);
            slice.lastW = rw;
            slice.lastH = rh;
        }
        if (slice.lastMonW !== mon.width || slice.lastMonH !== mon.height) {
            slice.clone.set_size(mon.width, mon.height);
            slice.lastMonW = mon.width;
            slice.lastMonH = mon.height;
        }
        if (slice.lastX !== rx || slice.lastY !== ry) {
            slice.clone.set_position(-rx, -ry);
            slice.lastX = rx;
            slice.lastY = ry;
            slice.actor.queue_redraw();
        }
    }

    removeSlice(slice) {
        if (!slice)
            return;
        this._slices.delete(slice);
        if (slice.blurEffect && slice.actor) {
            try {
                slice.actor.remove_effect(slice.blurEffect);
            } catch (_e) {
                // Ignore
            }
        }
        slice.blurEffect = null;
        if (slice.clone) {
            slice.clone.set_source(null);
            slice.clone = null;
        }
        slice.actor = null;
    }

    refreshAll() {
        this._refreshSource();
    }

    destroy() {
        this._destroyed = true;
        if (this._refreshTimeoutId) {
            GLib.source_remove(this._refreshTimeoutId);
            this._refreshTimeoutId = 0;
        }
        this._disconnectBgGroupSignals();
        if (this._bgSettings) {
            for (const id of this._bgSettingsSignals) {
                try {
                    this._bgSettings.disconnect(id);
                } catch (_e) {
                    // Ignore
                }
            }
            this._bgSettingsSignals = [];
            this._bgSettings = null;
        }
        for (const slice of [...this._slices]) {
            this.removeSlice(slice);
        }
        this._slices.clear();
    }
}
