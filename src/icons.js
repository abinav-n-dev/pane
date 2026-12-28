import Cairo from 'gi://cairo';

/**
 * Draw crisp Apple-style vector weather icons in Cairo.
 * WMO weather codes from Open-Meteo.
 */
export function drawWeatherIcon(cr, size, wmoCode, isDay = true) {
    const cx = size / 2;
    const cy = size / 2;
    const s = size / 24;

    const drawCloud = (ox, oy, scale, alpha = 0.96, tint = [1, 1, 1]) => {
        cr.save();
        cr.translate(ox, oy);
        cr.scale(scale, scale);

        const grad = new Cairo.LinearGradient(0, -6, 0, 6);
        grad.addColorStopRGBA(0, tint[0], tint[1], tint[2], alpha);
        grad.addColorStopRGBA(1, tint[0] * 0.85, tint[1] * 0.88, tint[2] * 0.96, alpha * 0.90);
        cr.setSource(grad);

        cr.newSubPath();
        cr.arc(-4.2, 1.2, 3.3, Math.PI * 0.5, Math.PI * 1.48);
        cr.arc(-0.8, -1.6, 4.1, Math.PI * 1.05, Math.PI * 1.92);
        cr.arc(4.2, 1.0, 3.4, Math.PI * 1.45, Math.PI * 0.5);
        cr.closePath();
        cr.fill();
        cr.restore();
    };

    const drawSun = (ox, oy, r) => {
        cr.save();
        // Soft warm glow
        const glow = new Cairo.RadialGradient(ox, oy, r * 0.3, ox, oy, r * 1.95);
        glow.addColorStopRGBA(0, 1.0, 0.84, 0.25, 0.45);
        glow.addColorStopRGBA(1, 1.0, 0.80, 0.20, 0.0);
        cr.setSource(glow);
        cr.arc(ox, oy, r * 1.95, 0, Math.PI * 2);
        cr.fill();

        const core = new Cairo.RadialGradient(ox - r * 0.25, oy - r * 0.25, r * 0.1, ox, oy, r);
        core.addColorStopRGBA(0, 1.0, 0.96, 0.55, 1.0);
        core.addColorStopRGBA(1, 1.0, 0.72, 0.14, 1.0);
        cr.setSource(core);
        cr.arc(ox, oy, r, 0, Math.PI * 2);
        cr.fill();
        cr.restore();
    };

    const drawMoon = (ox, oy, r) => {
        cr.save();
        cr.setSourceRGBA(0.92, 0.95, 1.0, 0.94);
        cr.arc(ox, oy, r, 0, Math.PI * 2);
        cr.fill();

        cr.setOperator(Cairo.Operator.DEST_OUT);
        cr.arc(ox + r * 0.48, oy - r * 0.32, r * 0.82, 0, Math.PI * 2);
        cr.fill();
        cr.restore();
    };

    cr.save();
    if (wmoCode === 0) {
        if (isDay) {
            drawSun(cx, cy, 5.2 * s);
            // Delicate rays
            cr.setSourceRGBA(1.0, 0.88, 0.35, 0.92);
            cr.setLineWidth(Math.max(1.0, 1.5 * s));
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let i = 0; i < 8; i++) {
                const a = (i * Math.PI) / 4;
                cr.moveTo(cx + Math.cos(a) * 7.2 * s, cy + Math.sin(a) * 7.2 * s);
                cr.lineTo(cx + Math.cos(a) * 9.1 * s, cy + Math.sin(a) * 9.1 * s);
                cr.stroke();
            }
        } else {
            drawMoon(cx - 0.5 * s, cy, 5.8 * s);
        }
    } else if (wmoCode === 1 || wmoCode === 2) {
        if (isDay)
            drawSun(cx + 3.2 * s, cy - 3.2 * s, 3.8 * s);
        else
            drawMoon(cx + 3.8 * s, cy - 3.4 * s, 3.7 * s);
        drawCloud(cx - 1.0 * s, cy + 2.2 * s, 0.98 * s, 0.97);
    } else if (wmoCode === 3) {
        drawCloud(cx + 2.2 * s, cy - 2.2 * s, 0.72 * s, 0.65, [0.88, 0.92, 1.0]);
        drawCloud(cx - 0.6 * s, cy + 1.6 * s, 1.0 * s, 0.96);
    } else if (wmoCode === 45 || wmoCode === 48) {
        drawCloud(cx, cy - 1.4 * s, 0.88 * s, 0.86, [0.88, 0.92, 0.98]);
        cr.setSourceRGBA(0.92, 0.95, 1.0, 0.75);
        cr.setLineWidth(Math.max(1.0, 1.5 * s));
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.moveTo(cx - 6.5 * s, cy + 5.2 * s);
        cr.lineTo(cx + 6.5 * s, cy + 5.2 * s);
        cr.moveTo(cx - 4.5 * s, cy + 8.0 * s);
        cr.lineTo(cx + 5.0 * s, cy + 8.0 * s);
        cr.stroke();
    } else if ((wmoCode >= 51 && wmoCode <= 67) || (wmoCode >= 80 && wmoCode <= 82)) {
        drawCloud(cx, cy - 1.8 * s, 0.96 * s, 0.95, [0.92, 0.95, 1.0]);
        cr.setSourceRGBA(0.55, 0.82, 1.0, 0.95);
        cr.setLineWidth(Math.max(1.0, 1.5 * s));
        cr.setLineCap(Cairo.LineCap.ROUND);
        const drops = [-4.0, 0.0, 4.0];
        for (const d of drops) {
            cr.moveTo(cx + d * s, cy + 4.4 * s);
            cr.lineTo(cx + (d - 1.3) * s, cy + 7.6 * s);
            cr.stroke();
        }
    } else if ((wmoCode >= 71 && wmoCode <= 77) || wmoCode === 85 || wmoCode === 86) {
        drawCloud(cx, cy - 2.0 * s, 0.96 * s, 0.95);
        cr.setSourceRGBA(0.96, 0.98, 1.0, 0.95);
        for (const [dx, dy] of [[-4, 5.5], [0, 7.2], [4, 5.5]]) {
            cr.arc(cx + dx * s, cy + dy * s, 1.3 * s, 0, Math.PI * 2);
            cr.fill();
        }
    } else if (wmoCode >= 95) {
        drawCloud(cx, cy - 2.4 * s, 0.96 * s, 0.94, [0.82, 0.86, 0.95]);
        cr.setSourceRGBA(1.0, 0.86, 0.28, 0.98);
        cr.moveTo(cx + 0.6 * s, cy + 2.2 * s);
        cr.lineTo(cx - 2.4 * s, cy + 6.4 * s);
        cr.lineTo(cx + 0.2 * s, cy + 6.4 * s);
        cr.lineTo(cx - 1.2 * s, cy + 10.2 * s);
        cr.lineTo(cx + 3.0 * s, cy + 5.2 * s);
        cr.lineTo(cx + 0.4 * s, cy + 5.2 * s);
        cr.closePath();
        cr.fill();
    } else {
        drawCloud(cx, cy + 1.0 * s, 0.96 * s, 0.94);
    }
    cr.restore();
}

