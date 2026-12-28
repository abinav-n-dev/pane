import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { BMS_SCHEMA, loadBlurMyShellSettings } from './src/blurMyShell.js';
import { WORLD_TIMEZONES } from './src/prefs/timezones.js';
import {
    detectCurrentLocation,
    getGnomeWeatherLocations,
    openCitySearchDialog,
    resolveTimezoneForCoords,
} from './src/prefs/weatherSearch.js';

const DesktopAppInfo = GioUnix?.DesktopAppInfo ?? Gio.DesktopAppInfo;

const GLASS_PRESETS = [
    { id: 'liquid', label: 'Liquid Glass (Follows System Light/Dark)' },
    { id: 'auto-paper', label: 'Paper (Follows System Light/Dark)' },
    { id: 'white-paper', label: 'White Paper' },
    { id: 'dark-paper', label: 'Dark Paper' },
    { id: 'transparent', label: 'Transparent (Follows System Light/Dark)' },
    { id: 'frosted', label: 'Frosted (Follows System Light/Dark)' },
    { id: 'smoked', label: 'Smoked Dark' },
    { id: 'tint', label: 'Custom Tint (Follows System Light/Dark)' },
];

const NOTE_ICONS = [
    { id: 'smile', label: 'Smile Face' },
    { id: 'check', label: 'Checkmark' },
    { id: 'star', label: 'Star' },
    { id: 'pin', label: 'Pin' },
    { id: 'heart', label: 'Heart' },
    { id: 'spark', label: 'Sparkle' },
];

