import Clutter from 'gi://Clutter';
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

const SHADOW_PAD = 28;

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
        this._settings = settings;
        this._backdropManager = backdropManager;
        this._onDragSnap = onDragSnap;
        this._onDragDrop = onDragDrop;
        this._onDragCancel = onDragCancel;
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

        // 1. Soft multi-layered drop shadow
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

        // Keep blurred backdrop slice pixel-locked during ANY animation (spring settle,
        // neighbor slide, or add/remove compaction)!
        this._posXId = this.connect('notify::x', () => this.updateBackdropOffset());
        this._posYId = this.connect('notify::y', () => this.updateBackdropOffset());

        // 5. Right-click menu
        this._setupMenu();

        // 6. Capture-phase drag & right-click so widgets respond EVERYWHERE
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

    animateEntrance() {
        if (this._destroyed)
            return;
        this.remove_all_transitions();
        this.opacity = 0;
        this.scale_x = 0.90;
        this.scale_y = 0.90;
        this.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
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
            scale_x: 0.90,
            scale_y: 0.90,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => onComplete?.(),
        });
    }

    animateTo(x, y, { spring = false, duration = 230, scale = 1.0 } = {}) {
        if (this._destroyed)
            return;
        const rx = Math.round(x);
        const ry = Math.round(y);
        this.remove_all_transitions();
        this.ease({
            x: rx,
            y: ry,
            scale_x: scale,
            scale_y: scale,
            duration,
            mode: spring ? Clutter.AnimationMode.EASE_OUT_BACK : Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (!this._destroyed) {
                    this.set_position(rx, ry);
                    this.updateBackdropOffset();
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

    _paintShadow(area) {
        const cr = area.get_context();
        try {
            const [aw, ah] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();

            if (!this._settings.get_boolean('enable-shadow'))
                return;

            cr.setOperator(Cairo.Operator.OVER);
            const r = Math.min(this._settings.get_int('corner-radius'), Math.max(0, (aw - SHADOW_PAD * 2) / 2));
            const w = Math.max(1, aw - SHADOW_PAD * 2);
            const h = Math.max(1, ah - SHADOW_PAD * 2);
            const ox = SHADOW_PAD;
            const oy = SHADOW_PAD;
            const isLight = this._theme?.isLight ?? false;
            const isPaper = this._theme?.isPaper ?? false;
            const isTrans = this._theme?.isTransparent ?? false;
            const lift = this._dragMoved ? 1.55 : 1.0;

            let layers;
            if (isPaper && isLight) {
                layers = [
                    { expand: 14, dy: 10 * lift, alpha: 0.032 * lift },
                    { expand: 9, dy: 7 * lift, alpha: 0.046 * lift },
                    { expand: 5, dy: 4.5 * lift, alpha: 0.062 * lift },
                    { expand: 2, dy: 2.5 * lift, alpha: 0.068 * lift },
                    { expand: 0.5, dy: 1 * lift, alpha: 0.060 },
                ];
            } else if (isTrans) {
                layers = [
                    { expand: 8, dy: 5 * lift, alpha: 0.025 * lift },
                    { expand: 3, dy: 2 * lift, alpha: 0.040 * lift },
                ];
            } else if (isLight) {
                layers = [
                    { expand: 12, dy: 9 * lift, alpha: 0.042 * lift },
                    { expand: 7, dy: 6 * lift, alpha: 0.062 * lift },
                    { expand: 3, dy: 3 * lift, alpha: 0.072 * lift },
                    { expand: 1, dy: 1.5 * lift, alpha: 0.065 },
                ];
            } else {
                layers = [
                    { expand: 14, dy: 10 * lift, alpha: 0.055 * lift },
                    { expand: 9, dy: 7 * lift, alpha: 0.082 * lift },
                    { expand: 5, dy: 4 * lift, alpha: 0.105 * lift },
                    { expand: 2, dy: 2 * lift, alpha: 0.115 * lift },
                    { expand: 0.5, dy: 1 * lift, alpha: 0.095 },
                ];
            }

            for (const layer of layers) {
                drawRoundedRectPath(
                    cr,
                    ox - layer.expand,
                    oy - layer.expand + layer.dy,
                    w + layer.expand * 2,
                    h + layer.expand * 2,
                    r + layer.expand
                );
                cr.setSourceRGBA(0.01, 0.02, 0.06, Math.min(0.32, layer.alpha));
                cr.fill();
            }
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
                    grad.addColorStopRGBA(0.58, 0.10, 0.14, 0.24, 0.14 * s);
                    grad.addColorStopRGBA(0.84, 1.0, 1.0, 1.0, 0.42 * s);
                    grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.80 * s);
                } else {
                    grad.addColorStopRGBA(0.0, 1.0, 1.0, 1.0, 0.78 * s);
                    grad.addColorStopRGBA(0.28, 0.94, 0.97, 1.0, 0.26 * s);
                    grad.addColorStopRGBA(0.52, 0.90, 0.94, 1.0, 0.09 * s);
                    grad.addColorStopRGBA(0.78, 0.94, 0.96, 1.0, 0.28 * s);
                    grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.60 * s);
                }
                cr.setSource(grad);
                cr.setLineWidth(t.isTransparent ? 1.0 : 1.25);
                cr.stroke();

                if (!t.isTransparent) {
                    drawRoundedRectPath(cr, 1.9, 1.9, w - 3.8, h - 3.8, Math.max(2, r - 1.6));
                    cr.setSourceRGBA(1.0, 1.0, 1.0, (isLight ? 0.22 : 0.10) * s);
                    cr.setLineWidth(0.7);
                    cr.stroke();
                }
            } else if (paintedCustom) {
                drawRoundedRectPath(cr, 0.6, 0.6, w - 1.2, h - 1.2, Math.max(2, r - 0.5));
                const grad = new Cairo.LinearGradient(0, 0, w, h);
                grad.addColorStopRGBA(0.0, 1.0, 1.0, 1.0, 0.36);
                grad.addColorStopRGBA(0.5, 1.0, 1.0, 1.0, 0.08);
                grad.addColorStopRGBA(1.0, 1.0, 1.0, 1.0, 0.24);
                cr.setSource(grad);
                cr.setLineWidth(1.0);
                cr.stroke();
            }

            if (this._settings.get_boolean('adjust-mode')) {
                cr.save();
                drawRoundedRectPath(cr, 1.5, 1.5, w - 3, h - 3, Math.max(2, r - 1));
                cr.setSourceRGBA(isLight ? 0.0 : 0.30, isLight ? 0.48 : 0.76, 1.0, 0.85);
                cr.setLineWidth(1.6);
                cr.setDash([6, 4], 0);
                cr.stroke();
                cr.restore();
            }
        } finally {
            cr.$dispose();
        }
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
        this.remove_all_transitions();
        this.set_position(rx, ry);
        this.set_size(rw, rh);
        this._shadowArea.set_position(-SHADOW_PAD, -SHADOW_PAD);
        this._shadowArea.set_size(rw + SHADOW_PAD * 2, rh + SHADOW_PAD * 2);
        this._glassContainer.set_size(rw, rh);
        this._rimArea.set_size(rw, rh);
        this.bodyBox.set_size(rw, rh);
        this._backdropManager.updateSlice(this._slice, rx, ry, rw, rh);
        this._glassContainer.queue_redraw();
        this._shadowArea.queue_repaint();
        this._rimArea.queue_repaint();
    }

    updateBackdropOffset() {
        if (this._destroyed || !this._slice || !this._backdropManager)
            return;
        if (this._theme?.isPaper)
            return;
        this._backdropManager.updateSlice(this._slice, this.x, this.y, this.width, this.height);
        this._glassContainer?.queue_redraw();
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
                this.animateTo(ox, oy, { spring: true, duration: 220, scale: 1.0 });
                this._shadowArea?.queue_repaint();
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
                this._shadowArea?.queue_repaint();
                // Crisp subtle lift on pickup!
                this.ease({
                    scale_x: 1.032,
                    scale_y: 1.032,
                    duration: 130,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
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

                // Smooth 1:1 cursor tracking (never fights your hand!)
                const rawX = Math.max(localMinX, Math.min(localMaxX, Math.round(this._dragOriginX + dx)));
                const rawY = Math.max(localMinY, Math.min(localMaxY, Math.round(this._dragOriginY + dy)));
                this.set_position(rawX, rawY);

                // Compute hysteresis snap preview slot + guides (card glides freely, ghost shows lock slot!)
                if ((this._settings.get_boolean('snap-to-grid') || this._settings.get_boolean('adjust-mode')) && this._onDragSnap) {
                    const snap = this._onDragSnap(this._widgetId, rawX, rawY, this.width, this.height, this._lastSnapState);
                    this._lastSnapState = snap;
                }
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.BUTTON_RELEASE) {
            const wasMoved = this._dragMoved;
            const snapState = this._lastSnapState;
            const fx = Math.round(this.x);
            const fy = Math.round(this.y);
            this._endDragCapture();
            this._shadowArea?.queue_repaint();

            if (wasMoved) {
                const targetX = (snapState && snapState.didSnap) ? snapState.x : fx;
                const targetY = (snapState && snapState.didSnap) ? snapState.y : fy;
                const didSnap = Boolean(snapState?.didSnap);

                // Notify extension to resolve any collisions, animate neighbors smoothly, and save!
                const finalPos = this._onDragDrop?.(this._widgetId, targetX, targetY, this.width, this.height, didSnap)
                    ?? { x: targetX, y: targetY };
                this.animateTo(finalPos.x, finalPos.y, {
                    spring: true,
                    duration: 240,
                    scale: 1.0,
                });
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _endDragCapture(keepState = false) {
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
        this._endDragCapture();
        this.remove_all_transitions();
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
