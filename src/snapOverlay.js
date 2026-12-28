import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Cairo from 'gi://cairo';

import { isLightThemeActive } from './theme.js';

function drawRoundedPath(cr, x, y, w, h, r) {
    const crR = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - crR, y + crR, crR, -Math.PI / 2, 0);
    cr.arc(x + w - crR, y + h - crR, crR, 0, Math.PI / 2);
    cr.arc(x + crR, y + h - crR, crR, Math.PI / 2, Math.PI);
    cr.arc(x + crR, y + crR, crR, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

/**
 * Renders the tactile macOS-inspired Arrange Mode dot grid, soft rounded
 * drop-slot preview ghost, crisp glowing alignment hairlines, spacing badges,
 * and a satisfying subtle lock-in pulse ring when a widget snaps into place.
 */
export class SnapOverlay {
    constructor(parentLayer, settings) {
        this._parentLayer = parentLayer;
        this._settings = settings;
        this._guides = [];
        this._targetRect = null;
        this._pulseRect = null;
        this._pulseAlpha = 0;
        this._pulseTimerId = 0;
        this._adjustActive = false;
        this._destroyed = false;

        this._area = new St.DrawingArea({
            name: 'PaneSnapOverlay',
            x: 0,
            y: 0,
            width: parentLayer.width,
            height: parentLayer.height,
            reactive: false,
            visible: false,
        });
        this._area.connect('repaint', area => this._paint(area));
        this._parentLayer.add_child(this._area);
    }

    syncSize(width, height) {
        this._area?.set_size(width, height);
    }

    _syncVisibility() {
        if (!this._area || this._destroyed)
            return;
        const shouldShow = this._adjustActive || this._guides.length > 0 || Boolean(this._targetRect) || this._pulseAlpha > 0.01;
        this._area.visible = shouldShow;
        if (shouldShow)
            this._parentLayer?.set_child_above_sibling(this._area, null);
        this._area.queue_repaint();
    }

    setAdjustMode(active) {
        this._adjustActive = Boolean(active);
        if (!active) {
            this._guides = [];
            this._targetRect = null;
        }
        this._syncVisibility();
    }

    setSnapPreview(guides, targetRect = null) {
        this._guides = Array.isArray(guides) ? guides : [];
        this._targetRect = targetRect || null;
        this._syncVisibility();
    }

    clearGuides() {
        this._guides = [];
        this._targetRect = null;
        this._syncVisibility();
    }

    triggerSnapPulse(rect) {
        if (!rect || this._destroyed)
            return;
        this._pulseRect = { ...rect };
        this._pulseAlpha = 0.85;
        this._syncVisibility();

        if (this._pulseTimerId) {
            GLib.source_remove(this._pulseTimerId);
            this._pulseTimerId = 0;
        }
        const start = GLib.get_monotonic_time();
        const durationUs = 260000; // 260ms silky fade
        this._pulseTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            if (this._destroyed) {
                this._pulseTimerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            const t = Math.min(1, (GLib.get_monotonic_time() - start) / durationUs);
            this._pulseAlpha = (1 - t) * (1 - t) * 0.85;
            if (t >= 1) {
                this._pulseAlpha = 0;
                this._pulseRect = null;
                this._pulseTimerId = 0;
                this._syncVisibility();
                return GLib.SOURCE_REMOVE;
            }
            this._area?.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _paint(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);

            const isLight = isLightThemeActive(this._settings);
            const r = this._settings.get_int('corner-radius');
            const accent = isLight ? [0.0, 0.48, 1.0] : [0.25, 0.72, 1.0];

            // 1. Subtle dot grid while in Arrange Mode
            if (this._adjustActive) {
                const step = Math.max(20, this._settings.get_int('grid-gap') * 2);
                cr.setSourceRGBA(isLight ? 0.08 : 1.0, isLight ? 0.16 : 1.0, isLight ? 0.36 : 1.0, isLight ? 0.14 : 0.12);
                for (let x = step; x < w; x += step) {
                    for (let y = step; y < h; y += step) {
                        cr.arc(x, y, 1.0, 0, Math.PI * 2);
                        cr.fill();
                    }
                }
            }

            // 2. Soft frosted landing-slot preview ghost
            if (this._targetRect) {
                const tr = this._targetRect;
                drawRoundedPath(cr, tr.x, tr.y, tr.width, tr.height, Math.min(r, tr.width / 2, tr.height / 2));
                cr.setSourceRGBA(accent[0], accent[1], accent[2], isLight ? 0.11 : 0.13);
                cr.fillPreserve();
                cr.setSourceRGBA(accent[0], accent[1], accent[2], isLight ? 0.58 : 0.65);
                cr.setLineWidth(1.5);
                cr.setDash([6, 4], 0);
                cr.stroke();
                cr.setDash([], 0);
            }

            // 3. Crisp alignment & equal-gap hairlines
            for (const g of this._guides) {
                // Soft outer glow
                cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.22);
                cr.setLineWidth(4.0);
                cr.setDash([], 0);
                if (g.orientation === 'v') {
                    const x = Math.round(g.pos) + 0.5;
                    const y1 = Math.max(0, g.start ?? 0);
                    const y2 = Math.min(h, g.end ?? h);
                    cr.moveTo(x, y1);
                    cr.lineTo(x, y2);
                    cr.stroke();

                    cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.94);
                    cr.setLineWidth(1.25);
                    cr.setDash(g.label ? [4, 3] : [], 0);
                    cr.moveTo(x, y1);
                    cr.lineTo(x, y2);
                    cr.stroke();

                    if (g.label)
                        this._drawBadge(cr, x, (y1 + y2) / 2, g.label, accent);
                } else {
                    const y = Math.round(g.pos) + 0.5;
                    const x1 = Math.max(0, g.start ?? 0);
                    const x2 = Math.min(w, g.end ?? w);
                    cr.moveTo(x1, y);
                    cr.lineTo(x2, y);
                    cr.stroke();

                    cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.94);
                    cr.setLineWidth(1.25);
                    cr.setDash(g.label ? [4, 3] : [], 0);
                    cr.moveTo(x1, y);
                    cr.lineTo(x2, y);
                    cr.stroke();

                    if (g.label)
                        this._drawBadge(cr, (x1 + x2) / 2, y, g.label, accent);
                }
            }
            cr.setDash([], 0);

            // 4. Subtle satisfying lock-in pulse ring right after snapping
            if (this._pulseRect && this._pulseAlpha > 0.01) {
                const pr = this._pulseRect;
                const expand = (1 - this._pulseAlpha / 0.85) * 9;
                drawRoundedPath(
                    cr,
                    pr.x - expand,
                    pr.y - expand,
                    pr.width + expand * 2,
                    pr.height + expand * 2,
                    Math.min(r + expand, pr.width / 2 + expand)
                );
                cr.setSourceRGBA(accent[0], accent[1], accent[2], this._pulseAlpha * 0.85);
                cr.setLineWidth(2.2);
                cr.stroke();
            }
        } finally {
            cr.$dispose();
        }
    }

    _drawBadge(cr, cx, cy, text, accent) {
        cr.save();
        cr.setDash([], 0);
        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(9.5);
        const ext = cr.textExtents(text);
        const bw = ext.width + 12;
        const bh = 17;
        const rx = cx - bw / 2;
        const ry = cy - bh / 2;

        drawRoundedPath(cr, rx, ry, bw, bh, bh / 2);
        cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.96);
        cr.fill();

        cr.setSourceRGBA(1, 1, 1, 0.98);
        cr.moveTo(cx - ext.width / 2 - ext.x_bearing, cy - ext.height / 2 - ext.y_bearing);
        cr.showText(text);
        cr.restore();
    }

    destroy() {
        this._destroyed = true;
        if (this._pulseTimerId) {
            GLib.source_remove(this._pulseTimerId);
            this._pulseTimerId = 0;
        }
        if (this._area) {
            this._area.destroy();
            this._area = null;
        }
    }
}
