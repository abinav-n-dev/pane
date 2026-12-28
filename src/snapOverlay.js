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

function buildGuidesKey(guides, targetRect) {
    let k = targetRect ? `${targetRect.x},${targetRect.y},${targetRect.width},${targetRect.height}` : 'none';
    if (!guides || guides.length === 0)
        return k;
    for (const g of guides) {
        k += `|${g.orientation}:${Math.round(g.pos)}:${Math.round(g.start ?? 0)}:${Math.round(g.end ?? 0)}:${g.label ?? ''}`;
    }
    return k;
}

/**
 * High-performance two-layer overlay for Arrange Mode & magnetic snap guides:
 *   - `_dotArea`: static dot grid painted ONLY ONCE on toggle/resize (0 FPS cost during drag!)
 *   - `_guidesArea`: thin alignment lines + landing slot preview, repainted ONLY when snap state changes!
 */
export class SnapOverlay {
    constructor(parentLayer, settings) {
        this._parentLayer = parentLayer;
        this._settings = settings;
        this._guides = [];
        this._targetRect = null;
        this._lastKey = 'none';
        this._pulseRect = null;
        this._pulseAlpha = 0;
        this._pulseTimerId = 0;
        this._adjustActive = false;
        this._destroyed = false;

        // Layer 1: Static dot grid (never repainted while dragging!)
        this._dotArea = new St.DrawingArea({
            name: 'PaneDotGrid',
            x: 0,
            y: 0,
            width: parentLayer.width,
            height: parentLayer.height,
            reactive: false,
            visible: false,
        });
        this._dotArea.connect('repaint', area => this._paintDotGrid(area));
        this._parentLayer.add_child(this._dotArea);

        // Layer 2: Dynamic guides / drop preview / subtle lock pulse
        this._guidesArea = new St.DrawingArea({
            name: 'PaneSnapGuides',
            x: 0,
            y: 0,
            width: parentLayer.width,
            height: parentLayer.height,
            reactive: false,
            visible: false,
        });
        this._guidesArea.connect('repaint', area => this._paintGuides(area));
        this._parentLayer.add_child(this._guidesArea);
    }

    syncSize(width, height) {
        this._dotArea?.set_size(width, height);
        this._guidesArea?.set_size(width, height);
        if (this._adjustActive)
            this._dotArea?.queue_repaint();
    }

    raiseOverlays() {
        if (!this._parentLayer || this._destroyed)
            return;
        if (this._dotArea?.visible)
            this._parentLayer.set_child_above_sibling(this._dotArea, null);
        if (this._guidesArea?.visible)
            this._parentLayer.set_child_above_sibling(this._guidesArea, null);
    }

    setAdjustMode(active) {
        const next = Boolean(active);
        const changed = next !== this._adjustActive;
        this._adjustActive = next;
        if (!next) {
            this._guides = [];
            this._targetRect = null;
            this._lastKey = 'none';
        }
        if (this._dotArea) {
            this._dotArea.visible = next;
            if (next) {
                this._parentLayer?.set_child_below_sibling(this._dotArea, this._guidesArea);
                if (changed)
                    this._dotArea.queue_repaint();
            }
        }
        if (this._guidesArea) {
            this._guidesArea.visible = this._guides.length > 0 || Boolean(this._targetRect) || this._pulseAlpha > 0.01;
            if (this._guidesArea.visible)
                this._parentLayer?.set_child_above_sibling(this._guidesArea, null);
            this._guidesArea.queue_repaint();
        }
    }

    setSnapPreview(guides, targetRect = null) {
        const nextGuides = Array.isArray(guides) ? guides : [];
        const nextKey = buildGuidesKey(nextGuides, targetRect);
        if (nextKey === this._lastKey)
            return; // Zero repaints if nothing changed!

        this._lastKey = nextKey;
        this._guides = nextGuides;
        this._targetRect = targetRect || null;

        if (this._guidesArea) {
            const show = nextGuides.length > 0 || Boolean(targetRect) || this._pulseAlpha > 0.01;
            const wasVisible = this._guidesArea.visible;
            this._guidesArea.visible = show;
            if (show && !wasVisible)
                this._parentLayer?.set_child_above_sibling(this._guidesArea, null);
            if (show)
                this._guidesArea.queue_repaint();
        }
    }

    clearGuides() {
        this.setSnapPreview([], null);
    }

