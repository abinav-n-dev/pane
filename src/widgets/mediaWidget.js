import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const DBUS_PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const MPRIS_ROOT_IFACE = 'org.mpris.MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

const ART_CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'pane-widgets', 'art']);

/**
 * Unwraps nested GLib.Variant values the same way GNOME Shell's mpris.js does.
 * Gio.DBus `deep_unpack()` only unwraps the outer a{sv} dictionary, leaving each
 * value wrapped in its own GLib.Variant — calling String() directly on it would
 * produce `[object variant of type "s"]`.
 */
function unpackVariant(value) {
    let cur = value;
    for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
        if (typeof cur.deepUnpack === 'function')
            cur = cur.deepUnpack();
        else if (typeof cur.deep_unpack === 'function')
            cur = cur.deep_unpack();
        else if (typeof cur.unpack === 'function')
            cur = cur.unpack();
        else
            break;
    }
    return cur;
}

function asString(value) {
    const u = unpackVariant(value);
    if (typeof u === 'string')
        return u;
    if (Array.isArray(u))
        return u.map(unpackVariant).filter(v => typeof v === 'string').join(', ');
    return '';
}

function asNumber(value) {
    const u = unpackVariant(value);
    if (typeof u === 'number' && Number.isFinite(u))
        return u;
    if (typeof u === 'bigint')
        return Number(u);
    return 0;
}

function formatDuration(microseconds) {
    if (!microseconds || microseconds <= 0)
        return '';
    const totalSec = Math.floor(microseconds / 1e6);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0)
        return `${hrs}h ${mins}m`;
    if (mins > 0)
        return `${mins}:${String(secs).padStart(2, '0')}`;
    return `0:${String(secs).padStart(2, '0')}`;
}

export function parseMprisMetadata(rawMetadata) {
    const meta = {};
    const outer = unpackVariant(rawMetadata);
    if (outer && typeof outer === 'object' && !Array.isArray(outer)) {
        for (const key in outer)
            meta[key] = unpackVariant(outer[key]);
    }

    const title = asString(meta['xesam:title']).trim();
    const rawArtist = meta['xesam:artist'];
    let artist = '';
    if (Array.isArray(rawArtist))
        artist = rawArtist.map(a => asString(a).trim()).filter(Boolean).join(', ');
    else
        artist = asString(rawArtist).trim();

    const artUrl = asString(meta['mpris:artUrl']).trim();
    const lengthUs = Math.max(0, asNumber(meta['mpris:length']));

    return { title, artist, artUrl, lengthUs };
}

export class MediaWidget {
    constructor(contentBox, settings, onVisibilityHint, card = null) {
        this._contentBox = contentBox;
        this._settings = settings;
        this._onVisibilityHint = onVisibilityHint;
        this._card = card ?? contentBox.get_parent();
        this._destroyed = false;

        this._players = new Map();
        this._activeBus = null;
        this._currentArtKey = '';
        this._positionUs = 0;
        this._lengthUs = 0;
        this._status = 'Stopped';
        this._lastFrac = 0;

        this._session = new Soup.Session({ timeout: 10 });
        this._cancellable = new Gio.Cancellable();
        this._dbusSignals = [];
        this._timerId = 0;

        this._build();
        this._initDBus();
        this._startProgressTimer();
    }

