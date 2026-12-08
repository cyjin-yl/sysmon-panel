# System Monitor Panel

GNOME Shell extension: CPU / RAM / network / disk readouts in the top panel,
styled to sit optically with native Adwaita panel indicators and with
AppIndicator tray icons.

- One panel button with four icon+value groups (GNOME Shell 50, light and dark)
- Click to cycle formats: CPU % ↔ load average, RAM % ↔ used/total,
  network and disk rate ↔ totals since session start
- Warn/error coloring at 75% / 90% for CPU and RAM, 100 / 500 MB/s for disk

## Install

```sh
git clone <repo-url> ~/.local/share/gnome-shell/extensions/sysmon-panel@ezra.local
mkdir -p ~/.local/share/icons/hicolor/scalable/actions
cp ~/.local/share/gnome-shell/extensions/sysmon-panel@ezra.local/icons/*.svg \
   ~/.local/share/icons/hicolor/scalable/actions/
gtk-update-icon-cache -f -t ~/.local/share/icons/hicolor
```

GNOME Shell only scans the extension directory at session start, so log out
and back in (or reboot) before running `gnome-extensions enable
sysmon-panel@ezra.local` for the first time.

## Requirements

GNOME Shell 50.