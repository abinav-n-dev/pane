import Gio from 'gi://Gio';

let _ifaceSettings = null;
let _prefersDarkCache = null;

function _getInterfaceSettings() {
    try {
        if (!_ifaceSettings)
            _ifaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        return _ifaceSettings;
    } catch (_e) {
        return null;
    }
}

export function hexToRgbNorm(hex, fallback = [0.60, 0.72, 1.0]) {
    if (typeof hex !== 'string')
        return fallback;
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3) {
        const r = parseInt(clean[0] + clean[0], 16);
        const g = parseInt(clean[1] + clean[1], 16);
        const b = parseInt(clean[2] + clean[2], 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b))
            return [r / 255, g / 255, b / 255];
    } else if (clean.length >= 6) {
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b))
            return [r / 255, g / 255, b / 255];
    }
    return fallback;
}

export function setSystemPrefersDarkOverride(value) {
    _prefersDarkCache = (typeof value === 'boolean') ? value : null;
}

/**
 * Reads GNOME's live Light / Dark preference accurately.
 * On GNOME 42+, toggling Settings -> Appearance -> Light sets color-scheme to
 * 'default' (NOT 'prefer-light'), while custom GTK themes (like WhiteSur-Dark)
 * stay set to their dark name. Never fall back to gtk-theme when color-scheme
 * exists on the schema, or Light mode would get stuck on Dark!
 */
export function readSystemPrefersDark(ifaceSettings = null) {
    try {
        const iface = ifaceSettings ?? _getInterfaceSettings();
        if (!iface)
            return false;
        const schema = iface.settings_schema;
        if (!schema || schema.has_key('color-scheme')) {
            const scheme = iface.get_string('color-scheme');
            return scheme === 'prefer-dark';
        }
        const gtkTheme = (iface.get_string('gtk-theme') || '').toLowerCase();
        return gtkTheme.includes('-dark') || gtkTheme.endsWith('dark');
    } catch (_e) {
        return false;
    }
}

export function getSystemPrefersDark(ifaceSettings = null) {
    if (ifaceSettings)
        return readSystemPrefersDark(ifaceSettings);
    if (_prefersDarkCache !== null)
        return _prefersDarkCache;
    return readSystemPrefersDark(null);
}

/**
 * Resolves rendering parameters for the active preset & live system appearance.
 * Presets:
 *   - 'liquid'      (Liquid Glass — follows system Light/Dark)
 *   - 'auto-paper'  (Paper — follows system Light/Dark)
 *   - 'white-paper' (Always White Paper)
 *   - 'dark-paper'  (Always Dark Paper)
 *   - 'transparent' (Clear Transparent — follows system Light/Dark)
 *   - 'frosted'     (Frosted Glass — follows system Light/Dark)
 *   - 'smoked'      (Smoked Dark Glass)
 *   - 'tint'        (Custom Tint — follows system Light/Dark)
 */