    triggerSnapPulse(rect) {
        if (!rect || this._destroyed)
            return;
        this._pulseRect = { ...rect };
        this._pulseAlpha = 0.72;
        if (this._guidesArea) {
            this._guidesArea.visible = true;
            this._parentLayer?.set_child_above_sibling(this._guidesArea, null);
            this._guidesArea.queue_repaint();
        }

        if (this._pulseTimerId) {
            GLib.source_remove(this._pulseTimerId);
            this._pulseTimerId = 0;
        }
        const start = GLib.get_monotonic_time();
        const durationUs = 240000;
        this._pulseTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            if (this._destroyed) {
                this._pulseTimerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            const t = Math.min(1, (GLib.get_monotonic_time() - start) / durationUs);
            this._pulseAlpha = (1 - t) * (1 - t) * 0.72;
            if (t >= 1) {
                this._pulseAlpha = 0;
                this._pulseRect = null;
                this._pulseTimerId = 0;
                if (this._guidesArea) {
                    this._guidesArea.visible = this._guides.length > 0 || Boolean(this._targetRect);
                    this._guidesArea.queue_repaint();
                }
                return GLib.SOURCE_REMOVE;
            }
            this._guidesArea?.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _paintDotGrid(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            if (!this._adjustActive)
                return;
            cr.setOperator(Cairo.Operator.OVER);
            const isLight = isLightThemeActive(this._settings);
            const step = Math.max(24, this._settings.get_int('grid-gap') * 2);
            cr.setSourceRGBA(
                isLight ? 0.08 : 1.0,
                isLight ? 0.16 : 1.0,
                isLight ? 0.36 : 1.0,
                isLight ? 0.13 : 0.11
            );
            for (let x = step; x < w; x += step) {
                for (let y = step; y < h; y += step) {
                    cr.rectangle(x - 1, y - 1, 2, 2);
                }
            }
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }

    _paintGuides(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);

            const isLight = isLightThemeActive(this._settings);
            const r = this._settings.get_int('corner-radius');
            const accent = isLight ? [0.0, 0.48, 1.0] : [0.35, 0.78, 1.0];

            // Soft landing-slot preview ghost
            if (this._targetRect) {
                const tr = this._targetRect;
                drawRoundedPath(cr, tr.x + 0.5, tr.y + 0.5, tr.width - 1, tr.height - 1, Math.min(r, tr.width / 2, tr.height / 2));
                cr.setSourceRGBA(accent[0], accent[1], accent[2], isLight ? 0.10 : 0.12);
                cr.fillPreserve();
                cr.setSourceRGBA(accent[0], accent[1], accent[2], isLight ? 0.55 : 0.62);
                cr.setLineWidth(1.4);
                cr.setDash([6, 4], 0);
                cr.stroke();
                cr.setDash([], 0);
            }

            // Crisp alignment hairlines
            for (const g of this._guides) {
                cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.88);
                cr.setLineWidth(1.2);
                cr.setDash(g.label ? [4, 3] : [], 0);
                if (g.orientation === 'v') {
                    const x = Math.round(g.pos) + 0.5;
                    const y1 = Math.max(0, g.start ?? 0);
                    const y2 = Math.min(h, g.end ?? h);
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
                    if (g.label)
                        this._drawBadge(cr, (x1 + x2) / 2, y, g.label, accent);
                }
            }
            cr.setDash([], 0);

            // Subtle lock-in pulse ring
            if (this._pulseRect && this._pulseAlpha > 0.01) {
                const pr = this._pulseRect;
                const expand = (1 - this._pulseAlpha / 0.72) * 8;
                drawRoundedPath(
                    cr,
                    pr.x - expand,
                    pr.y - expand,
                    pr.width + expand * 2,
                    pr.height + expand * 2,
                    Math.min(r + expand, pr.width / 2 + expand)
                );
                cr.setSourceRGBA(accent[0], accent[1], accent[2], this._pulseAlpha * 0.75);
                cr.setLineWidth(1.8);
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
        const bh = 16;
        drawRoundedPath(cr, cx - bw / 2, cy - bh / 2, bw, bh, bh / 2);
        cr.setSourceRGBA(accent[0], accent[1], accent[2], 0.94);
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
        if (this._guidesArea) {
            this._guidesArea.destroy();
            this._guidesArea = null;
        }
        if (this._dotArea) {
            this._dotArea.destroy();
            this._dotArea = null;
        }
    }
}
