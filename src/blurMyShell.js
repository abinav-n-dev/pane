import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const BMS_UUID = 'blur-my-shell@aunetx';
export const BMS_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell';

/**
 * Safely locates Blur my Shell's GSettings (whether installed system-wide or
 * per-user under ~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx/schemas).
 * Returns null if Blur my Shell is not installed.
 */
export function loadBlurMyShellSettings() {
    try {
        const defaultSrc = Gio.SettingsSchemaSource.get_default();
        let schema = defaultSrc?.lookup(BMS_SCHEMA, true) ?? null;

        if (!schema) {
            const localSchemaDir = GLib.build_filenamev([
                GLib.get_user_data_dir(),
                'gnome-shell',
                'extensions',
                BMS_UUID,
                'schemas',
            ]);
            if (GLib.file_test(GLib.build_filenamev([localSchemaDir, 'gschemas.compiled']), GLib.FileTest.EXISTS)) {
                const localSrc = Gio.SettingsSchemaSource.new_from_directory(localSchemaDir, defaultSrc, false);
                schema = localSrc.lookup(BMS_SCHEMA, true);
            }
        }

        if (!schema)
            return null;
        return new Gio.Settings({ settings_schema: schema });
    } catch (_e) {
        return null;
    }
}

export class BlurMyShellBridge {
    constructor(onChange) {
        this._onChange = onChange;
        this._settings = loadBlurMyShellSettings();
        this._signals = [];
        this._connect();
    }

    get available() {
        return Boolean(this._settings);
    }

    get sigma() {
        if (!this._settings)
            return null;
        try {
            return Math.max(0, Math.min(60, Math.round(this._settings.get_int('sigma'))));
        } catch (_e) {
            return null;
        }
    }

    get brightness() {
        if (!this._settings)
            return null;
        try {
            const b = this._settings.get_double('brightness');
            return Number.isFinite(b) ? Math.max(0.4, Math.min(1.4, b)) : null;
        } catch (_e) {
            return null;
        }
    }

    _connect() {
        if (!this._settings)
            return;
        for (const key of ['sigma', 'brightness']) {
            try {
                const id = this._settings.connect(`changed::${key}`, () => {
                    this._onChange?.({
                        sigma: this.sigma,
                        brightness: this.brightness,
                    });
                });
                this._signals.push(id);
            } catch (_e) {
                // Ignore if key unavailable in older/newer BMS versions
            }
        }
    }

    destroy() {
        if (this._settings) {
            for (const id of this._signals) {
                try {
                    this._settings.disconnect(id);
                } catch (_e) {
                    // Ignore
                }
            }
        }
        this._signals = [];
        this._settings = null;
        this._onChange = null;
    }
}
