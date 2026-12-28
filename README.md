# Pane

Minimal desktop widgets for GNOME Shell, inspired by macOS.

Supports GNOME Shell 48, 49, 50, and 51.

## Included widgets

- **Calendar** — compact monthly grid with optional Sunday/Monday week start, year header, and hover navigation.
- **World Clock** — up to four analog dials with automatic day/night faces, DST offsets, and live city search.
- **Weather** — current conditions and 6-hour forecast via Open-Meteo (no API key needed), with IP location detection or city search.
- **Now Playing** — MPRIS2 album art, progress bar, and playback controls.
- **Quick Note** — inline-editable note card or interactive checklist.
- **System Vitals** — CPU, RAM, Disk, and Battery usage rings.
- **Quick Search** — lightweight desktop app search bar.

## Styles

Switch styles from **Settings** or right-click any widget → **Style**:

- **Liquid Glass** — real-time blurred wallpaper with edge refraction and highlights (follows system Light/Dark)
- **Paper** — clean opaque cards with classic blue/indigo weather gradient (follows system Light/Dark)
- **White Paper** / **Dark Paper** — pinned light or dark paper cards
- **Transparent** — minimal clear layer directly over your wallpaper (follows system Light/Dark)
- **Frosted** — heavier blurred tint (follows system Light/Dark)
- **Smoked Dark** / **Custom Tint**

Auto styles react immediately when you toggle GNOME Light / Dark mode.

## Interaction

- Drag any widget directly on the desktop (even from headers or text).
- Soft alignment guides and a drop preview appear while dragging; releasing springs the widget into place.
- Dropping a widget over another smoothly slides neighbors out of the way so cards never overlap.
- Turning widgets on places them in an open slot automatically; turning them off slides remaining cards together to fill the gap.
- Right-click any widget for **Style**, **Tidy Up**, **Arrange Mode**, **Lock Positions**, **Refresh**, **Reset Layout**, and **Settings**.

## Install

Quick install:

```bash
curl -fsSL https://raw.githubusercontent.com/abinav-n-dev/pane/main/install.sh | bash
```

Or manually from source:

```bash
git clone https://github.com/abinav-n-dev/pane.git
cd pane
./install.sh
```

After installing on Wayland, log out and log back in so GNOME Shell loads the extension. Then enable it with:

```bash
gnome-extensions enable pane@abinav.dev
```

Open settings anytime with:

```bash
gnome-extensions prefs pane@abinav.dev
```

## Uninstall

```bash
./uninstall.sh
```

## Notes

- Tested on Fedora with GNOME Shell 51 (Wayland).
- Weather and city search use [Open-Meteo](https://open-meteo.com/); automatic location lookup uses `ipwho.is`.
- Weather and album art cache locally under `~/.cache/pane-widgets/`.
