import St from 'gi://St';
import Cairo from 'gi://cairo';

import { isLightThemeActive } from './theme.js';

/**
 * Draws the subtle desktop slot grid ONLY while in Arrange Mode so you can
 * clearly see every free grid cell where widgets can move with ▲ ▼ ◄ ► arrows.
 * Zero drag repaint overhead, zero stale guide lines!
 */
export class SnapOverlay {
    constructor(parentLayer, settings) {
        this._parentLayer = parentLayer;
        this._settings = settings;
        this._adjustActive = false;
        this._metrics = null;

        this._gridArea = new St.DrawingArea({
            name: 'PaneGridOverlay',
            x: 0,
            y: 0,
            width: parentLayer.width,
            height: parentLayer.height,
            reactive: false,
            visible: false,
        });
        this._gridArea.connect('repaint', area => this._paint(area));
        this._parentLayer.add_child(this._gridArea);
    }

    syncSize(width, height) {
        this._gridArea?.set_size(width, height);
        if (this._adjustActive)
            this._gridArea?.queue_repaint();
    }

    setMetrics(metrics) {
        this._metrics = metrics;
        if (this._adjustActive)
            this._gridArea?.queue_repaint();
    }

    setAdjustMode(active) {
        this._adjustActive = Boolean(active);
        if (this._gridArea) {
            this._gridArea.visible = this._adjustActive;
            if (this._adjustActive) {
                this._parentLayer?.set_child_below_sibling(this._gridArea, null);
                this._gridArea.queue_repaint();
            }
        }
    }

    _paint(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            if (!this._adjustActive || !this._metrics)
                return;
            cr.setOperator(Cairo.Operator.OVER);

            const isLight = isLightThemeActive(this._settings);
            const r = this._settings.get_int('corner-radius');
            const m = this._metrics;

            // Subtle rounded empty-slot outlines showing exact 2D grid cells
            cr.setSourceRGBA(
                isLight ? 0.08 : 1.0,
                isLight ? 0.16 : 1.0,
                isLight ? 0.36 : 1.0,
                isLight ? 0.14 : 0.11
            );
            cr.setLineWidth(1.0);
            cr.setDash([4, 5], 0);

            for (let row = 0; row < m.rows; row++) {
                for (let col = 0; col < m.cols; col++) {
                    const x = Math.round(m.originX + col * m.step) + 0.5;
                    const y = Math.round(m.originY + row * m.step) + 0.5;
                    const sw = m.unit - 1;
                    const sh = m.unit - 1;
                    if (x + sw > w || y + sh > h)
                        continue;
                    const crR = Math.max(0, Math.min(r, sw / 2, sh / 2));
                    cr.newSubPath();
                    cr.arc(x + sw - crR, y + crR, crR, -Math.PI / 2, 0);
                    cr.arc(x + sw - crR, y + sh - crR, crR, 0, Math.PI / 2);
                    cr.arc(x + crR, y + sh - crR, crR, Math.PI / 2, Math.PI);
                    cr.arc(x + crR, y + crR, crR, Math.PI, (3 * Math.PI) / 2);
                    cr.closePath();
                    cr.stroke();
                }
            }
            cr.setDash([], 0);
        } finally {
            cr.$dispose();
        }
    }

    destroy() {
        if (this._gridArea) {
            this._gridArea.destroy();
            this._gridArea = null;
        }
    }
}
