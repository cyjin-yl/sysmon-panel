import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const STATUS_ID = 'sysmon-panel';
const WARN = 75;
const ERR = 90;
const DISK_WARN = 100 * 1024 * 1024;
const DISK_ERR = 500 * 1024 * 1024;

function readProc(path) {
    try {
        const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
        return ok && bytes ? new TextDecoder().decode(bytes) : null;
    } catch {
        return null;
    }
}

function human(b) {
    const u = ['B', 'K', 'M', 'G', 'T'];
    let i = 0;
    while (b >= 1000 && i < u.length - 1) {
        b /= 1000;
        i++;
    }
    return i === 0 ? `${Math.round(b)}B` : `${b < 10 ? b.toFixed(1) : Math.round(b)}${u[i]}`;
}

function cpuStat(text) {
    const line = text.split('\n').find(l => l.startsWith('cpu '));
    if (!line)
        return null;
    const f = line.trim().split(/\s+/).slice(1).map(Number);
    return { total: f.reduce((a, b) => a + b, 0), idle: (f[3] || 0) + (f[4] || 0) };
}

function memInfo(text) {
    const m = {};
    for (const line of text.split('\n')) {
        const i = line.indexOf(':');
        if (i > 0)
            m[line.slice(0, i)] = parseInt(line.slice(i + 1), 10) * 1024;
    }
    return m;
}

function netDev(text) {
    let rx = 0;
    let tx = 0;
    for (const line of text.split('\n').slice(2)) {
        const i = line.indexOf(':');
        if (i < 0 || line.slice(0, i).trim() === 'lo')
            continue;
        const f = line.slice(i + 1).trim().split(/\s+/).map(Number);
        rx += f[0] || 0;
        tx += f[8] || 0;
    }
    return { rx, tx };
}

function diskStats(text) {
    let r = 0;
    let w = 0;
    for (const line of text.split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < 10 || !/^(nvme\d+n\d+|sd[a-z]+|vd[a-z]+|mmcblk\d+)$/.test(f[2]))
            continue;
        r += (parseInt(f[5], 10) || 0) * 512;
        w += (parseInt(f[9], 10) || 0) * 512;
    }
    return { r, w };
}

