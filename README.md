<div align="center">

# Pane

Minimal desktop widgets for GNOME Shell, inspired by macOS.

[![Latest Release](https://img.shields.io/github/v/release/abinav-n-dev/pane?style=flat-square&color=0a84ff)](https://github.com/abinav-n-dev/pane/releases/latest)
[![GNOME Shell](https://img.shields.io/badge/GNOME%20Shell-48%E2%80%9351-4a86cf?style=flat-square)](https://extensions.gnome.org)

![Pane desktop widgets running on GNOME Shell](assets/preview.jpg)

</div>

## Overview

Pane puts a cohesive set of lightweight desktop widgets directly on your wallpaper — behind every application window, with smooth fades for Overview and workspace switching, instant Light/Dark theme updates, and real-time GPU-blurred glass.

## Widgets

| Widget | Description |
| --- | --- |
| **Calendar** | Compact monthly grid with Sunday/Monday week start, optional year header, and hover navigation |
| **World Clock** | Up to four analog dials with automatic day/night faces, DST offsets, and live city search |
| **Weather** | Current conditions and 6-hour forecast via Open-Meteo (no API key), IP auto-location or city search |
| **Now Playing** | MPRIS2 album art / YouTube thumbnails, live progress bar, playback controls, click artwork to raise player |
| **Quick Note** | Toggle between note and scrollable checklist via badge icon; click the pen icon to edit, add, or delete inline |
| **System Vitals** | Live CPU, RAM, Disk, and Battery rings |
| **Quick Search** | Compact desktop app launcher and search bar |

## Styles

Switch anytime from **Settings** or right-click any widget → **Style**:

- **Liquid Glass** — real-time blurred wallpaper with edge refraction and specular highlights *(follows system Light/Dark)*
- **Paper** — crisp opaque cards with sky-blue / night-indigo weather gradient *(follows system Light/Dark)*
- **White Paper** / **Dark Paper** — pinned light or dark paper cards
- **Transparent** — ultra-clear floating cards over your wallpaper *(follows system Light/Dark)*
- **Frosted** — heavier milky blur *(follows system Light/Dark)*
- **Smoked Dark** / **Custom Tint**

Auto styles react immediately when you toggle GNOME Light / Dark mode — including when using custom GTK themes.

Works alongside **[Blur my Shell](https://github.com/aunetx/blur-my-shell)** with zero conflicts. An optional **Match Blur my Shell** toggle in *Settings → Fine-Tune Glass* keeps your widget blur radius synced live with Blur my Shell's `sigma`.

## Interaction

- **Arrange Mode** shows the subtle desktop slot grid and a compact **▲ ▼ ◄ ►** D-pad in the center of each widget.
- **Move freely into empty space** — form a corner triangle, L-shape, bottom bar, or right-hand sidebar anywhere on your grid.
- **Smart collision handling** — moving onto an occupied slot cleanly swaps or nudges neighbors so widgets never overlap.
- **One-click Tidy Up** packs visible widgets neatly back into the top-left grid.
- **Right-click menu** gives quick access to Style, Arrange Widgets, Tidy Up, Refresh, Reset Layout, and Settings.

## Install

### Quick install

```bash
curl -fsSL https://raw.githubusercontent.com/abinav-n-dev/pane/main/install.sh | bash
```

### From source

```bash
git clone https://github.com/abinav-n-dev/pane.git
cd pane
./install.sh
```

### Release archive

Download `pane@abinav.dev.shell-extension.zip` from the [latest release](https://github.com/abinav-n-dev/pane/releases/latest) and run:

```bash
gnome-extensions install --force pane@abinav.dev.shell-extension.zip
```

> **Wayland:** Log out and log back in once after installing so GNOME Shell loads the extension.

Enable or open settings:

```bash
gnome-extensions enable pane@abinav.dev
gnome-extensions prefs pane@abinav.dev
```

## Uninstall

```bash
./uninstall.sh
```

## Notes

- Supports **GNOME Shell 48, 49, 50, and 51**. Tested on Fedora Workstation (Wayland).
- Weather and city geocoding use [Open-Meteo](https://open-meteo.com/); automatic location detection uses `ipwho.is`.
- Weather forecasts and remote artwork cache locally in `~/.cache/pane-widgets/`.
- Suggestions, bug reports, and feature requests are welcome in [Issues](https://github.com/abinav-n-dev/pane/issues).
