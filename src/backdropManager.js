import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Provides a rock-solid wallpaper backdrop for every widget card using the same
 * dedicated Background.BackgroundManager pattern used by blur-my-shell:
 *   - Mounted inside Main.uiGroup BELOW global.window_group so it stays mapped
 *     and painted even when windows cover the desktop or overview transitions run.
 *   - Never fights with Main.layoutManager._backgroundGroup or blur-my-shell!
 *   - Eliminates random solid-black cards caused by culled/stale Meta.BackgroundActors.
 */
export class BackdropManager {
    constructor(parentLayer, monitorIndex, blurRadius) {
        this._parentLayer = parentLayer;
        this._monitorIndex = monitorIndex;
        this._blurRadius = Math.max(0, Math.min(60, Math.round(blurRadius)));
        this._bgSourceGroup = null;
        this._bgSourceActor = null;
        this._bgManager = null;
        this._bgSourceChildId = 0;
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

        this._buildDedicatedBackground();
        this._connectWallpaperSignals();
    }

    get monitor() {
        const monitors = Main.layoutManager.monitors;
        if (!monitors || monitors.length === 0)
            return { x: 0, y: 0, width: 1920, height: 1080, index: 0 };
        const idx = Math.max(0, Math.min(this._monitorIndex, monitors.length - 1));
        return monitors[idx];
    }

    _destroyDedicatedBackground() {
        if (this._bgSourceChildId && this._bgSourceActor) {
            try {
                this._bgSourceActor.disconnect(this._bgSourceChildId);
            } catch (_e) {
                // Ignore
            }
            this._bgSourceChildId = 0;
        }
        if (this._bgManager) {
            try {
                this._bgManager.destroy();
            } catch (_e) {
                // Ignore
            }
            this._bgManager = null;
        }
        if (this._bgSourceGroup) {
            try {
                this._bgSourceGroup.destroy();
            } catch (_e) {
                // Ignore
            }
            this._bgSourceGroup = null;
        }
        this._bgSourceActor = null;
    }

    _buildDedicatedBackground() {
        this._destroyDedicatedBackground();
        if (this._destroyed)
            return;

        const mon = this.monitor;
        const monIdx = mon.index ?? this._monitorIndex;

        try {
            // Mirror blur-my-shell's SharedBackgrounds: a dedicated holder right below
            // global.window_group so our wallpaper source stays allocated & painted cleanly
            // without colliding with blur-my-shell or Main.layoutManager._backgroundGroup!
            this._bgSourceGroup = new Clutter.Actor({
                name: 'pane-internal-wallpaper-holder',
                reactive: false,
                clip_to_allocation: true,
                x: mon.x,
                y: mon.y,
                width: mon.width,
                height: mon.height,
            });
            Main.uiGroup.insert_child_below(this._bgSourceGroup, global.window_group);

            this._bgSourceActor = new Clutter.Actor({
                name: 'pane-internal-wallpaper-source',
                reactive: false,
                x: 0,
                y: 0,
                width: mon.width,
                height: mon.height,
            });
            this._bgSourceGroup.add_child(this._bgSourceActor);

            // Same safeguard as blur-my-shell: keep newly added Meta.BackgroundActor
            // below so transient loads never flash solid colors on top.
            this._bgSourceChildId = this._bgSourceActor.connect('child-added', (container, child) => {
                if (child instanceof Meta.BackgroundActor) {
                    container.set_child_below_sibling(child, null);
                    child.set_position(0, 0);
                }
                this._refreshSlices();
                this.scheduleRefresh(140);
            });

            this._bgManager = new Background.BackgroundManager({
                container: this._bgSourceActor,
                monitorIndex: monIdx,
                controlPosition: false,
            });
        } catch (e) {
            console.warn(`Pane: falling back to system background group: ${e}`);
            this._destroyDedicatedBackground();
        }
    }

    _getFallbackBackgroundActor() {
        const bgGroup = Main.layoutManager._backgroundGroup;
        if (!bgGroup)
            return null;

        const children = bgGroup.get_children().filter(child =>
            child !== this._parentLayer &&
            !(child.name && (
                child.name.startsWith('Pane') ||
                child.name.startsWith('pane-') ||
                child.name.startsWith('bms-') ||
                child.name.startsWith('TahoeGlass')
            )) &&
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

    _getSourceActor() {
        if (this._bgSourceActor && this._bgSourceActor.get_n_children() > 0)
            return this._bgSourceActor;
        return this._getFallbackBackgroundActor();
    }

    _connectWallpaperSignals() {
        if (!this._bgSettings)
            return;
        for (const key of ['picture-uri', 'picture-uri-dark', 'primary-color', 'secondary-color', 'picture-options']) {
            try {
                const id = this._bgSettings.connect(`changed::${key}`, () => {
                    this.scheduleRefresh(60);
                    this.scheduleRefresh(260);
                    this.scheduleRefresh(600);
                });
                this._bgSettingsSignals.push(id);
            } catch (_e) {
                // Key absent on some systems
            }
        }
    }

    _refreshSlices() {
        if (this._destroyed)
            return;
        const mon = this.monitor;
        const src = this._getSourceActor();
        for (const slice of this._slices) {
            if (slice.clone) {
                if (slice.clone.source !== src)
                    slice.clone.set_source(src);
                if (slice.lastMonW !== mon.width || slice.lastMonH !== mon.height) {
                    slice.clone.set_size(mon.width, mon.height);
                    slice.lastMonW = mon.width;
                    slice.lastMonH = mon.height;
                }
            }
            slice.actor?.queue_redraw();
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
            this._refreshSlices();
            return GLib.SOURCE_REMOVE;
        });
    }

    setMonitor(monitorIndex) {
        this._monitorIndex = monitorIndex;
        this._buildDedicatedBackground();
        this._refreshSlices();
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
        const src = this._getSourceActor();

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
            source: src,
            x: -Math.round(cardX),
            y: -Math.round(cardY),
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

        // Re-bind source if dedicated background finished loading after slice creation
        const src = this._getSourceActor();
        if (src && slice.clone.source !== src)
            slice.clone.set_source(src);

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
        this._refreshSlices();
    }

    destroy() {
        this._destroyed = true;
        if (this._refreshTimeoutId) {
            GLib.source_remove(this._refreshTimeoutId);
            this._refreshTimeoutId = 0;
        }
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
        this._destroyDedicatedBackground();
    }
}