export function describeWeatherCode(code) {
    const map = {
        0: 'Clear',
        1: 'Mostly Clear',
        2: 'Partly Cloudy',
        3: 'Cloudy',
        45: 'Foggy',
        48: 'Rime Fog',
        51: 'Light Drizzle',
        53: 'Drizzle',
        55: 'Dense Drizzle',
        56: 'Freezing Drizzle',
        57: 'Freezing Drizzle',
        61: 'Light Rain',
        63: 'Rain',
        65: 'Heavy Rain',
        66: 'Freezing Rain',
        67: 'Freezing Rain',
        71: 'Light Snow',
        73: 'Snow',
        75: 'Heavy Snow',
        77: 'Snow Grains',
        80: 'Rain Showers',
        81: 'Showers',
        82: 'Heavy Showers',
        85: 'Snow Showers',
        86: 'Heavy Snow',
        95: 'Thunderstorm',
        96: 'Storm & Hail',
        99: 'Severe Storm',
    };
    return map[code] ?? 'Clear';
}

export function drawNoteBadgeIcon(cr, size, iconName, isLight = false) {
    const cx = size / 2;
    const cy = size / 2;
    const s = size / 34;

    cr.save();
    if (isLight)
        cr.setSourceRGBA(0.08, 0.11, 0.18, 0.92);
    else
        cr.setSourceRGBA(1, 1, 1, 0.95);
    cr.setLineWidth(Math.max(1.4, 2.0 * s));
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);

    switch (iconName) {
    case 'check':
        cr.moveTo(cx - 5.5 * s, cy + 0.5 * s);
        cr.lineTo(cx - 1.5 * s, cy + 4.5 * s);
        cr.lineTo(cx + 6.0 * s, cy - 4.0 * s);
        cr.stroke();
        break;
    case 'star': {
        const pts = 5;
        const outer = 7.2 * s;
        const inner = 3.2 * s;
        for (let i = 0; i < pts * 2; i++) {
            const rad = i % 2 === 0 ? outer : inner;
            const a = -Math.PI / 2 + (i * Math.PI) / pts;
            const x = cx + Math.cos(a) * rad;
            const y = cy + Math.sin(a) * rad;
            if (i === 0) cr.moveTo(x, y);
            else cr.lineTo(x, y);
        }
        cr.closePath();
        cr.fill();
        break;
    }
    case 'heart':
        cr.moveTo(cx, cy + 6.2 * s);
        cr.curveTo(cx - 9.0 * s, cy + 0.6 * s, cx - 8.2 * s, cy - 7.5 * s, cx, cy - 2.6 * s);
        cr.curveTo(cx + 8.2 * s, cy - 7.5 * s, cx + 9.0 * s, cy + 0.6 * s, cx, cy + 6.2 * s);
        cr.closePath();
        cr.fill();
        break;
    case 'pin':
        cr.arc(cx, cy - 2.0 * s, 4.4 * s, 0, Math.PI * 2);
        cr.stroke();
        cr.moveTo(cx, cy + 2.4 * s);
        cr.lineTo(cx, cy + 7.2 * s);
        cr.stroke();
        break;
    case 'spark':
        for (let i = 0; i < 4; i++) {
            const a = (i * Math.PI) / 2;
            const ax = cx + Math.cos(a) * 7.2 * s;
            const ay = cy + Math.sin(a) * 7.2 * s;
            const a2 = a + Math.PI / 4;
            const bx = cx + Math.cos(a2) * 2.2 * s;
            const by = cy + Math.sin(a2) * 2.2 * s;
            if (i === 0) cr.moveTo(ax, ay);
            else cr.lineTo(ax, ay);
            cr.lineTo(bx, by);
        }
        cr.closePath();
        cr.fill();
        break;
    case 'smile':
    default:
        // Friendly macOS-style minimal smile face matching reference
        cr.arc(cx, cy, 8.2 * s, 0, Math.PI * 2);
        cr.stroke();
        cr.arc(cx - 2.8 * s, cy - 2.0 * s, 1.15 * s, 0, Math.PI * 2);
        cr.fill();
        cr.arc(cx + 2.8 * s, cy - 2.0 * s, 1.15 * s, 0, Math.PI * 2);
        cr.fill();
        cr.arc(cx, cy - 0.5 * s, 4.4 * s, Math.PI * 0.22, Math.PI * 0.78);
        cr.stroke();
        break;
    }
    cr.restore();
}

export function drawArcGauge(cr, size, fraction, colorRgb, bgAlpha = 0.16, isLight = false) {
    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2 - 4;
    const clamped = Math.max(0, Math.min(1, fraction));
    const startAngle = -Math.PI / 2;

    cr.save();
    cr.setLineWidth(4.5);
    cr.setLineCap(Cairo.LineCap.ROUND);

    // Track
    if (isLight)
        cr.setSourceRGBA(0.08, 0.11, 0.18, bgAlpha);
    else
        cr.setSourceRGBA(1, 1, 1, bgAlpha);
    cr.arc(cx, cy, r, 0, Math.PI * 2);
    cr.stroke();

    // Progress arc
    if (clamped > 0.01) {
        cr.setSourceRGBA(colorRgb[0], colorRgb[1], colorRgb[2], 0.96);
        cr.arc(cx, cy, r, startAngle, startAngle + clamped * Math.PI * 2);
        cr.stroke();
    }
    cr.restore();
}