    _build() {
        this._root = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._contentBox.add_child(this._root);

        const topRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        this._root.add_child(topRow);

        this._artBtn = new St.Button({
            can_focus: false,
            style: 'background-color: transparent; padding: 0; border: none;',
            child: new St.Bin({
                style_class: 'pane-media-art',
                width: 52,
                height: 52,
                clip_to_allocation: true,
                child: new St.Icon({
                    icon_name: 'audio-x-generic-symbolic',
                    icon_size: 22,
                    style_class: 'pane-media-fallback-icon',
                }),
            }),
        });
        this._artBox = this._artBtn.child;
        this._artBtn.connect('clicked', () => this._raiseActivePlayer());
        topRow.add_child(this._artBtn);

        topRow.add_child(new St.Widget({ x_expand: true }));

        this._badgeIcon = new St.Icon({
            icon_name: 'audio-headphones-symbolic',
            icon_size: 16,
            y_align: Clutter.ActorAlign.START,
            style_class: 'pane-media-badge-icon',
        });
        topRow.add_child(this._badgeIcon);

        this._root.add_child(new St.Widget({ y_expand: true }));

        this._sourceLabel = new St.Label({
            text: 'Music',
            style_class: 'pane-media-source',
            x_align: Clutter.ActorAlign.START,
        });
        this._sourceLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._root.add_child(this._sourceLabel);

        this._titleLabel = new St.Label({
            text: 'Not Playing',
            style_class: 'pane-media-title',
            x_align: Clutter.ActorAlign.START,
        });
        this._titleLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._titleLabel.clutter_text.set_line_wrap(false);
        this._root.add_child(this._titleLabel);

        this._progressTrack = new St.Widget({
            style_class: 'pane-progress-track',
            x_expand: true,
            style: 'margin-top: 6px; margin-bottom: 8px;',
        });
        this._progressFill = new St.Widget({
            style_class: 'pane-progress-fill',
            width: 0,
            height: 3,
        });
        this._progressTrack.add_child(this._progressFill);
        this._trackWidthId = this._progressTrack.connect('notify::width', () => {
            this._updateProgressBar(this._lastFrac);
        });
        this._root.add_child(this._progressTrack);

        const ctrlRow = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        this._root.add_child(ctrlRow);

        const pillContent = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 5px;',
        });
        this._playIcon = new St.Icon({
            icon_name: 'media-playback-start-symbolic',
            icon_size: 11,
        });
        this._pillLabel = new St.Label({
            text: 'Play',
            y_align: Clutter.ActorAlign.CENTER,
        });
        pillContent.add_child(this._playIcon);
        pillContent.add_child(this._pillLabel);

        this._playBtn = new St.Button({
            style_class: 'pane-media-pill',
            can_focus: false,
            child: pillContent,
        });
        this._playBtn.connect('clicked', () => this._sendPlayerCommand('PlayPause'));
        ctrlRow.add_child(this._playBtn);

        ctrlRow.add_child(new St.Widget({ x_expand: true }));

        this._prevBtn = new St.Button({
            style_class: 'pane-media-skip-btn',
            can_focus: false,
            opacity: 0,
            child: new St.Icon({
                icon_name: 'media-skip-backward-symbolic',
                icon_size: 13,
            }),
        });
        this._prevBtn.connect('clicked', () => this._sendPlayerCommand('Previous'));
        ctrlRow.add_child(this._prevBtn);

        this._nextBtn = new St.Button({
            style_class: 'pane-media-skip-btn',
            can_focus: false,
            opacity: 0,
            child: new St.Icon({
                icon_name: 'media-skip-forward-symbolic',
                icon_size: 13,
            }),
        });
        this._nextBtn.connect('clicked', () => this._sendPlayerCommand('Next'));
        ctrlRow.add_child(this._nextBtn);

        if (this._card) {
            this._hoverId = this._card.connect('notify::hover', () => {
                const target = this._card.hover ? 255 : 0;
                this._prevBtn.ease({ opacity: target, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                this._nextBtn.ease({ opacity: target, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            });
        }

        this._syncProgressVisibility();
    }

    _syncProgressVisibility() {
        this._progressTrack.visible = this._settings.get_boolean('media-show-progress');
    }

    _initDBus() {
        const id1 = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed) return;
                const [name, _oldOwner, newOwner] = params.deep_unpack();
                if (!name || !name.startsWith(MPRIS_PREFIX)) return;
                if (newOwner)
                    this._addPlayer(name);
                else
                    this._removePlayer(name);
            }
        );
        this._dbusSignals.push(id1);

        const id2 = Gio.DBus.session.signal_subscribe(
            null,
            DBUS_PROPS_IFACE,
            'PropertiesChanged',
            MPRIS_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, sender, _path, _iface, _signal, params) => {
                if (this._destroyed) return;
                const [ifaceName, changed] = params.deep_unpack();
                if (ifaceName !== MPRIS_PLAYER_IFACE) return;
                this._handlePropsChanged(sender, changed);
            }
        );
        this._dbusSignals.push(id2);

        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            GLib.VariantType.new('(as)'),
            Gio.DBusCallFlags.NONE,
            5000,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const reply = conn.call_finish(res);
                    const [names] = reply.deep_unpack();
                    for (const name of names) {
                        if (name.startsWith(MPRIS_PREFIX))
                            this._addPlayer(name);
                    }
                    this._selectBestPlayer();
                } catch (_e) {
                    // Ignore
                }
            }
        );
    }

    _addPlayer(busName) {
        if (this._players.has(busName) || this._destroyed)
            return;
        const entry = {
            busName,
            owner: '',
            status: 'Stopped',
            title: '',
            artist: '',
            artUrl: '',
            lengthUs: 0,
            positionUs: 0,
            identity: busName.replace(MPRIS_PREFIX, '').split('.')[0],
        };
        this._players.set(busName, entry);

        Gio.DBus.session.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'GetNameOwner',
            GLib.Variant.new('(s)', [busName]),
            GLib.VariantType.new('(s)'),
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [owner] = conn.call_finish(res).deep_unpack();
                    entry.owner = owner;
                } catch (_e) {
                    // Ignore
                }
            }
        );

        // Read nice Identity (e.g. "Spotify", "Firefox", "Google Chrome") like GNOME does
        Gio.DBus.session.call(
            busName,
            MPRIS_PATH,
            DBUS_PROPS_IFACE,
            'Get',
            GLib.Variant.new('(ss)', [MPRIS_ROOT_IFACE, 'Identity']),
            GLib.VariantType.new('(v)'),
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [v] = conn.call_finish(res).deep_unpack();
                    const ident = asString(v).trim();
                    if (ident) {
                        entry.identity = ident;
                        if (this._activeBus === busName)
                            this._selectBestPlayer();
                    }
                } catch (_e) {
                    // Keep fallback identity
                }
            }
        );

        this._fetchPlayerProperties(busName);
    }

    _removePlayer(busName) {
        this._players.delete(busName);
        if (this._activeBus === busName) {
            this._activeBus = null;
            this._selectBestPlayer();
        }
    }

    _fetchPlayerProperties(busName) {
        const entry = this._players.get(busName);
        if (!entry || this._destroyed)
            return;

        Gio.DBus.session.call(
            busName,
            MPRIS_PATH,
            DBUS_PROPS_IFACE,
            'GetAll',
            GLib.Variant.new('(s)', [MPRIS_PLAYER_IFACE]),
            GLib.VariantType.new('(a{sv})'),
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed) return;
                try {
                    const [props] = conn.call_finish(res).deep_unpack();
                    this._applyPropsToEntry(entry, props);
                    this._selectBestPlayer();
                } catch (_e) {
                    // Ignore unreachable players
                }
            }
        );
    }

    _applyPropsToEntry(entry, props) {
        if (!props || typeof props !== 'object')
            return;
        if (props.PlaybackStatus !== undefined) {
            const st = asString(props.PlaybackStatus);
            if (st) entry.status = st;
        }
        if (props.Position !== undefined) {
            entry.positionUs = Math.max(0, asNumber(props.Position));
        }
        if (props.Metadata !== undefined) {
            const parsed = parseMprisMetadata(props.Metadata);
            entry.title = parsed.title;
            entry.artist = parsed.artist;
            entry.artUrl = parsed.artUrl;
            entry.lengthUs = parsed.lengthUs;
        }
    }

    _handlePropsChanged(sender, changed) {
        let matched = null;
        for (const entry of this._players.values()) {
            if (entry.owner === sender || entry.busName === sender) {
                matched = entry;
                break;
            }
        }
        if (!matched) {
            for (const busName of this._players.keys())
                this._fetchPlayerProperties(busName);
            return;
        }
        this._applyPropsToEntry(matched, changed);
        this._selectBestPlayer();
    }

    _selectBestPlayer() {
        if (this._destroyed)
            return;
        let best = null;
        for (const entry of this._players.values()) {
            if (entry.status === 'Playing') {
                best = entry;
                break;
            }
            if (!best && (entry.status === 'Paused' || entry.title))
                best = entry;
        }
        this._activeBus = best?.busName ?? null;
        this._renderEntry(best);
    }

    _renderEntry(entry) {
        const hideWhenIdle = this._settings.get_boolean('media-hide-when-idle');
        if (!entry || (!entry.title && entry.status === 'Stopped')) {
            this._status = 'Stopped';
            this._lengthUs = 0;
            this._positionUs = 0;
            this._sourceLabel.set_text('Music');
            this._titleLabel.set_text('Not Playing');
            this._playIcon.set_icon_name('media-playback-start-symbolic');
            this._pillLabel.set_text('Play');
            this._updateProgressBar(0);
            this._setFallbackArt();
            this._onVisibilityHint?.(!hideWhenIdle);
            return;
        }

        this._onVisibilityHint?.(true);
        this._status = entry.status;
        this._lengthUs = entry.lengthUs;
        this._positionUs = entry.positionUs;

        const fallbackApp = entry.identity
            ? (entry.identity.charAt(0).toUpperCase() + entry.identity.slice(1))
            : 'Media';
        this._sourceLabel.set_text(entry.artist || fallbackApp);
        this._titleLabel.set_text(entry.title || 'Unknown Title');

        const playing = entry.status === 'Playing';
        this._playIcon.set_icon_name(playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');

        const durLabel = entry.lengthUs > 0
            ? formatDuration(Math.max(0, entry.lengthUs - entry.positionUs))
            : (playing ? 'Pause' : 'Play');
        this._pillLabel.set_text(durLabel || (playing ? 'Pause' : 'Play'));

        const frac = entry.lengthUs > 0 ? Math.max(0, Math.min(1, entry.positionUs / entry.lengthUs)) : 0;
        this._updateProgressBar(frac);

        const artKey = `${entry.artUrl}|${entry.title}`;
        if (artKey !== this._currentArtKey) {
            this._currentArtKey = artKey;
            this._loadArt(entry.artUrl, artKey);
        }
    }

    _updateProgressBar(frac) {
        this._lastFrac = Math.max(0, Math.min(1, frac));
        const trackW = this._progressTrack?.width || 144;
        this._progressFill?.set_width(Math.round(trackW * this._lastFrac));
    }

    _setFallbackArt() {
        this._currentArtKey = '';
        this._artBox.set_style(null);
        this._artBox.set_child(new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            icon_size: 22,
            style_class: 'pane-media-fallback-icon',
        }));
    }

    _applyArtFile(filePath) {
        if (this._destroyed || !filePath || !GLib.file_test(filePath, GLib.FileTest.EXISTS)) {
            this._setFallbackArt();
            return;
        }
        const uri = Gio.File.new_for_path(filePath).get_uri();
        const escaped = uri.replace(/"/g, '\\"');
        this._artBox.set_child(null);
        this._artBox.set_style(
            `background-image: url("${escaped}"); background-size: cover; background-position: center;`
        );
    }

    _loadArt(url, artKey) {
        if (!url) {
            this._setFallbackArt();
            return;
        }
        if (url.startsWith('file://')) {
            try {
                const file = Gio.File.new_for_uri(url);
                this._applyArtFile(file.get_path());
            } catch (_e) {
                this._setFallbackArt();
            }
            return;
        }
        if (url.startsWith('data:image/')) {
            try {
                const comma = url.indexOf(',');
                if (comma > 0 && url.slice(0, comma).includes('base64')) {
                    const bytes = GLib.base64_decode(url.slice(comma + 1));
                    GLib.mkdir_with_parents(ART_CACHE_DIR, 0o755);
                    const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, artKey, -1);
                    const dest = GLib.build_filenamev([ART_CACHE_DIR, `${hash}.img`]);
                    GLib.file_set_contents(dest, bytes);
                    this._applyArtFile(dest);
                    return;
                }
            } catch (_e) {
                // Fall through to fallback
            }
            this._setFallbackArt();
            return;
        }
        if (url.startsWith('http://') || url.startsWith('https://')) {
            const msg = Soup.Message.new('GET', url);
            if (!msg) {
                this._setFallbackArt();
                return;
            }
            msg.request_headers.append('User-Agent', 'Pane/1.0');
            this._session?.send_and_read_async(
                msg,
                GLib.PRIORITY_DEFAULT,
                this._cancellable,
                (session, res) => {
                    if (this._destroyed || artKey !== this._currentArtKey)
                        return;
                    try {
                        const bytes = session.send_and_read_finish(res);
                        if (msg.get_status() !== Soup.Status.OK || !bytes) {
                            this._setFallbackArt();
                            return;
                        }
                        GLib.mkdir_with_parents(ART_CACHE_DIR, 0o755);
                        const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, url, -1);
                        const dest = GLib.build_filenamev([ART_CACHE_DIR, `${hash}.img`]);
                        GLib.file_set_contents(dest, bytes.get_data());
                        this._applyArtFile(dest);
                    } catch (_e) {
                        this._setFallbackArt();
                    }
                }
            );
            return;
        }
        this._setFallbackArt();
    }

    _raiseActivePlayer() {
        if (!this._activeBus || this._destroyed)
            return;
        Gio.DBus.session.call(
            this._activeBus,
            MPRIS_PATH,
            MPRIS_ROOT_IFACE,
            'Raise',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            2000,
            this._cancellable,
            () => {}
        );
    }

    _sendPlayerCommand(method) {
        if (!this._activeBus || this._destroyed)
            return;
        Gio.DBus.session.call(
            this._activeBus,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            method,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            () => {}
        );
    }

    _startProgressTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            if (this._destroyed) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (!this._activeBus || this._status !== 'Playing')
                return GLib.SOURCE_CONTINUE;

            Gio.DBus.session.call(
                this._activeBus,
                MPRIS_PATH,
                DBUS_PROPS_IFACE,
                'Get',
                GLib.Variant.new('(ss)', [MPRIS_PLAYER_IFACE, 'Position']),
                GLib.VariantType.new('(v)'),
                Gio.DBusCallFlags.NONE,
                2000,
                this._cancellable,
                (conn, res) => {
                    if (this._destroyed) return;
                    try {
                        const [v] = conn.call_finish(res).deep_unpack();
                        const pos = asNumber(v);
                        if (pos >= 0 && this._lengthUs > 0) {
                            this._positionUs = pos;
                            this._updateProgressBar(pos / this._lengthUs);
                            this._pillLabel.set_text(formatDuration(Math.max(0, this._lengthUs - pos)) || 'Pause');
                        }
                    } catch (_e) {
                        // Ignore
                    }
                }
            );
            return GLib.SOURCE_CONTINUE;
        });
    }

    onThemeChanged() {
        if (!this._currentArtKey)
            this._setFallbackArt();
    }

    refresh() {
        this._syncProgressVisibility();
        if (this._activeBus)
            this._fetchPlayerProperties(this._activeBus);
        else
            this._selectBestPlayer();
    }

    destroy() {
        this._destroyed = true;
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._trackWidthId && this._progressTrack) {
            try {
                this._progressTrack.disconnect(this._trackWidthId);
            } catch (_e) {
                // Ignore
            }
            this._trackWidthId = 0;
        }
        if (this._hoverId && this._card) {
            try {
                this._card.disconnect(this._hoverId);
            } catch (_e) {
                // Ignore
            }
            this._hoverId = 0;
        }
        this._card = null;
        for (const id of this._dbusSignals) {
            try {
                Gio.DBus.session.signal_unsubscribe(id);
            } catch (_e) {
                // Ignore
            }
        }
        this._dbusSignals = [];
        try {
            this._cancellable?.cancel();
        } catch (_e) {
            // Ignore
        }
        this._session?.abort?.();
        this._session = null;
        this._cancellable = null;
        this._players.clear();
    }
}