function rgbaToHex(rgba) {
    const c = v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${c(rgba.red)}${c(rgba.green)}${c(rgba.blue)}`;
}

function makeColorRow(title, subtitle, settings, key) {
    const row = new Adw.ActionRow({ title, subtitle });
    const rgba = new Gdk.RGBA();
    if (!rgba.parse(settings.get_string(key)))
        rgba.parse('#9ab8ff');

    const btn = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({ with_alpha: false }),
        rgba,
        valign: Gtk.Align.CENTER,
    });
    btn.connect('notify::rgba', () => {
        settings.set_string(key, rgbaToHex(btn.get_rgba()));
    });
    row.add_suffix(btn);
    row.activatable_widget = btn;
    return row;
}

function makeScaleRow(title, subtitle, settings, key, min, max, step, digits = 2) {
    const row = new Adw.ActionRow({ title, subtitle });
    const isInt = digits === 0;
    const adj = new Gtk.Adjustment({
        value: isInt ? settings.get_int(key) : settings.get_double(key),
        lower: min,
        upper: max,
        step_increment: step,
        page_increment: step * 5,
    });
    const scale = new Gtk.Scale({
        adjustment: adj,
        hexpand: false,
        width_request: 170,
        draw_value: true,
        digits,
        value_pos: Gtk.PositionType.RIGHT,
        valign: Gtk.Align.CENTER,
    });
    adj.connect('value-changed', () => {
        if (isInt)
            settings.set_int(key, Math.round(adj.get_value()));
        else
            settings.set_double(key, adj.get_value());
    });
    row.add_suffix(scale);
    return row;
}

export default class PanePrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(640, 680);
        window.set_title('Pane Settings');

        const settings = this.getSettings();

        window.add(this._buildStylePage(settings));
        window.add(this._buildWidgetsPage(settings));
        window.add(this._buildClockWeatherPage(settings, window));
        window.add(this._buildNotesPage(settings));
    }

    _buildStylePage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Style & Layout',
            icon_name: 'preferences-desktop-appearance-symbolic',
        });

        // Clean, beginner-friendly Appearance group
        const glassGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
            description: 'Pick a style. Auto styles switch immediately when you change GNOME Light/Dark mode.',
        });

        const presetModel = new Gtk.StringList();
        for (const p of GLASS_PRESETS) presetModel.append(p.label);
        const presetRow = new Adw.ComboRow({
            title: 'Widget Style',
            model: presetModel,
        });
        const syncPresetSelection = () => {
            const rp = settings.get_string('glass-preset');
            const ep = rp === 'auto' ? 'liquid' : rp;
            const idx = Math.max(0, GLASS_PRESETS.findIndex(p => p.id === ep));
            if (presetRow.get_selected() !== idx)
                presetRow.set_selected(idx);
        };
        syncPresetSelection();
        presetRow.connect('notify::selected', () => {
            const p = GLASS_PRESETS[presetRow.get_selected()];
            if (p) settings.set_string('glass-preset', p.id);
        });
        const presetChangedId = settings.connect('changed::glass-preset', syncPresetSelection);
        presetRow.connect('destroy', () => {
            try { settings.disconnect(presetChangedId); } catch (_e) {}
        });
        glassGroup.add(presetRow);

        glassGroup.add(makeScaleRow('Widget Size', 'Make all widgets slightly smaller or larger', settings, 'widget-scale', 0.75, 1.4, 0.05, 2));

        const shadowRow = new Adw.SwitchRow({
            title: 'Soft Drop Shadow',
            subtitle: 'Add subtle depth behind each widget',
        });
        settings.bind('enable-shadow', shadowRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        glassGroup.add(shadowRow);

        // Tuck technical optics sliders neatly into an expander so the UI stays simple
        const advanced = new Adw.ExpanderRow({
            title: 'Fine-Tune Glass',
            subtitle: 'Blur, tint, corner roundness, and edge glow',
        });

        const bmsSettings = loadBlurMyShellSettings();
        const bmsRow = new Adw.SwitchRow({
            title: 'Match Blur my Shell',
            subtitle: bmsSettings
                ? `Detected (${BMS_SCHEMA}) · currently sigma ${bmsSettings.get_int('sigma')}`
                : 'Install Blur my Shell to sync blur strength automatically',
            sensitive: Boolean(bmsSettings),
        });
        settings.bind('sync-blur-my-shell', bmsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        advanced.add_row(bmsRow);

        advanced.add_row(makeScaleRow('Backdrop Blur', 'Blur strength behind glass cards', settings, 'blur-radius', 0, 60, 1, 0));
        advanced.add_row(makeScaleRow('Tint Opacity', 'How solid the glass tint looks', settings, 'glass-opacity', 0.02, 0.75, 0.02, 2));
        advanced.add_row(makeColorRow('Custom Tint Color', 'Used with the Custom Tint style', settings, 'glass-tint-color'));
        advanced.add_row(makeScaleRow('Edge Refraction', 'Subtle lens bend around card edges', settings, 'refraction-strength', 0, 1, 0.05, 2));
        advanced.add_row(makeScaleRow('Edge Highlight', 'Light catch along the glass border', settings, 'specular-intensity', 0, 1, 0.05, 2));
        advanced.add_row(makeScaleRow('Color Vibrance', 'Boost wallpaper color coming through glass', settings, 'saturation-boost', 0.8, 2.0, 0.04, 2));
        advanced.add_row(makeScaleRow('Corner Roundness', 'Radius in pixels', settings, 'corner-radius', 10, 36, 1, 0));
        glassGroup.add(advanced);

        page.add(glassGroup);

        // Simple Layout group
        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Arrange Widgets',
            description: 'Drag any widget right on your desktop. Dropping near another card snaps cleanly into place.',
        });

        const adjustRow = new Adw.ActionRow({
            title: 'Arrange Mode',
            subtitle: 'Shows a subtle dot grid and quick buttons on your desktop',
        });
        const adjustBtn = new Gtk.Button({
            label: settings.get_boolean('adjust-mode') ? 'Done' : 'Arrange…',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        const syncAdjustBtn = () => {
            adjustBtn.set_label(settings.get_boolean('adjust-mode') ? 'Done' : 'Arrange…');
        };
        adjustBtn.connect('clicked', () => {
            settings.set_boolean('adjust-mode', !settings.get_boolean('adjust-mode'));
            syncAdjustBtn();
        });
        const adjustChangedId = settings.connect('changed::adjust-mode', syncAdjustBtn);
        adjustBtn.connect('destroy', () => {
            try { settings.disconnect(adjustChangedId); } catch (_e) {}
        });
        adjustRow.add_suffix(adjustBtn);
        layoutGroup.add(adjustRow);

        const tidyRow = new Adw.ActionRow({
            title: 'Tidy Up Widgets',
            subtitle: 'Line everything up cleanly with equal spacing',
        });
        const tidyBtn = new Gtk.Button({
            label: 'Tidy Up',
            valign: Gtk.Align.CENTER,
        });
        tidyBtn.connect('clicked', () => {
            settings.set_int('auto-space-nonce', settings.get_int('auto-space-nonce') + 1);
        });
        tidyRow.add_suffix(tidyBtn);
        layoutGroup.add(tidyRow);

        const lockRow = new Adw.SwitchRow({
            title: 'Lock Positions',
            subtitle: 'Keep widgets from moving when you click them',
        });
        settings.bind('positions-locked', lockRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        layoutGroup.add(lockRow);

        const snapRow = new Adw.SwitchRow({
            title: 'Snap to Edges & Spacing',
            subtitle: 'Show gentle alignment guides while dragging',
        });
        settings.bind('snap-to-grid', snapRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        layoutGroup.add(snapRow);

        const overviewRow = new Adw.SwitchRow({
            title: 'Show in Overview',
            subtitle: 'Keep widgets visible when opening Activities',
        });
        settings.bind('show-in-overview', overviewRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        layoutGroup.add(overviewRow);

        const layoutAdv = new Adw.ExpanderRow({
            title: 'Layout Options',
            subtitle: 'Spacing gap, snap feel, monitor, and reset',
        });
        layoutAdv.add_row(makeScaleRow('Spacing Gap (px)', 'Space between neatly aligned widgets', settings, 'grid-gap', 6, 36, 1, 0));
        layoutAdv.add_row(makeScaleRow('Snap Range (px)', 'Distance before a card previews a snap slot', settings, 'snap-distance', 6, 32, 1, 0));

        const monRow = new Adw.SpinRow({
            title: 'Display',
            subtitle: 'Monitor index (0 = primary)',
            adjustment: new Gtk.Adjustment({
                value: settings.get_int('monitor-index'),
                lower: 0,
                upper: 8,
                step_increment: 1,
            }),
        });
        settings.bind('monitor-index', monRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        layoutAdv.add_row(monRow);

        const resetRow = new Adw.ActionRow({
            title: 'Reset Default Layout',
            subtitle: 'Put all visible widgets back in the starter grid',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetBtn.connect('clicked', () => {
            settings.set_int('layout-reset-nonce', settings.get_int('layout-reset-nonce') + 1);
        });
        resetRow.add_suffix(resetBtn);
        layoutAdv.add_row(resetRow);
        layoutGroup.add(layoutAdv);

        page.add(layoutGroup);
        return page;
    }

    _buildWidgetsPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Widgets',
            icon_name: 'view-grid-symbolic',
        });

        const toggleGroup = new Adw.PreferencesGroup({
            title: 'Active Widgets',
            description: 'Turn widgets on or off. New widgets pick an open spot automatically, and removing one closes the gap.',
        });

        const toggles = [
            ['show-calendar', 'Calendar', 'Monthly calendar with today highlight'],
            ['show-world-clock', 'World Clock', 'Four analog dials with day/night faces'],
            ['show-weather', 'Weather', 'Current conditions & 6-hour forecast'],
            ['show-media', 'Now Playing', 'Album art, progress bar & playback controls'],
            ['show-notes', 'Quick Note', 'Short note or interactive checklist'],
            ['show-vitals', 'System Vitals', 'Live CPU, RAM, Disk & Battery rings'],
            ['show-spotlight', 'Quick Search', 'Desktop app search bar'],
        ];

        for (const [key, title, subtitle] of toggles) {
            const row = new Adw.SwitchRow({ title, subtitle });
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            toggleGroup.add(row);
        }
        page.add(toggleGroup);

        const calGroup = new Adw.PreferencesGroup({ title: 'Calendar' });
        const weekModel = new Gtk.StringList();
        weekModel.append('Sunday');
        weekModel.append('Monday');
        const weekRow = new Adw.ComboRow({
            title: 'Week Starts On',
            model: weekModel,
            selected: settings.get_int('calendar-week-start'),
        });
        weekRow.connect('notify::selected', () => {
            settings.set_int('calendar-week-start', weekRow.get_selected());
        });
        calGroup.add(weekRow);

        const yearRow = new Adw.SwitchRow({
            title: 'Show Year in Header',
        });
        settings.bind('calendar-show-year', yearRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        calGroup.add(yearRow);
        page.add(calGroup);

        const miscGroup = new Adw.PreferencesGroup({ title: 'Media & Vitals' });
        const progRow = new Adw.SwitchRow({
            title: 'Show Playback Progress Bar',
        });
        settings.bind('media-show-progress', progRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        miscGroup.add(progRow);

        const hideIdleRow = new Adw.SwitchRow({
            title: 'Hide Now Playing When Idle',
            subtitle: 'Hide automatically when nothing is playing',
        });
        settings.bind('media-hide-when-idle', hideIdleRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        miscGroup.add(hideIdleRow);

        const vitalsRow = new Adw.SpinRow({
            title: 'Vitals Refresh (seconds)',
            adjustment: new Gtk.Adjustment({
                value: settings.get_int('vitals-interval'),
                lower: 1,
                upper: 30,
                step_increment: 1,
            }),
        });
        settings.bind('vitals-interval', vitalsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        miscGroup.add(vitalsRow);

        page.add(miscGroup);
        return page;
    }

    _buildClockWeatherPage(settings, window) {
        const page = new Adw.PreferencesPage({
            title: 'Clock & Weather',
            icon_name: 'preferences-system-time-symbolic',
        });

        const clockGroup = new Adw.PreferencesGroup({
            title: 'World Clock',
            description: 'Pick up to four cities from around the world.',
        });

        const secRow = new Adw.SwitchRow({
            title: 'Show Second Hand',
        });
        settings.bind('clock-show-seconds', secRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        clockGroup.add(secRow);

        clockGroup.add(makeColorRow('Second Hand Color', 'Accent color for the sweeping hand', settings, 'clock-accent-color'));

        const linkWeatherRow = new Adw.SwitchRow({
            title: 'Link Clock 1 to Weather City',
            subtitle: 'Keep the first dial synced with your weather location',
        });
        settings.bind('clock-link-weather', linkWeatherRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        clockGroup.add(linkWeatherRow);

        let cities;
        try {
            cities = JSON.parse(settings.get_string('clock-cities'));
        } catch (_e) {
            cities = [];
        }
        while (cities.length < 4)
            cities.push({ label: 'Local', tz: 'local' });

        const saveCities = () => {
            settings.set_string('clock-cities', JSON.stringify(cities.slice(0, 4)));
        };

        const tzModel = new Gtk.StringList();
        for (const t of WORLD_TIMEZONES)
            tzModel.append(`${t.label} (${t.tz})`);

        const clockSlotSetters = [];

        for (let i = 0; i < 4; i++) {
            const exp = new Adw.ExpanderRow({
                title: `Clock ${i + 1}: ${cities[i].label}`,
                subtitle: cities[i].tz,
            });

            let updating = false;
            const searchSlotRow = new Adw.ActionRow({
                title: 'Search City',
                subtitle: 'Uses Open-Meteo geocoding with automatic timezone',
            });
            const searchSlotBtn = new Gtk.Button({
                label: 'Search…',
                valign: Gtk.Align.CENTER,
                css_classes: ['suggested-action'],
            });
            const useWeatherBtn = new Gtk.Button({
                icon_name: 'weather-clear-symbolic',
                tooltip_text: 'Use Weather widget city',
                valign: Gtk.Align.CENTER,
            });
            searchSlotRow.add_suffix(useWeatherBtn);
            searchSlotRow.add_suffix(searchSlotBtn);

            const presetPick = new Adw.ComboRow({
                title: 'Quick Pick',
                model: tzModel,
            });
            const foundIdx = WORLD_TIMEZONES.findIndex(t => t.tz === cities[i].tz && t.label === cities[i].label);
            if (foundIdx >= 0) presetPick.set_selected(foundIdx);

            const labelEntry = new Adw.EntryRow({
                title: 'Label',
                text: cities[i].label,
            });
            const tzEntry = new Adw.EntryRow({
                title: 'IANA Timezone',
                text: cities[i].tz,
            });

            const applySlot = (label, tz) => {
                updating = true;
                cities[i] = { label, tz };
                labelEntry.set_text(label);
                tzEntry.set_text(tz);
                exp.set_title(`Clock ${i + 1}: ${label}`);
                exp.set_subtitle(tz);
                saveCities();
                updating = false;
            };
            clockSlotSetters.push(applySlot);

            searchSlotBtn.connect('clicked', () => {
                openCitySearchDialog(window, picked => {
                    applySlot(picked.name, picked.timezone || 'UTC');
                }, { title: `Search City for Clock ${i + 1}` });
            });

            useWeatherBtn.connect('clicked', () => {
                const wCity = settings.get_string('weather-city') || 'Local';
                const wTz = settings.get_string('weather-timezone') || 'local';
                applySlot(wCity, wTz);
            });

            presetPick.connect('notify::selected', () => {
                if (updating) return;
                const picked = WORLD_TIMEZONES[presetPick.get_selected()];
                if (!picked) return;
                applySlot(picked.label, picked.tz);
            });

            labelEntry.connect('changed', () => {
                if (updating) return;
                const v = labelEntry.get_text().trim() || 'City';
                cities[i].label = v;
                exp.set_title(`Clock ${i + 1}: ${v}`);
                saveCities();
            });

            tzEntry.connect('changed', () => {
                if (updating) return;
                const v = tzEntry.get_text().trim() || 'UTC';
                cities[i].tz = v;
                exp.set_subtitle(v);
                saveCities();
            });

            exp.add_row(searchSlotRow);
            exp.add_row(presetPick);
            exp.add_row(labelEntry);
            exp.add_row(tzEntry);
            clockGroup.add(exp);
        }

        page.add(clockGroup);

        const weatherGroup = new Adw.PreferencesGroup({
            title: 'Weather',
            description: 'Powered by Open-Meteo (no API key needed).',
        });

        const autoLocRow = new Adw.SwitchRow({
            title: 'Automatic Location',
            subtitle: 'Detect your city automatically via IP',
        });
        settings.bind('weather-auto-location', autoLocRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        weatherGroup.add(autoLocRow);

        const formatWeatherSub = () =>
            `${settings.get_string('weather-city')} · ${settings.get_string('weather-timezone')}`;

        const cityRow = new Adw.ActionRow({
            title: 'City',
            subtitle: formatWeatherSub(),
        });

        const applyWeatherLocation = picked => {
            const tz = picked.timezone || settings.get_string('weather-timezone') || 'local';
            settings.set_string('weather-city', picked.name);
            settings.set_double('weather-latitude', picked.latitude);
            settings.set_double('weather-longitude', picked.longitude);
            settings.set_string('weather-timezone', tz);
            settings.set_boolean('weather-auto-location', false);
            cityRow.set_subtitle(formatWeatherSub());
            if (settings.get_boolean('clock-link-weather'))
                clockSlotSetters[0]?.(picked.name, tz);
        };

        const detectWeatherBtn = new Gtk.Button({
            icon_name: 'find-location-symbolic',
            tooltip_text: 'Detect current city',
            valign: Gtk.Align.CENTER,
        });
        detectWeatherBtn.connect('clicked', () => {
            detectWeatherBtn.set_sensitive(false);
            cityRow.set_subtitle('Detecting location…');
            detectCurrentLocation(
                picked => {
                    detectWeatherBtn.set_sensitive(true);
                    applyWeatherLocation(picked);
                },
                err => {
                    detectWeatherBtn.set_sensitive(true);
                    cityRow.set_subtitle(err);
                }
            );
        });

        const searchBtn = new Gtk.Button({
            label: 'Search…',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        searchBtn.connect('clicked', () => {
            openCitySearchDialog(window, applyWeatherLocation, { title: 'Search Weather City' });
        });
        cityRow.add_suffix(detectWeatherBtn);
        cityRow.add_suffix(searchBtn);
        weatherGroup.add(cityRow);

        const gwLocs = getGnomeWeatherLocations();
        if (gwLocs.length > 0) {
            const gwModel = new Gtk.StringList();
            for (const loc of gwLocs) gwModel.append(loc.name);
            const gwRow = new Adw.ComboRow({
                title: 'Import from GNOME Weather',
                subtitle: `${gwLocs.length} saved location(s)`,
                model: gwModel,
            });
            const gwApplyBtn = new Gtk.Button({
                label: 'Use',
                valign: Gtk.Align.CENTER,
            });
            gwApplyBtn.connect('clicked', () => {
                const loc = gwLocs[gwRow.get_selected()];
                if (!loc) return;
                gwApplyBtn.set_sensitive(false);
                resolveTimezoneForCoords(loc.latitude, loc.longitude, tz => {
                    gwApplyBtn.set_sensitive(true);
                    applyWeatherLocation({
                        name: loc.name,
                        latitude: loc.latitude,
                        longitude: loc.longitude,
                        timezone: tz || 'local',
                    });
                });
            });
            gwRow.add_suffix(gwApplyBtn);
            weatherGroup.add(gwRow);
        }

        const weatherApp = DesktopAppInfo.new('org.gnome.Weather.desktop');
        if (weatherApp) {
            const openAppRow = new Adw.ActionRow({
                title: 'Open GNOME Weather',
            });
            const openBtn = new Gtk.Button({
                label: 'Open',
                valign: Gtk.Align.CENTER,
            });
            openBtn.connect('clicked', () => {
                try {
                    weatherApp.launch([], null);
                } catch (_e) {
                    // Ignore
                }
            });
            openAppRow.add_suffix(openBtn);
            weatherGroup.add(openAppRow);
        }

        const unitModel = new Gtk.StringList();
        unitModel.append('Fahrenheit (°F)');
        unitModel.append('Celsius (°C)');
        const unitRow = new Adw.ComboRow({
            title: 'Temperature Unit',
            model: unitModel,
            selected: settings.get_string('weather-unit') === 'celsius' ? 1 : 0,
        });
        unitRow.connect('notify::selected', () => {
            settings.set_string('weather-unit', unitRow.get_selected() === 1 ? 'celsius' : 'fahrenheit');
        });
        weatherGroup.add(unitRow);

        const intervalRow = new Adw.SpinRow({
            title: 'Refresh Interval (minutes)',
            adjustment: new Gtk.Adjustment({
                value: settings.get_int('weather-refresh-minutes'),
                lower: 5,
                upper: 180,
                step_increment: 5,
            }),
        });
        settings.bind('weather-refresh-minutes', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        weatherGroup.add(intervalRow);

        const refreshRow = new Adw.ActionRow({
            title: 'Update Forecast Now',
        });
        const refreshBtn = new Gtk.Button({
            label: 'Refresh',
            valign: Gtk.Align.CENTER,
        });
        refreshBtn.connect('clicked', () => {
            settings.set_int('weather-refresh-nonce', settings.get_int('weather-refresh-nonce') + 1);
        });
        refreshRow.add_suffix(refreshBtn);
        weatherGroup.add(refreshRow);

        page.add(weatherGroup);
        return page;
    }

    _buildNotesPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Notes',
            icon_name: 'document-edit-symbolic',
        });

        const generalGroup = new Adw.PreferencesGroup({
            title: 'Quick Note',
            description: 'Click the note text right on the desktop to edit it inline.',
        });

        const modeModel = new Gtk.StringList();
        modeModel.append('Single Note');
        modeModel.append('Checklist');
        const modeRow = new Adw.ComboRow({
            title: 'Mode',
            model: modeModel,
            selected: settings.get_string('notes-mode') === 'checklist' ? 1 : 0,
        });
        modeRow.connect('notify::selected', () => {
            settings.set_string('notes-mode', modeRow.get_selected() === 1 ? 'checklist' : 'note');
        });
        generalGroup.add(modeRow);

        const iconModel = new Gtk.StringList();
        for (const ic of NOTE_ICONS) iconModel.append(ic.label);
        const iconRow = new Adw.ComboRow({
            title: 'Badge Icon',
            model: iconModel,
            selected: Math.max(0, NOTE_ICONS.findIndex(ic => ic.id === settings.get_string('notes-icon'))),
        });
        iconRow.connect('notify::selected', () => {
            const ic = NOTE_ICONS[iconRow.get_selected()];
            if (ic) settings.set_string('notes-icon', ic.id);
        });
        generalGroup.add(iconRow);

        const textRow = new Adw.EntryRow({
            title: 'Note Text',
            text: settings.get_string('notes-text'),
        });
        textRow.connect('changed', () => {
            settings.set_string('notes-text', textRow.get_text());
        });
        generalGroup.add(textRow);

        page.add(generalGroup);

        const checkGroup = new Adw.PreferencesGroup({
            title: 'Checklist Items',
            description: 'Up to 5 items are shown on the desktop card.',
        });
        const listBoxGroup = new Adw.PreferencesGroup();

        const loadItems = () => {
            try {
                const arr = JSON.parse(settings.get_string('notes-checklist'));
                return Array.isArray(arr) ? arr : [];
            } catch (_e) {
                return [];
            }
        };

        const itemRows = [];
        const rebuildChecklist = () => {
            for (const r of itemRows)
                listBoxGroup.remove(r);
            itemRows.length = 0;

            const items = loadItems();
            items.forEach((it, idx) => {
                const row = new Adw.ActionRow({
                    title: it.text || 'Item',
                });
                const check = new Gtk.CheckButton({
                    active: Boolean(it.done),
                    valign: Gtk.Align.CENTER,
                });
                check.connect('toggled', () => {
                    const updated = loadItems();
                    if (updated[idx]) {
                        updated[idx].done = check.get_active();
                        settings.set_string('notes-checklist', JSON.stringify(updated));
                    }
                });
                row.add_prefix(check);

                const delBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                delBtn.connect('clicked', () => {
                    const updated = loadItems().filter((_, i) => i !== idx);
                    settings.set_string('notes-checklist', JSON.stringify(updated));
                    rebuildChecklist();
                });
                row.add_suffix(delBtn);

                itemRows.push(row);
                listBoxGroup.add(row);
            });
        };

        const addEntry = new Adw.EntryRow({
            title: 'Add item…',
            show_apply_button: true,
        });
        const doAdd = () => {
            const val = addEntry.get_text().trim();
            if (!val) return;
            const updated = loadItems();
            updated.push({ text: val, done: false });
            settings.set_string('notes-checklist', JSON.stringify(updated.slice(0, 10)));
            addEntry.set_text('');
            rebuildChecklist();
        };
        addEntry.connect('apply', doAdd);
        addEntry.connect('entry-activated', doAdd);
        checkGroup.add(addEntry);

        page.add(checkGroup);
        page.add(listBoxGroup);
        rebuildChecklist();

        return page;
    }
}