export function resolveTheme(settings, prefersDarkOverride = null) {
    const rawPreset = settings.get_string('glass-preset');
    const preset = rawPreset === 'auto' ? 'liquid' : rawPreset;
    const userOpacity = settings.get_double('glass-opacity');
    const userSpecular = settings.get_double('specular-intensity');
    const userRefraction = settings.get_double('refraction-strength');
    const userSat = settings.get_double('saturation-boost');
    const userBlur = settings.get_int('blur-radius');
    const radius = settings.get_int('corner-radius');
    const userTint = hexToRgbNorm(settings.get_string('glass-tint-color'), [0.60, 0.72, 1.0]);
    const prefersDark = prefersDarkOverride !== null ? prefersDarkOverride : getSystemPrefersDark();

    switch (preset) {
    case 'white-paper':
        return {
            preset,
            modeClass: 'pane-theme-paper',
            isPaper: true,
            isTransparent: false,
            isLight: true,
            radius,
            effectiveBlur: 0,
            refraction: 0,
            specular: userSpecular * 0.5,
            saturation: 1.0,
            tintRgb: [0.99, 0.99, 1.0],
            tintAlpha: 0.98,
            edgeShade: 0.08,
            brightness: 1.0,
            contrastGuard: 0.0,
            paperFillTop: [1.0, 1.0, 1.0, 0.98],
            paperFillBot: [0.968, 0.974, 0.986, 0.98],
            paperBorder: [0.06, 0.08, 0.14, 0.09],
        };

    case 'dark-paper':
        return {
            preset,
            modeClass: 'pane-theme-paper',
            isPaper: true,
            isTransparent: false,
            isLight: false,
            radius,
            effectiveBlur: 0,
            refraction: 0,
            specular: userSpecular * 0.55,
            saturation: 1.0,
            tintRgb: [0.11, 0.11, 0.125],
            tintAlpha: 0.95,
            edgeShade: 0.22,
            brightness: 1.0,
            contrastGuard: 0.0,
            paperFillTop: [0.155, 0.158, 0.175, 0.95],
            paperFillBot: [0.105, 0.108, 0.122, 0.96],
            paperBorder: [1.0, 1.0, 1.0, 0.13],
        };

    case 'auto-paper':
        if (prefersDark) {
            return {
                preset,
                modeClass: 'pane-theme-paper',
                isPaper: true,
                isTransparent: false,
                isLight: false,
                radius,
                effectiveBlur: 0,
                refraction: 0,
                specular: userSpecular * 0.55,
                saturation: 1.0,
                tintRgb: [0.11, 0.11, 0.125],
                tintAlpha: 0.95,
                edgeShade: 0.22,
                brightness: 1.0,
                contrastGuard: 0.0,
                paperFillTop: [0.155, 0.158, 0.175, 0.95],
                paperFillBot: [0.105, 0.108, 0.122, 0.96],
                paperBorder: [1.0, 1.0, 1.0, 0.13],
            };
        }
        return {
            preset,
            modeClass: 'pane-theme-paper',
            isPaper: true,
            isTransparent: false,
            isLight: true,
            radius,
            effectiveBlur: 0,
            refraction: 0,
            specular: userSpecular * 0.5,
            saturation: 1.0,
            tintRgb: [0.99, 0.99, 1.0],
            tintAlpha: 0.98,
            edgeShade: 0.08,
            brightness: 1.0,
            contrastGuard: 0.0,
            paperFillTop: [1.0, 1.0, 1.0, 0.98],
            paperFillBot: [0.968, 0.974, 0.986, 0.98],
            paperBorder: [0.06, 0.08, 0.14, 0.09],
        };

    case 'transparent':
        if (prefersDark) {
            return {
                preset,
                modeClass: 'pane-theme-transparent',
                isPaper: false,
                isTransparent: true,
                isLight: false,
                radius,
                effectiveBlur: userBlur > 0 ? Math.min(userBlur, 12) : 0,
                refraction: userRefraction * 0.35,
                specular: userSpecular * 0.72,
                saturation: Math.max(1.0, userSat * 0.94),
                tintRgb: [0.08, 0.10, 0.14],
                tintAlpha: Math.max(0.04, Math.min(0.18, userOpacity * 0.45)),
                edgeShade: 0.08,
                brightness: 0.98,
                contrastGuard: 0.08,
            };
        }
        return {
            preset,
            modeClass: 'pane-theme-transparent',
            isPaper: false,
            isTransparent: true,
            isLight: true,
            radius,
            effectiveBlur: userBlur > 0 ? Math.min(userBlur, 12) : 0,
            refraction: userRefraction * 0.35,
            specular: userSpecular * 0.85,
            saturation: Math.max(1.0, userSat * 0.95),
            tintRgb: [0.98, 0.99, 1.0],
            tintAlpha: Math.max(0.08, Math.min(0.28, userOpacity * 0.70 + 0.06)),
            edgeShade: 0.06,
            brightness: 1.08,
            contrastGuard: 0.12,
        };

    case 'frosted':
        if (prefersDark) {
            return {
                preset,
                modeClass: 'pane-theme-frosted',
                isPaper: false,
                isTransparent: false,
                isLight: false,
                radius,
                effectiveBlur: Math.max(userBlur, 34),
                refraction: userRefraction * 0.55,
                specular: userSpecular * 0.82,
                saturation: userSat * 1.06,
                tintRgb: [0.10, 0.12, 0.18],
                tintAlpha: Math.max(0.30, Math.min(0.68, userOpacity + 0.24)),
                edgeShade: 0.18,
                brightness: 0.92,
                contrastGuard: 0.35,
            };
        }
        return {
            preset,
            modeClass: 'pane-theme-frosted',
            isPaper: false,
            isTransparent: false,
            isLight: true,
            radius,
            effectiveBlur: Math.max(userBlur, 34),
            refraction: userRefraction * 0.55,
            specular: userSpecular * 0.92,
            saturation: userSat * 1.02,
            tintRgb: [0.96, 0.975, 1.0],
            tintAlpha: Math.max(0.46, Math.min(0.82, userOpacity + 0.36)),
            edgeShade: 0.10,
            brightness: 1.18,
            contrastGuard: 0.38,
        };

    case 'smoked':
        return {
            preset,
            modeClass: 'pane-theme-smoked',
            isPaper: false,
            isTransparent: false,
            isLight: false,
            radius,
            effectiveBlur: userBlur,
            refraction: userRefraction * 0.65,
            specular: userSpecular * 0.86,
            saturation: Math.max(1.0, userSat * 0.96),
            tintRgb: [0.06, 0.075, 0.11],
            tintAlpha: Math.max(0.34, Math.min(0.72, userOpacity + 0.28)),
            edgeShade: 0.20,
            brightness: 0.84,
            contrastGuard: 0.42,
        };

    case 'tint':
        return {
            preset,
            modeClass: 'pane-theme-tint',
            isPaper: false,
            isTransparent: false,
            isLight: !prefersDark,
            radius,
            effectiveBlur: userBlur,
            refraction: userRefraction * 0.9,
            specular: userSpecular,
            saturation: userSat,
            tintRgb: userTint,
            tintAlpha: Math.max(0.16, Math.min(0.62, userOpacity + 0.10)),
            edgeShade: 0.14,
            brightness: prefersDark ? 0.98 : 1.10,
            contrastGuard: 0.18,
        };

    case 'liquid':
    default:
        if (prefersDark) {
            return {
                preset: 'liquid',
                modeClass: 'pane-theme-liquid',
                isPaper: false,
                isTransparent: false,
                isLight: false,
                radius,
                effectiveBlur: userBlur > 0 ? userBlur : 22,
                refraction: Math.max(userRefraction, 0.45),
                specular: Math.max(userSpecular, 0.55),
                saturation: userSat,
                tintRgb: [0.80, 0.86, 0.98],
                tintAlpha: Math.max(0.08, Math.min(0.36, userOpacity)),
                edgeShade: 0.14,
                brightness: 1.04,
                contrastGuard: 0.14,
            };
        }
        return {
            preset: 'liquid',
            modeClass: 'pane-theme-liquid',
            isPaper: false,
            isTransparent: false,
            isLight: true,
            radius,
            effectiveBlur: userBlur > 0 ? userBlur : 22,
            refraction: Math.max(userRefraction, 0.45),
            specular: Math.max(userSpecular, 0.65),
            saturation: userSat * 1.03,
            tintRgb: [0.97, 0.985, 1.0],
            tintAlpha: Math.max(0.28, Math.min(0.64, userOpacity + 0.20)),
            edgeShade: 0.10,
            brightness: 1.18,
            contrastGuard: 0.22,
        };
    }
}

export function isLightThemeActive(settings) {
    return resolveTheme(settings).isLight;
}

export function isPaperThemeActive(settings) {
    return resolveTheme(settings).isPaper;
}

export function destroyThemeHelper() {
    _ifaceSettings = null;
    _prefersDarkCache = null;
}
