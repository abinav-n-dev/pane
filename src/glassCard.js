import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Cairo from 'gi://cairo';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { LiquidGlassEffect } from './glassEffect.js';
import {
    getSystemPrefersDark,
    isLightThemeActive,
    resolveTheme,
} from './theme.js';

export { getSystemPrefersDark };
export { isLightThemeActive as isLightGlassActive };
export { resolveTheme as resolveGlassParams };

const SHADOW_PAD = 36;

const STYLE_MENU_ITEMS = [
    { id: 'liquid', label: 'Liquid Glass (Auto)' },
    { id: 'auto-paper', label: 'Paper (Auto)' },
    { id: 'white-paper', label: 'White Paper' },
    { id: 'dark-paper', label: 'Dark Paper' },
    { id: 'transparent', label: 'Transparent (Auto)' },
    { id: 'frosted', label: 'Frosted (Auto)' },
    { id: 'tint', label: 'Custom Tint' },
];

const THEME_CLASSES = [
    'pane-light-mode',
    'pane-dark-mode',
    'pane-theme-paper',
    'pane-theme-liquid',
    'pane-theme-transparent',
    'pane-theme-frosted',
    'pane-theme-smoked',
    'pane-theme-tint',
];

function drawRoundedRectPath(cr, x, y, w, h, r) {
    const crR = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - crR, y + crR, crR, -Math.PI / 2, 0);
    cr.arc(x + w - crR, y + h - crR, crR, 0, Math.PI / 2);
    cr.arc(x + crR, y + h - crR, crR, Math.PI / 2, Math.PI);
    cr.arc(x + crR, y + crR, crR, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

function isEditableTextActor(actor) {
    let cur = actor;
    while (cur) {
        if (cur instanceof Clutter.Text && cur.editable)
            return true;
        if (cur instanceof St.Entry)
            return true;
        cur = cur.get_parent?.() ?? null;
    }
    return false;
}

export const GlassCard = GObject.registerClass({
    GTypeName: 'PaneGlassCard',
}, class GlassCard extends St.Widget {
    _init({
        widgetId,
        title,
        width,
        height,
        x,
        y,
        settings,
        backdropManager,
        onDragSnap,
        onDragDrop,
        onDragCancel,
        onMoveDirection,
        onAutoSpace,
        onToggleAdjust,
        onRefresh,
        onOpenPrefs,
        onResetLayout,
        onToggleLock,
        compactPadding = false,
    }) {
        super._init({
            name: `PaneGlassCard-${widgetId}`,
            style_class: 'pane-card',
            reactive: true,
            can_focus: false,
            track_hover: true,
            width,
            height,
            x,
            y,
        });

        this.set_pivot_point(0.5, 0.5);

        this._widgetId = widgetId;
        this._title = title;
        this._baseWidth = width;
        this._baseHeight = height;
        this._targetX = Math.round(x);
        this._targetY = Math.round(y);
        this._settings = settings;
        this._backdropManager = backdropManager;
        this._onDragSnap = onDragSnap;
        this._onDragDrop = onDragDrop;
        this._onDragCancel = onDragCancel;
        this._onMoveDirection = onMoveDirection;
        this._onAutoSpace = onAutoSpace;
        this._onToggleAdjust = onToggleAdjust;
        this._onRefresh = onRefresh;
        this._onOpenPrefs = onOpenPrefs;
        this._onResetLayout = onResetLayout;
        this._onToggleLock = onToggleLock;
        this._destroyed = false;

        this._customSurfacePainter = null;
        this._grab = null;
        this._dragging = false;
        this._dragMoved = false;
        this._dragStartX = 0;
        this._dragStartY = 0;
        this._dragOriginX = 0;
        this._dragOriginY = 0;
        this._lastSnapState = null;
        this._capturedSignalId = 0;
        this._cardCaptureId = 0;
        this._menu = null;
        this._menuManager = null;
        this._styleItems = new Map();
        this._lastBackdropX = Math.round(x);
        this._lastBackdropY = Math.round(y);
        this._pendingDragPos = null;
        this._dragTickId = 0;
        this._entranceIdleId = 0;
        this._arrowButtons = {};

        // 1. Soft Gaussian-feathered drop shadow with interior cutout (never darkens glass!)
        this._shadowArea = new St.DrawingArea({
            x: -SHADOW_PAD,
            y: -SHADOW_PAD,
            width: width + SHADOW_PAD * 2,
            height: height + SHADOW_PAD * 2,
            reactive: false,
        });
        this._shadowArea.connect('repaint', area => this._paintShadow(area));
        this.add_child(this._shadowArea);

        // 2. Real-time blurred wallpaper slice + Liquid Glass GLSL shader
        const initialTheme = resolveTheme(settings);
        this._theme = initialTheme;
        this._glassEffect = new LiquidGlassEffect(initialTheme);
        this._slice = backdropManager.createSlice(x, y, width, height);
        this._glassContainer = new Clutter.Actor({
            x: 0,
            y: 0,
            width,
            height,
            reactive: false,
            clip_to_allocation: true,
        });
        this._glassContainer.add_child(this._slice.actor);
        this._glassContainer.add_effect(this._glassEffect);
        this.add_child(this._glassContainer);

        // 3. Vector surface & specular rim overlay
        this._rimArea = new St.DrawingArea({
            x: 0,
            y: 0,
            width,
            height,
            reactive: false,
        });
        this._rimArea.connect('repaint', area => this._paintRim(area));
        this.add_child(this._rimArea);

        // 4. Content container
        this.bodyBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: compactPadding ? 'pane-card-content-compact' : 'pane-card-content',
            x: 0,
            y: 0,
            width,
            height,
            x_expand: true,
            y_expand: true,
        });
        this.add_child(this.bodyBox);

        // 4b. Mobile-style directional arrow controls (shown cleanly in Arrange Mode)
        this._buildArrowOverlay(width, height);

        // Sync blurred backdrop ONCE per integer coordinate change during animations
        this._posXId = this.connect('notify::x', () => this.updateBackdropOffset());
        this._posYId = this.connect('notify::y', () => this.updateBackdropOffset());

        // 5. Right-click menu
        this._setupMenu();

        // 6. Capture-phase drag & right-click
        this._cardCaptureId = this.connect('captured-event', (_actor, event) => this._onCardCapturedEvent(event));
        this._unmapId = this.connect('notify::mapped', () => {
            if (!this.mapped)
                this._endDragCapture();
        });

        this.syncGlassAppearance();
    }

    get widgetId() {
        return this._widgetId;
    }

    get baseWidth() {
        return this._baseWidth;
    }

    get baseHeight() {
        return this._baseHeight;
    }

    get targetX() {
        return this._targetX;
    }

    get targetY() {
        return this._targetY;
    }

    get theme() {
        return this._theme;
    }

    setCustomSurfacePainter(painterFn) {
        this._customSurfacePainter = painterFn;
        this._rimArea?.queue_repaint();
    }

    repaintSurface() {
        this._rimArea?.queue_repaint();
        this._shadowArea?.queue_repaint();
    }

    _buildArrowOverlay(width, height) {
        this._arrowOverlay = new St.Widget({
            x: 0,
            y: 0,
            width,
            height,
            reactive: false,
            visible: false,
        });

        const defs = [
            { dir: 'up', icon: 'go-up-symbolic' },
            { dir: 'down', icon: 'go-down-symbolic' },
            { dir: 'left', icon: 'go-previous-symbolic' },
            { dir: 'right', icon: 'go-next-symbolic' },
        ];

        for (const { dir, icon } of defs) {
            const btn = new St.Button({
                style_class: 'pane-arrow-btn',
                reactive: true,
                can_focus: false,
                width: 24,
                height: 24,
                child: new St.Icon({
                    icon_name: icon,
                    icon_size: 13,
                }),
            });
            btn.connect('clicked', () => {
                if (!this._destroyed && btn.reactive)
                    this._onMoveDirection?.(this._widgetId, dir);
            });
            this._arrowButtons[dir] = btn;
            this._arrowOverlay.add_child(btn);
        }

        this._layoutArrowButtons(width, height);
        this.add_child(this._arrowOverlay);
    }

    _layoutArrowButtons(width, height) {
        const size = 24;
        const pad = 6;
        const cx = Math.round((width - size) / 2);
        const cy = Math.round((height - size) / 2);
        this._arrowButtons.up?.set_position(cx, pad);
        this._arrowButtons.down?.set_position(cx, Math.max(pad, height - size - pad));
        this._arrowButtons.left?.set_position(pad, cy);
        this._arrowButtons.right?.set_position(Math.max(pad, width - size - pad), cy);
    }

    syncArrowAvailability(dirs) {
        for (const dir of ['up', 'down', 'left', 'right']) {
            const btn = this._arrowButtons[dir];
            if (!btn) continue;
            const enabled = Boolean(dirs?.[dir]);
            btn.reactive = enabled;
            btn.opacity = enabled ? 255 : 64;
        }
    }

    animateEntrance() {
        if (this._destroyed)
            return;
        this.opacity = 0;
        if (this._entranceIdleId) {
            GLib.source_remove(this._entranceIdleId);
            this._entranceIdleId = 0;
        }
        // Defer one idle tick so stage allocation completes before easing (no stage-view warnings)
        this._entranceIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._entranceIdleId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this.remove_all_transitions();
            this.ease({
                opacity: 255,
                duration: 260,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    animateExit(onComplete) {
        if (this._destroyed) {
            onComplete?.();
            return;
        }
        this._endDragCapture();
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            scale_x: 0.92,
            scale_y: 0.92,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => onComplete?.(),
        });
    }

    animateTo(x, y, { spring = false, duration = 200 } = {}) {
        if (this._destroyed)
            return;
        const rx = Math.round(x);
        const ry = Math.round(y);
        this._targetX = rx;
        this._targetY = ry;

        if (Math.round(this.x) === rx && Math.round(this.y) === ry) {
            this.remove_all_transitions();
            this.set_position(rx, ry);
            this.updateBackdropOffset(true);
            return;
        }

        this.remove_all_transitions();
        this.ease({
            x: rx,
            y: ry,
            duration,
            mode: spring ? Clutter.AnimationMode.EASE_OUT_BACK : Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!this._destroyed) {
                    this.set_position(rx, ry);
                    this.updateBackdropOffset(true);
                }
            },
        });
    }

    _setupMenu() {
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.BOTTOM);
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        this._menuManager.addMenu(this._menu);

        const header = new PopupMenu.PopupMenuItem(this._title, { reactive: false });
        header.label.add_style_class_name('pane-menu-label-dim');
        this._menu.addMenuItem(header);
        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const styleSub = new PopupMenu.PopupSubMenuMenuItem('Style');
        this._styleItems.clear();
        for (const st of STYLE_MENU_ITEMS) {
            const item = new PopupMenu.PopupMenuItem(st.label);
            item.connect('activate', () => {
                this._settings.set_string('glass-preset', st.id);
            });
            styleSub.menu.addMenuItem(item);
            this._styleItems.set(st.id, item);
        }
        this._menu.addMenuItem(styleSub);
        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const tidyItem = new PopupMenu.PopupMenuItem('Tidy Up Widgets');
        tidyItem.connect('activate', () => this._onAutoSpace?.());
        this._menu.addMenuItem(tidyItem);

        this._adjustItem = new PopupMenu.PopupMenuItem(
            this._settings.get_boolean('adjust-mode') ? 'Done Arranging' : 'Arrange Mode'
        );
        this._adjustItem.connect('activate', () => this._onToggleAdjust?.());
        this._menu.addMenuItem(this._adjustItem);

        this._lockItem = new PopupMenu.PopupMenuItem(
            this._settings.get_boolean('positions-locked') ? 'Unlock Positions' : 'Lock Positions'
        );
        this._lockItem.connect('activate', () => this._onToggleLock?.());
        this._menu.addMenuItem(this._lockItem);

        if (this._onRefresh) {
            const refreshItem = new PopupMenu.PopupMenuItem('Refresh');
            refreshItem.connect('activate', () => this._onRefresh());
            this._menu.addMenuItem(refreshItem);
        }

        const resetItem = new PopupMenu.PopupMenuItem('Reset Layout');
        resetItem.connect('activate', () => this._onResetLayout?.());
        this._menu.addMenuItem(resetItem);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const prefsItem = new PopupMenu.PopupMenuItem('Settings…');
        prefsItem.connect('activate', () => this._onOpenPrefs?.());
        this._menu.addMenuItem(prefsItem);
    }

    _syncMenuState() {
        const rawPreset = this._settings.get_string('glass-preset');
        const activePreset = rawPreset === 'auto' ? 'liquid' : rawPreset;
        for (const [id, item] of this._styleItems.entries()) {
            item.setOrnament(id === activePreset ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
        }
        this._lockItem?.label.set_text(
            this._settings.get_boolean('positions-locked') ? 'Unlock Positions' : 'Lock Positions'
        );
        this._adjustItem?.label.set_text(
            this._settings.get_boolean('adjust-mode') ? 'Done Arranging' : 'Arrange Mode'
        );
    }

    /**
     * Smooth 22-pass Gaussian-falloff elevation shadow painted strictly OUTSIDE
     * the card silhouette (DEST_OUT interior cutout) so translucent Liquid Glass
     * and Transparent cards never look muddy or banded!
     */
    _paintShadow(area) {
        const cr = area.get_context();
        try {
            const [aw, ah] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();

            if (!this._settings.get_boolean('enable-shadow'))
                return;

            cr.setOperator(Cairo.Operator.OVER);
            const w = Math.max(1, aw - SHADOW_PAD * 2);
            const h = Math.max(1, ah - SHADOW_PAD * 2);
            const ox = SHADOW_PAD;
            const oy = SHADOW_PAD;
            const r = Math.min(this._settings.get_int('corner-radius'), w / 2, h / 2);
            const isLight = this._theme?.isLight ?? false;
            const isPaper = this._theme?.isPaper ?? false;
            const isTrans = this._theme?.isTransparent ?? false;

            // Total ambient strength (kept airy & refined like macOS)
            let peakAlpha = 0.011;
            let blurRadius = 24;
            let dy = 8;
            if (isTrans) {
                peakAlpha = 0.0055;
                blurRadius = 18;
                dy = 5;
            } else if (isPaper && isLight) {
                peakAlpha = 0.010;
                blurRadius = 24;
                dy = 8;
            } else if (isLight) {
                peakAlpha = 0.0095;
                blurRadius = 22;
                dy = 7;
            } else if (isPaper) {
                peakAlpha = 0.016;
                blurRadius = 26;
                dy = 9;
            }

            // Smooth Gaussian-feathered ambient halo (zero visible onion rings!)
            const steps = 22;
            for (let i = steps; i >= 1; i--) {
                const t = i / steps; // 1.0 outer -> 0.0 inner
                const expand = t * blurRadius;
                const falloff = Math.exp(-t * t * 3.1);
                const alpha = peakAlpha * (0.35 + 1.65 * falloff);
                drawRoundedRectPath(
                    cr,
                    ox - expand,
                    oy - expand + dy * (0.45 + 0.55 * t),
                    w + expand * 2,
                    h + expand * 2,
                    r + expand * 0.92
                );
                cr.setSourceRGBA(0.01, 0.02, 0.06, alpha);
                cr.fill();
            }

            // Tight soft contact shadow right under bottom edge
            for (let i = 6; i >= 1; i--) {
                const t = i / 6;
                const expand = t * 5;
                const alpha = (isTrans ? 0.008 : (isLight ? 0.014 : 0.020)) * (1 - t * 0.55);
                drawRoundedRectPath(
                    cr,
                    ox - expand * 0.5,
                    oy + 1.5 + t * 2.0,
                    w + expand,
                    h + expand * 0.6,
                    r + expand * 0.5
                );
                cr.setSourceRGBA(0.0, 0.01, 0.04, alpha);
                cr.fill();
            }

            // Cleanly cut out card interior so translucent glass stays bright & pure!
            cr.setOperator(Cairo.Operator.DEST_OUT);
            drawRoundedRectPath(cr, ox + 0.5, oy + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
            cr.setSourceRGBA(0, 0, 0, 1);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }

    _paintRim(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            if (w <= 2 || h <= 2)
                return;

            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);

            const t = this._theme ?? resolveTheme(this._settings);
            const r = Math.min(t.radius, w / 2, h / 2);
            const spec = this._settings.get_double('specular-intensity');
            const isLight = t.isLight;
            const isPaper = t.isPaper;

            const paintedCustom = this._customSurfacePainter
                ? Boolean(this._customSurfacePainter(cr, w, h, r, t))
                : false;

            if (!paintedCustom && isPaper) {
                drawRoundedRectPath(cr, 0.5, 0.5, w - 1, h - 1, r);
                const grad = new Cairo.LinearGradient(0, 0, 0, h);
                grad.addColorStopRGBA(0, ...t.paperFillTop);
                grad.addColorStopRGBA(1, ...t.paperFillBot);
                cr.setSource(grad);
                cr.fill();

                drawRoundedRectPath(cr, 0.5, 0.5, w - 1, h - 1, r);
                cr.setSourceRGBA(...t.paperBorder);
                cr.setLineWidth(1.0);
                cr.stroke();

                if (!isLight) {
                    drawRoundedRectPath(cr, 1.5, 1.5, w - 3, h - 3, Math.max(2, r - 1));
                    const topHl = new Cairo.LinearGradient(0, 0, 0, h * 0.45);
                    topHl.addColorStopRGBA(0, 1, 1, 1, 0.14);
                    topHl.addColorStopRGBA(1, 1, 1, 1, 0.0);
                    cr.setSource(topHl);
                    cr.setLineWidth(0.8);
                    cr.stroke();
                }
            } else if (!paintedCustom && this._glassEffect?.failed) {
                drawRoundedRectPath(cr, 0.5, 0.5, w - 1, h - 1, r);
                const fillGrad = new Cairo.LinearGradient(0, 0, 0, h);
                if (isLight) {
                    fillGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, 0.72);
                    fillGrad.addColorStopRGBA(1, 0.92, 0.95, 1.0, 0.58);
                } else {
                    fillGrad.addColorStopRGBA(0, 0.14, 0.17, 0.25, 0.55);
                    fillGrad.addColorStopRGBA(1, 0.08, 0.10, 0.16, 0.62);
                }
                cr.setSource(fillGrad);
                cr.fill();
            }

            if (!isPaper && !paintedCustom && spec > 0.01) {
                const s = t.isTransparent ? spec * 0.72 : spec;
                drawRoundedRectPath(cr, 0.75, 0.75, w - 1.5, h - 1.5, Math.max(2, r - 0.5));
                const grad = new Cairo.LinearGradient(0, 0, w, h);
                if (isLight) {
                    grad.addColorStopRGBA(0.0, 1.0, 1.0, 1.0, 0.95 * s);
                    grad.addColorStopRGBA(0.38, 1.0, 1.0, 1.0, 0.36 * s);
                    grad.addColorStopRGBA(0.58, 0.10, 0.14, 0.24, 0.12 * s);
                    grad.addColorStopRGBA(0.84, 1.0, 1.0, 1.0, 0.40 * s);
                    grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.78 * s);
                } else {
                    grad.addColorStopRGBA(0.0, 1.0, 1.0, 1.0, 0.76 * s);
                    grad.addColorStopRGBA(0.28, 0.94, 0.97, 1.0, 0.24 * s);
                    grad.addColorStopRGBA(0.52, 0.90, 0.94, 1.0, 0.08 * s);
                    grad.addColorStopRGBA(0.78, 0.94, 0.96, 1.0, 0.26 * s);
                    grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.56 * s);
                }
                cr.setSource(grad);
                cr.setLineWidth(t.isTransparent ? 1.0 : 1.2);
                cr.stroke();

                if (!t.isTransparent) {
                    drawRoundedRectPath(cr, 1.9, 1.9, w - 3.8, h - 3.8, Math.max(2, r - 1.6));
                    cr.setSourceRGBA(1.0, 1.0, 1.0, (isLight ? 0.20 : 0.09) * s);
                    cr.setLineWidth(0.7);
                    cr.stroke();
                }
            } else if (paintedCustom) {
                drawRoundedRectPath(cr, 0.6, 0.6, w - 1.2, h - 1.2, Math.max(2, r - 0.5));
                const grad = new Cairo.LinearGradient(0, 0, w, h);
                grad.addColorStopRGBA(0.0, 1.0, 1.0, 1.0, 0.34);
                grad.addColorStopRGBA(0.5, 1.0, 1.0, 1.0, 0.08);
                grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.22);
                cr.setSource(grad);
                cr.setLineWidth(1.0);
                cr.stroke();
            }

            // Delicate refined Arrange Mode hint outline
            if (this._settings.get_boolean('adjust-mode')) {
                cr.save();
                drawRoundedRectPath(cr, 1.2, 1.2, w - 2.4, h - 2.4, Math.max(2, r - 0.8));
                cr.setSourceRGBA(isLight ? 0.0 : 1.0, isLight ? 0.48 : 1.0, isLight ? 1.0 : 1.0, isLight ? 0.52 : 0.44);
                cr.setLineWidth(1.1);
                cr.setDash([5, 4], 0);
                cr.stroke();
                cr.restore();
            }
        } finally {
            cr.$dispose();
        }
    }

    releaseGlassTarget() {
        this._glassEffect?.releaseTarget?.();
    }

    syncGlassAppearance(prefersDarkOverride = null) {
        if (this._destroyed)
            return;
        const params = resolveTheme(this._settings, prefersDarkOverride);
        this._theme = params;

        for (const cls of THEME_CLASSES)
            this.remove_style_class_name(cls);

        this.add_style_class_name(params.isLight ? 'pane-light-mode' : 'pane-dark-mode');
        this.add_style_class_name(params.modeClass);

        if (params.isPaper) {
            this._glassContainer.hide();
            this._backdropManager?.setSliceBlurOverride(this._slice, 0);
        } else {
            this._glassContainer.show();
            const userBlur = this._settings.get_int('blur-radius');
            const overrideBlur = params.effectiveBlur !== userBlur ? params.effectiveBlur : null;
            this._backdropManager?.setSliceBlurOverride(this._slice, overrideBlur);
            this._glassEffect?.updateParams(params);
            this._glassContainer.queue_redraw();
        }

        if (!params.isPaper && this._glassEffect?.failed) {
            this.add_style_class_name('pane-card-fallback');
            this.set_style(`border-radius: ${params.radius}px;`);
        } else {
            this.remove_style_class_name('pane-card-fallback');
            this.set_style(null);
        }

        this._shadowArea?.queue_repaint();
        this._rimArea?.queue_repaint();
        if (this._arrowOverlay) {
            const arranging = this._settings.get_boolean('adjust-mode');
            this._arrowOverlay.visible = arranging;
            if (arranging)
                this.set_child_above_sibling(this._arrowOverlay, null);
        }
        this.queue_redraw();
        this._syncMenuState();
    }

    setCardGeometry(x, y, width, height) {
        if (this._destroyed)
            return;
        const rx = Math.round(x);
        const ry = Math.round(y);
        const rw = Math.round(width);
        const rh = Math.round(height);
        this._targetX = rx;
        this._targetY = ry;
        this.remove_all_transitions();
        this.set_position(rx, ry);
        this.set_size(rw, rh);
        this._shadowArea.set_position(-SHADOW_PAD, -SHADOW_PAD);
        this._shadowArea.set_size(rw + SHADOW_PAD * 2, rh + SHADOW_PAD * 2);
        this._glassContainer.set_size(rw, rh);
        this._rimArea.set_size(rw, rh);
        this.bodyBox.set_size(rw, rh);
        if (this._arrowOverlay) {
            this._arrowOverlay.set_size(rw, rh);
            this._layoutArrowButtons(rw, rh);
        }
        this._backdropManager.updateSlice(this._slice, rx, ry, rw, rh);
        this._lastBackdropX = rx;
        this._lastBackdropY = ry;
        this._shadowArea.queue_repaint();
        this._rimArea.queue_repaint();
    }

    updateBackdropOffset(force = false) {
        if (this._destroyed || !this._slice || !this._backdropManager || this._theme?.isPaper)
            return;
        const rx = Math.round(this.x);
        const ry = Math.round(this.y);
        if (!force && rx === this._lastBackdropX && ry === this._lastBackdropY)
            return;
        this._lastBackdropX = rx;
        this._lastBackdropY = ry;
        this._backdropManager.updateSlice(this._slice, rx, ry, this.width, this.height);
    }

    _flushPendingDragMove() {
        if (!this._dragging || !this._dragMoved || !this._pendingDragPos || this._destroyed)
            return;

        const { x: rawX, y: rawY } = this._pendingDragPos;
        this._pendingDragPos = null;

        // Moves card 1:1 with cursor; notify::x/y updates glass slice once!
        this.set_position(rawX, rawY);

        if ((this._settings.get_boolean('snap-to-grid') || this._settings.get_boolean('adjust-mode')) && this._onDragSnap) {
            const snap = this._onDragSnap(this._widgetId, rawX, rawY, this.width, this.height, this._lastSnapState);
            this._lastSnapState = snap;
        }
    }

    _onCardCapturedEvent(event) {
        if (this._destroyed)
            return Clutter.EVENT_PROPAGATE;

        if (event.type() !== Clutter.EventType.BUTTON_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const button = event.get_button();
        if (button === Clutter.BUTTON_SECONDARY) {
            this._syncMenuState();
            this._menu?.toggle();
            return Clutter.EVENT_STOP;
        }

        if (button !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        const target = event.get_source?.() ?? null;
        if (target && isEditableTextActor(target))
            return Clutter.EVENT_PROPAGATE;

        // Let the mobile-style ▲ ▼ ◄ ► arrow buttons receive clean direct clicks without starting a drag!
        let cur = target;
        while (cur && cur !== this) {
            if (cur.has_style_class_name?.('pane-arrow-btn'))
                return Clutter.EVENT_PROPAGATE;
            cur = cur.get_parent?.() ?? null;
        }

        const isAdjusting = this._settings.get_boolean('adjust-mode');
        if (this._settings.get_boolean('positions-locked') && !isAdjusting)
            return Clutter.EVENT_PROPAGATE;

        const [sx, sy] = event.get_coords();
        this._endDragCapture(true);
        this._dragging = true;
        this._dragMoved = false;
        this._lastSnapState = null;
        this._dragStartX = sx;
        this._dragStartY = sy;
        this._dragOriginX = this.x;
        this._dragOriginY = this.y;
        this._capturedSignalId = global.stage.connect('captured-event', (_stage, ev) => this._onStageCapturedEvent(ev));
        return Clutter.EVENT_PROPAGATE;
    }

    _onStageCapturedEvent(event) {
        if (!this._dragging || this._destroyed) {
            this._endDragCapture();
            return Clutter.EVENT_PROPAGATE;
        }

        const type = event.type();

        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            const ox = Math.round(this._dragOriginX);
            const oy = Math.round(this._dragOriginY);
            const wasMoved = this._dragMoved;
            this._endDragCapture();
            if (wasMoved) {
                this._onDragCancel?.(this._widgetId);
                this.animateTo(ox, oy, { spring: true, duration: 200 });
            }
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.MOTION) {
            const [cx, cy] = event.get_coords();
            const dx = cx - this._dragStartX;
            const dy = cy - this._dragStartY;

            if (!this._dragMoved && Math.hypot(dx, dy) > 4) {
                this._dragMoved = true;
                this.remove_all_transitions();
                this.add_style_class_name('pane-card-dragging');
                this.get_parent()?.set_child_above_sibling(this, null);
                try {
                    this._grab = global.stage.grab(this);
                } catch (_e) {
                    this._grab = null;
                }
            }

            if (this._dragMoved) {
                const mon = this._backdropManager.monitor;
                const workarea = Main.layoutManager.getWorkAreaForMonitor(mon.index ?? 0) ?? mon;
                const localMinX = Math.max(8, workarea.x - mon.x + 8);
                const localMinY = Math.max(8, workarea.y - mon.y + 8);
                const localMaxX = Math.max(localMinX, (workarea.x - mon.x) + workarea.width - this.width - 8);
                const localMaxY = Math.max(localMinY, (workarea.y - mon.y) + workarea.height - this.height - 8);

                const rawX = Math.max(localMinX, Math.min(localMaxX, Math.round(this._dragOriginX + dx)));
                const rawY = Math.max(localMinY, Math.min(localMaxY, Math.round(this._dragOriginY + dy)));

                // Instant first move; coalesce ultra-rapid bursts to the next frame for zero lag
                this._pendingDragPos = { x: rawX, y: rawY };
                if (!this._dragTickId) {
                    this._flushPendingDragMove();
                    this._dragTickId = GLib.timeout_add(GLib.PRIORITY_HIGH_IDLE, 6, () => {
                        this._dragTickId = 0;
                        if (this._pendingDragPos)
                            this._flushPendingDragMove();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.BUTTON_RELEASE) {
            // Apply any last queued motion coord before releasing
            if (this._pendingDragPos && this._dragMoved) {
                this.set_position(this._pendingDragPos.x, this._pendingDragPos.y);
                if ((this._settings.get_boolean('snap-to-grid') || this._settings.get_boolean('adjust-mode')) && this._onDragSnap) {
                    this._lastSnapState = this._onDragSnap(
                        this._widgetId,
                        this._pendingDragPos.x,
                        this._pendingDragPos.y,
                        this.width,
                        this.height,
                        this._lastSnapState
                    );
                }
            }
            const wasMoved = this._dragMoved;
            const snapState = this._lastSnapState;
            const fx = Math.round(this.x);
            const fy = Math.round(this.y);
            this._endDragCapture();

            if (wasMoved) {
                const targetX = (snapState && snapState.didSnap) ? snapState.x : fx;
                const targetY = (snapState && snapState.didSnap) ? snapState.y : fy;
                const didSnap = Boolean(snapState?.didSnap);
                const finalPos = this._onDragDrop?.(this._widgetId, targetX, targetY, this.width, this.height, didSnap)
                    ?? { x: targetX, y: targetY };
                this.animateTo(finalPos.x, finalPos.y, {
                    spring: true,
                    duration: 210,
                });
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _endDragCapture(keepState = false) {
        if (this._dragTickId) {
            GLib.source_remove(this._dragTickId);
            this._dragTickId = 0;
        }
        this._pendingDragPos = null;
        if (!keepState) {
            this._dragging = false;
            this._dragMoved = false;
            this._lastSnapState = null;
        }
        this.remove_style_class_name('pane-card-dragging');

        if (this._capturedSignalId) {
            try {
                global.stage.disconnect(this._capturedSignalId);
            } catch (_e) {
                // Stage already disposed
            }
            this._capturedSignalId = 0;
        }
        if (this._grab) {
            try {
                this._grab.dismiss();
            } catch (_e) {
                // Grab already dismissed
            }
            this._grab = null;
        }
    }

    cleanup() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._entranceIdleId) {
            GLib.source_remove(this._entranceIdleId);
            this._entranceIdleId = 0;
        }
        this._endDragCapture();
        this.remove_all_transitions();
        this._arrowButtons = {};
        for (const idKey of ['_cardCaptureId', '_unmapId', '_posXId', '_posYId']) {
            if (this[idKey]) {
                try {
                    this.disconnect(this[idKey]);
                } catch (_e) {
                    // Ignore
                }
                this[idKey] = 0;
            }
        }
        if (this._menu) {
            this._menu.destroy();
            this._menu = null;
        }
        this._styleItems.clear();
        this._menuManager = null;
        this._customSurfacePainter = null;
        if (this._slice) {
            this._backdropManager?.removeSlice(this._slice);
            this._slice = null;
        }
        this._glassEffect = null;
    }
});
