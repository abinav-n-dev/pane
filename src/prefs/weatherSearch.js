import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Soup from 'gi://Soup?version=3.0';

/**
 * Reads saved locations from GNOME Weather (`org.gnome.Weather` GSettings), if installed.
 * GWeather stores coordinates in radians.
 */
export function getGnomeWeatherLocations() {
    try {
        const source = Gio.SettingsSchemaSource.get_default();
        if (!source || !source.lookup('org.gnome.Weather', true))
            return [];
        const weatherSettings = new Gio.Settings({ schema_id: 'org.gnome.Weather' });
        const variant = weatherSettings.get_value('locations');
        const count = variant.n_children();
        const locations = [];

        for (let i = 0; i < count; i++) {
            try {
                // Variant format: (u, (s, s, b, [(d, d)], [(d, d)])) wrapped inside nested variants
                const outer = variant.get_child_value(i).get_variant();
                const inner = outer.get_child_value(1).get_variant();
                const name = inner.get_child_value(0).get_string()[0];
                const coordsArr = inner.get_child_value(3);
                if (name && coordsArr.n_children() > 0) {
                    const pair = coordsArr.get_child_value(0);
                    const latRad = pair.get_child_value(0).get_double();
                    const lonRad = pair.get_child_value(1).get_double();
                    const latitude = (latRad * 180) / Math.PI;
                    const longitude = (lonRad * 180) / Math.PI;
                    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
                        locations.push({ name, latitude, longitude });
                    }
                }
            } catch (_e) {
                // Skip malformed entry
            }
        }
        return locations;
    } catch (_e) {
        return [];
    }
}

export function detectCurrentLocation(onResult, onError) {
    const session = new Soup.Session({ timeout: 8 });
    const msg = Soup.Message.new('GET', 'https://ipwho.is/');
    if (!msg) {
        onError?.('Could not create geolocation request');
        return;
    }
    msg.request_headers.append('User-Agent', 'Pane/1.0');
    session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
        try {
            const bytes = s.send_and_read_finish(res);
            if (msg.get_status() !== Soup.Status.OK || !bytes) {
                onError?.('Geolocation request failed');
                return;
            }
            const geo = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            if (geo && geo.success !== false && typeof geo.latitude === 'number' && typeof geo.longitude === 'number') {
                onResult({
                    name: geo.city || geo.region || 'Local',
                    latitude: geo.latitude,
                    longitude: geo.longitude,
                    timezone: geo.timezone?.id || 'local',
                    country: geo.country || '',
                    admin1: geo.region || '',
                });
            } else {
                onError?.('Location lookup unavailable');
            }
        } catch (_e) {
            onError?.('Could not detect location');
        }
    });
}