class SysmonMonitor {
    constructor() {
        this._mode = { cpu: 0, ram: 0, net: 0, disk: 0 };
        this._prev = null;
        this._tot = { rx: 0, tx: 0, r: 0, w: 0 };
        this._buildUi();
        this._watchTheme();
        this._tick();
        this._src = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, 1, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _buildUi() {
        this._btn = new PanelMenu.Button(0.5, 'System Monitor', false);
        this._btn.set_style_class_name('panel-button sysmon-button');
        this._cluster = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'sysmon-cluster' });
        this._btn.add_child(this._cluster);
        this._item = {};
        this._label = {};
        this._menuItems = {};
        const defs = [
            ['cpu', 'ezra-cpu-symbolic'],
            ['ram', 'ezra-ram-symbolic'],
            ['net', 'ezra-net-symbolic'],
            ['disk', 'ezra-disk-symbolic'],
        ];
        for (let i = 0; i < defs.length; i += 2) {
            const row = new St.BoxLayout({ orientation: Clutter.Orientation.HORIZONTAL, style_class: 'sysmon-row' });
            for (const [id, icon] of defs.slice(i, i + 2)) {
                const box = new St.BoxLayout({ orientation: Clutter.Orientation.HORIZONTAL, style_class: `sysmon-item sysmon-${id}` });
                box.add_child(new St.Icon({ icon_name: icon, style_class: 'sysmon-icon' }));
                const label = new St.Label({ style_class: 'sysmon-label', text: '--' });
                box.add_child(label);
                row.add_child(box);
                this._item[id] = { box, base: `sysmon-item sysmon-${id}` };
                this._label[id] = label;
            }
            this._cluster.add_child(row);
        }
        this._menu = new PopupMenu.PopupMenu(this._btn, 0.5, St.Side.TOP);
        this._btn.menu = this._menu;
        const menuDefs = [
            ['cpu', 'CPU', ['percent', 'load avg']],
            ['ram', 'RAM', ['percent', 'used / total']],
            ['net', 'Network', ['rate', 'total']],
            ['disk', 'Disk', ['rate', 'total']],
        ];
        for (const [id, name, modes] of menuDefs) {
            const item = new PopupMenu.PopupMenuItem('', { reactive: true });
            item.connect('activate', () => {
                this._mode[id] = 1 - this._mode[id];
                this._refreshMenu(menuDefs);
                this._tick();
            });
            this._menu.addMenuItem(item);
            this._menuItems[id] = { item, name, modes };
        }
        this._refreshMenu(menuDefs);
        const existing = Main.panel.statusArea?.[STATUS_ID];
        if (existing)
            existing.destroy();
        Main.panel.addToStatusArea(STATUS_ID, this._btn, 0, 'right');
    }

    _refreshMenu(menuDefs) {
        for (const [id, m] of Object.entries(this._menuItems))
            m.item.label.set_text(`${m.name}: ${m.modes[this._mode[id]]}`);
    }

    _watchTheme() {
        const s = Gio.Settings.new('org.gnome.desktop.interface');
        this._settings = s;
        const apply = () => {
            const dark = s.get_string('color-scheme') === 'prefer-dark'
                || /dark/i.test(s.get_string('gtk-theme') || '');
            this._btn.set_style_class_name(`panel-button sysmon-button${dark ? ' sysmon-dark' : ''}`);
        };
        this._themeIds = [
            s.connect('changed::color-scheme', apply),
            s.connect('changed::gtk-theme', apply),
        ];
        apply();
    }

    _setState(id, state) {
        const it = this._item[id];
        it.box.set_style_class_name(state ? `${it.base} ${state}` : it.base);
    }

    _tick() {
        const statTxt = readProc('/proc/stat');
        const memTxt = readProc('/proc/meminfo');
        const netTxt = readProc('/proc/net/dev');
        const diskTxt = readProc('/proc/diskstats');
        const laTxt = readProc('/proc/loadavg');
        if (!statTxt || !memTxt || !netTxt || !diskTxt)
            return;
        const cpu = cpuStat(statTxt);
        const mem = memInfo(memTxt);
        const net = netDev(netTxt);
        const disk = diskStats(diskTxt);
        const now = GLib.get_monotonic_time();
        let cpuPct = 0;
        let netR = { rx: 0, tx: 0 };
        let diskR = { r: 0, w: 0 };
        if (this._prev) {
            const dt = (now - this._prev.t) / 1e6;
            if (dt > 0 && cpu && this._prev.cpu) {
                const dT = cpu.total - this._prev.cpu.total;
                const dI = cpu.idle - this._prev.cpu.idle;
                cpuPct = dT > 0 ? Math.min(100, Math.max(0, (1 - dI / dT) * 100)) : 0;
                netR = {
                    rx: Math.max(0, (net.rx - this._prev.net.rx) / dt),
                    tx: Math.max(0, (net.tx - this._prev.net.tx) / dt),
                };
                diskR = {
                    r: Math.max(0, (disk.r - this._prev.disk.r) / dt),
                    w: Math.max(0, (disk.w - this._prev.disk.w) / dt),
                };
                this._tot.rx += net.rx - this._prev.net.rx;
                this._tot.tx += net.tx - this._prev.net.tx;
                this._tot.r += disk.r - this._prev.disk.r;
                this._tot.w += disk.w - this._prev.disk.w;
            }
        }
        this._prev = { t: now, cpu, net, disk };

        const total = mem.MemTotal || 1;
        const ramUsed = total - (mem.MemAvailable || 0);
        const ramPct = Math.min(100, Math.max(0, ramUsed / total * 100));

        this._label.cpu.set_text(this._mode.cpu === 0 ? `${Math.round(cpuPct)}%`
            : (laTxt ? laTxt.trim().split(' ')[0] : '--'));
        this._setState('cpu', cpuPct >= ERR ? 'sysmon-err' : cpuPct >= WARN ? 'sysmon-warn' : null);
        this._label.ram.set_text(this._mode.ram === 0 ? `${Math.round(ramPct)}%`
            : `${human(ramUsed)}/${human(total)}`);
        this._setState('ram', ramPct >= ERR ? 'sysmon-err' : ramPct >= WARN ? 'sysmon-warn' : null);
        this._label.net.set_text(`↓${human(this._mode.net === 0 ? netR.rx : this._tot.rx)}↑${human(this._mode.net === 0 ? netR.tx : this._tot.tx)}`);
        this._label.disk.set_text(`R${human(this._mode.disk === 0 ? diskR.r : this._tot.r)} W${human(this._mode.disk === 0 ? diskR.w : this._tot.w)}`);
        const peak = diskR.r + diskR.w;
        this._setState('disk', peak >= DISK_ERR ? 'sysmon-err' : peak >= DISK_WARN ? 'sysmon-warn' : null);
    }

    destroy() {
        if (this._src) {
            GLib.source_remove(this._src);
            this._src = 0;
        }
        if (this._settings) {
            for (const id of this._themeIds || [])
                this._settings.disconnect(id);
            this._settings = null;
        }
        if (this._menu) {
            this._menu.destroy();
            this._menu = null;
        }
        this._btn.destroy();
        if (Main.panel.statusArea?.[STATUS_ID] === this._btn)
            Main.panel.statusArea[STATUS_ID] = null;
    }
}

export default class SysmonPanelExtension extends Extension {
    enable() {
        this._mon = new SysmonMonitor();
    }

    disable() {
        this._mon?.destroy();
        this._mon = null;
    }
}