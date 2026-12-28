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
        onMoveDirection,
        onAutoSpace,
        onToggleAdjust,
        onRefresh,
        onOpenPrefs,
        onResetLayout,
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
        this._onMoveDirection = onMoveDirection;
        this._onAutoSpace = onAutoSpace;
        this._onToggleAdjust = onToggleAdjust;
        this._onRefresh = onRefresh;
        this._onOpenPrefs = onOpenPrefs;
        this._onResetLayout = onResetLayout;
        this._destroyed = false;

        this._customSurfacePainter = null;
        this._cardCaptureId = 0;
        this._menu = null;
        this._menuManager = null;
        this._styleItems = new Map();
        this._lastBackdropX = Math.round(x);
        this._lastBackdropY = Math.round(y);
        this._entranceIdleId = 0;
        this._arrowButtons = {};

        // 1. Soft Gaussian-feathered drop shadow with interior cutout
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

        // 5. Sleek centered mobile-style D-pad (only visible in Arrange Mode!)
        this._buildDpadOverlay(width, height);

        // Sync blurred backdrop once per integer coordinate change during animations
        this._posXId = this.connect('notify::x', () => this.updateBackdropOffset());
        this._posYId = this.connect('notify::y', () => this.updateBackdropOffset());

        // 6. Right-click context menu (no drag-and-drop!)
        this._setupMenu();
        this._cardCaptureId = this.connect('captured-event', (_actor, event) => {
            if (this._destroyed)
                return Clutter.EVENT_PROPAGATE;
            if (event.type() === Clutter.EventType.BUTTON_PRESS &&
                event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._syncMenuState();
                this._menu?.toggle();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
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

    _makeArrowBtn(dir, icon) {
        const btn = new St.Button({
            style_class: 'pane-arrow-btn',
            reactive: true,
            can_focus: false,
            width: 26,
            height: 26,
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
        return btn;
    }

    _buildDpadOverlay(width, height) {
        this._arrowOverlay = new St.Bin({
            style_class: 'pane-dpad-backdrop',
            x: 0,
            y: 0,
            width,
            height,
            reactive: false,
            visible: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // For short wide widgets (like Quick Search pill), lay arrows horizontally
        if (height < 88) {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'pane-dpad-pill',
                reactive: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(this._makeArrowBtn('left', 'go-previous-symbolic'));
            row.add_child(this._makeArrowBtn('up', 'go-up-symbolic'));
            row.add_child(this._makeArrowBtn('down', 'go-down-symbolic'));
            row.add_child(this._makeArrowBtn('right', 'go-next-symbolic'));
            this._arrowOverlay.set_child(row);
        } else {
            const dpad = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'pane-dpad-pill',
                reactive: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const topRow = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_align: Clutter.ActorAlign.CENTER,
            });
            topRow.add_child(this._makeArrowBtn('up', 'go-up-symbolic'));

            const midRow = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_align: Clutter.ActorAlign.CENTER,
                style: 'spacing: 24px;',
            });
            midRow.add_child(this._makeArrowBtn('left', 'go-previous-symbolic'));
            midRow.add_child(this._makeArrowBtn('right', 'go-next-symbolic'));

            const botRow = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                x_align: Clutter.ActorAlign.CENTER,
            });
            botRow.add_child(this._makeArrowBtn('down', 'go-down-symbolic'));

            dpad.add_child(topRow);
            dpad.add_child(midRow);
            dpad.add_child(botRow);
            this._arrowOverlay.set_child(dpad);
        }

        this.add_child(this._arrowOverlay);
    }

    syncArrowAvailability(dirs) {
        for (const dir of ['up', 'down', 'left', 'right']) {
            const btn = this._arrowButtons[dir];
            if (!btn) continue;
            const enabled = Boolean(dirs?.[dir]);
            btn.reactive = enabled;
            btn.opacity = enabled ? 255 : 58;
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
        this._entranceIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._entranceIdleId = 0;
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this.remove_all_transitions();
            this.ease({
                opacity: 255,
                duration: 240,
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
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => onComplete?.(),
        });
    }

    animateTo(x, y, { spring = false, duration = 220 } = {}) {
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

        this._adjustItem = new PopupMenu.PopupMenuItem(
            this._settings.get_boolean('adjust-mode') ? 'Done Arranging' : 'Arrange Widgets'
        );
        this._adjustItem.connect('activate', () => this._onToggleAdjust?.());
        this._menu.addMenuItem(this._adjustItem);

        const tidyItem = new PopupMenu.PopupMenuItem('Tidy Up Widgets');
        tidyItem.connect('activate', () => this._onAutoSpace?.());
        this._menu.addMenuItem(tidyItem);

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
        this._adjustItem?.label.set_text(
            this._settings.get_boolean('adjust-mode') ? 'Done Arranging' : 'Arrange Widgets'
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
            const w = Math.max(1, aw - SHADOW_PAD * 2);
            const h = Math.max(1, ah - SHADOW_PAD * 2);
            const ox = SHADOW_PAD;
            const oy = SHADOW_PAD;
            const r = Math.min(this._settings.get_int('corner-radius'), w / 2, h / 2);
            const isLight = this._theme?.isLight ?? false;
            const isPaper = this._theme?.isPaper ?? false;
            const isTrans = this._theme?.isTransparent ?? false;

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

            const steps = 22;
            for (let i = steps; i >= 1; i--) {
                const t = i / steps;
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

            if (this._settings.get_boolean('adjust-mode')) {
                cr.save();
                drawRoundedRectPath(cr, 1.2, 1.2, w - 2.4, h - 2.4, Math.max(2, r - 0.8));
                cr.setSourceRGBA(isLight ? 0.0 : 1.0, isLight ? 0.48 : 1.0, 1.0, isLight ? 0.52 : 0.44);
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
        this._arrowOverlay?.set_size(rw, rh);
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

    cleanup() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._entranceIdleId) {
            GLib.source_remove(this._entranceIdleId);
            this._entranceIdleId = 0;
        }
        this.remove_all_transitions();
        this._arrowButtons = {};
        for (const idKey of ['_cardCaptureId', '_posXId', '_posYId']) {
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