export function resolveTimezoneForCoords(latitude, longitude, onResult) {
    const session = new Soup.Session({ timeout: 8 });
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(4)}&longitude=${longitude.toFixed(4)}&current=temperature_2m&timezone=auto&forecast_days=1`;
    const msg = Soup.Message.new('GET', url);
    if (!msg) {
        onResult(null);
        return;
    }
    msg.request_headers.append('User-Agent', 'Pane/1.0');
    session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
        try {
            const bytes = s.send_and_read_finish(res);
            if (msg.get_status() !== Soup.Status.OK || !bytes) {
                onResult(null);
                return;
            }
            const data = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            onResult(data?.timezone || null);
        } catch (_e) {
            onResult(null);
        }
    });
}

export function openCitySearchDialog(parentWindow, onSelect, options = {}) {
    const dialog = new Adw.Window({
        title: options.title || 'Search City',
        transient_for: parentWindow,
        modal: true,
        default_width: 450,
        default_height: 510,
    });

    const toolbarView = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();

    const detectBtn = new Gtk.Button({
        label: 'My Location',
        icon_name: 'find-location-symbolic',
        tooltip_text: 'Detect current city & timezone via IP',
    });
    header.pack_end(detectBtn);
    toolbarView.add_top_bar(header);

    const content = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        margin_top: 12,
        margin_bottom: 12,
        margin_start: 16,
        margin_end: 16,
    });

    const searchEntry = new Gtk.SearchEntry({
        placeholder_text: 'Type any city in the world (e.g. Mumbai, Tokyo, London)…',
        hexpand: true,
    });
    content.append(searchEntry);

    const statusLabel = new Gtk.Label({
        label: 'Live search powered by Open-Meteo Geocoding API (no key required)',
        halign: Gtk.Align.START,
        css_classes: ['dim-label', 'caption'],
    });
    content.append(statusLabel);

    const scrolled = new Gtk.ScrolledWindow({
        vexpand: true,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
    });
    const scrollBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
    });
    const listBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
    });
    scrollBox.append(listBox);

    // Also show saved cities from GNOME Weather app (if any!)
    const gwLocs = getGnomeWeatherLocations();
    if (gwLocs.length > 0) {
        const gwLabel = new Gtk.Label({
            label: 'From GNOME Weather App',
            halign: Gtk.Align.START,
            css_classes: ['heading'],
            margin_top: 4,
        });
        const gwList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
        });
        for (const loc of gwLocs) {
            const row = new Adw.ActionRow({
                title: loc.name,
                subtitle: `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)} · Tap to import`,
                activatable: true,
            });
            row.add_prefix(new Gtk.Image({ icon_name: 'weather-clear-symbolic' }));
            row.add_suffix(new Gtk.Image({ icon_name: 'go-next-symbolic' }));
            row.connect('activated', () => {
                statusLabel.set_text(`Resolving timezone for ${loc.name}…`);
                row.set_sensitive(false);
                resolveTimezoneForCoords(loc.latitude, loc.longitude, tz => {
                    onSelect({
                        name: loc.name,
                        latitude: loc.latitude,
                        longitude: loc.longitude,
                        timezone: tz || 'local',
                    });
                    dialog.close();
                });
            });
            gwList.append(row);
        }
        scrollBox.append(gwLabel);
        scrollBox.append(gwList);
    }

    scrolled.set_child(scrollBox);
    content.append(scrolled);

    toolbarView.set_content(content);
    dialog.set_content(toolbarView);

    const session = new Soup.Session({ timeout: 8 });
    let cancellable = new Gio.Cancellable();
    let debounceId = 0;

    const clearList = () => {
        let child = listBox.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            listBox.remove(child);
            child = next;
        }
    };

    detectBtn.connect('clicked', () => {
        detectBtn.set_sensitive(false);
        statusLabel.set_text('Detecting your current city & timezone…');
        detectCurrentLocation(
            picked => {
                onSelect(picked);
                dialog.close();
            },
            err => {
                detectBtn.set_sensitive(true);
                statusLabel.set_text(err);
            }
        );
    });

    const runSearch = query => {
        cancellable.cancel();
        cancellable = new Gio.Cancellable();
        clearList();

        if (!query || query.length < 2) {
            statusLabel.set_text('Type at least 2 characters to search…');
            return;
        }

        statusLabel.set_text('Searching…');
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=12&language=en&format=json`;
        const msg = Soup.Message.new('GET', url);
        if (!msg) {
            statusLabel.set_text('Invalid query');
            return;
        }

        session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK || !bytes) {
                    statusLabel.set_text('Search failed — check connection');
                    return;
                }
                const data = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                const results = data?.results || [];
                clearList();

                if (results.length === 0) {
                    statusLabel.set_text('No matching cities found');
                    return;
                }
                statusLabel.set_text(`${results.length} location(s) found — click to select`);

                for (const r of results) {
                    const subtitleParts = [];
                    if (r.admin1) subtitleParts.push(r.admin1);
                    if (r.country) subtitleParts.push(r.country);
                    if (r.timezone) subtitleParts.push(r.timezone);
                    else subtitleParts.push(`${r.latitude.toFixed(2)}, ${r.longitude.toFixed(2)}`);

                    const row = new Adw.ActionRow({
                        title: r.name,
                        subtitle: subtitleParts.join(' · '),
                        activatable: true,
                    });
                    row.add_suffix(new Gtk.Image({ icon_name: 'go-next-symbolic' }));
                    row.connect('activated', () => {
                        onSelect({
                            name: r.name,
                            latitude: r.latitude,
                            longitude: r.longitude,
                            timezone: r.timezone || 'UTC',
                            admin1: r.admin1 || '',
                            country: r.country || '',
                        });
                        dialog.close();
                    });
                    listBox.append(row);
                }
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    statusLabel.set_text('Could not search cities');
            }
        });
    };

    searchEntry.connect('search-changed', () => {
        if (debounceId) {
            GLib.source_remove(debounceId);
            debounceId = 0;
        }
        const q = searchEntry.get_text().trim();
        debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            debounceId = 0;
            runSearch(q);
            return GLib.SOURCE_REMOVE;
        });
    });

    dialog.connect('close-request', () => {
        if (debounceId) {
            GLib.source_remove(debounceId);
            debounceId = 0;
        }
        cancellable.cancel();
        session.abort();
        return false;
    });

    dialog.present();
    searchEntry.grab_focus();
}
