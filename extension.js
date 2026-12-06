import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {findDevices, queryBattery, CHARGING} from './hid.js';

// Polls in a row without a reply before the indicator is hidden, so one
// missed reply doesn't make it blink. A controller that is unplugged is
// hidden right away.
const MAX_MISSES = 2;
// Wait after a hidraw node shows up, for udev to finish giving us access.
const SETTLE_MS = 1500;

// Icons from icons/, made by tools/make-icons.js: a gamepad filled up to
// the level, in steps of 10, with a bolt while charging.
function batteryIconName(level, charging) {
    const step = level < 0 ? 'missing' : Math.round(level / 10) * 10;
    return `gamesir-battery-${step}${charging ? '-charging' : ''}-symbolic.svg`;
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, extension.metadata.name);
        this._iconDir = extension.dir.get_child('icons');

        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this._icon = new St.Icon({style_class: 'system-status-icon'});
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        this._nameItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._statusItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._statusItem.label.clutter_text.line_wrap = true;
        this.menu.addMenuItem(this._nameItem);
        this.menu.addMenuItem(this._statusItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Settings', () => extension.openPreferences());
    }

    // icon: a file in icons/, or a themed icon name when it has no .svg.
    // The icon is kept when there is no text, so the indicator never ends
    // up empty.
    show({name, icon, showIcon, text, status}) {
        this._icon.gicon = icon.endsWith('.svg')
            ? Gio.FileIcon.new(this._iconDir.get_child(icon))
            : Gio.ThemedIcon.new(icon);
        this._icon.visible = showIcon || text === '';
        this._label.text = text;
        this._label.visible = text !== '';
        this._nameItem.label.text = name;
        this._statusItem.label.text = status;
        this.visible = true;
    }
});

export default class GameSirBatteryExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._cancellable = new Gio.Cancellable();
        this._polling = false;
        this._pollAgain = false;
        this._soonId = 0;
        this._state = {
            device: null,       // {path, product, name} of the controller shown
            noAccess: false,    // found, but /dev/hidraw* can't be opened
            level: this._settings.get_int('last-level'),
            charging: false,
            chargeStart: null,  // monotonic µs when charging was first seen
            misses: 0,
            lowNotified: false,
        };

        this._addIndicator();

        this._settingsIds = [
            this._settings.connect('changed::panel-box', () => {
                this._indicator.destroy();
                this._addIndicator();
            }),
            this._settings.connect('changed::poll-interval', () => this._startTimer()),
            ...['show-icon', 'show-percentage', 'charge-full-minutes'].map(key =>
                this._settings.connect(`changed::${key}`, () => this._render())),
        ];

        // Notice a controller being plugged in or unplugged without waiting
        // for the next poll.
        try {
            this._devMonitor = Gio.File.new_for_path('/dev')
                .monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._devMonitor.connect('changed', (_monitor, file, _other, event) => {
                if (!file.get_basename().startsWith('hidraw'))
                    return;
                if (event === Gio.FileMonitorEvent.CREATED ||
                    event === Gio.FileMonitorEvent.DELETED ||
                    event === Gio.FileMonitorEvent.ATTRIBUTE_CHANGED)
                    this._pollSoon();
            });
        } catch (e) {
            console.warn(`${this.uuid}: cannot watch /dev, relying on polling: ${e.message}`);
        }

        this._startTimer();
        this._poll();
    }

    disable() {
        this._cancellable.cancel();
        this._cancellable = null;
        if (this._timerId)
            GLib.source_remove(this._timerId);
        if (this._soonId)
            GLib.source_remove(this._soonId);
        this._timerId = this._soonId = 0;
        this._devMonitor?.cancel();
        this._devMonitor = null;
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._settingsIds = null;
        this._settings = null;
        this._indicator.destroy();
        this._indicator = null;
        this._state = null;
    }

    _addIndicator() {
        this._indicator = new Indicator(this);
        this._indicator.visible = false;
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0,
            this._settings.get_string('panel-box'));
        this._render();
    }

    _startTimer() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_int('poll-interval'), () => {
                this._poll();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _pollSoon() {
        if (this._soonId)
            return;
        this._soonId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._soonId = 0;
            this._poll();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _poll() {
        // One check at a time, a request during a check runs another after.
        if (this._polling) {
            this._pollAgain = true;
            return;
        }
        const cancellable = this._cancellable;
        this._polling = true;
        try {
            do {
                this._pollAgain = false;
                // eslint-disable-next-line no-await-in-loop
                await this._check(cancellable);
            } while (this._pollAgain && !cancellable.is_cancelled());
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(e);
        } finally {
            this._polling = false;
        }
    }

    async _check(cancellable) {
        const devices = await findDevices(cancellable);
        if (cancellable.is_cancelled())
            return;
        if (devices.length === 0) {
            this._lost(true);
            return;
        }

        let locked = null;
        for (const device of devices) {
            let value;
            try {
                // eslint-disable-next-line no-await-in-loop
                value = await queryBattery(device.path, {cancellable});
            } catch (e) {
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw e;
                if (e.matches(GLib.file_error_quark(), GLib.FileError.ACCES))
                    locked ??= device;
                // Anything else is the device going away mid-query.
                continue;
            }
            if (cancellable.is_cancelled())
                return;
            if (value !== null) {
                this._reading(device, value);
                return;
            }
        }

        if (locked) {
            Object.assign(this._state, {device: locked, noAccess: true, misses: 0});
            this._render();
        } else {
            this._lost(false);
        }
    }

    _lost(unplugged) {
        const s = this._state;
        s.misses++;
        if (unplugged || s.misses >= MAX_MISSES) {
            s.device = null;
            s.noAccess = false;
            s.charging = false;
            s.chargeStart = null;
        }
        this._render();
    }

    _reading(device, value) {
        const s = this._state;
        Object.assign(s, {device, noAccess: false, misses: 0});

        if (value === CHARGING) {
            // The level is hidden while charging, keep the last one and call
            // it full once it has been on the charger long enough.
            s.charging = true;
            s.chargeStart ??= GLib.get_monotonic_time();
            const fullAfter = this._settings.get_int('charge-full-minutes');
            const minutes = (GLib.get_monotonic_time() - s.chargeStart) / 60e6;
            if (fullAfter > 0 && minutes >= fullAfter)
                this._setLevel(100);
            s.lowNotified = false;
        } else {
            s.charging = false;
            s.chargeStart = null;
            this._setLevel(value);
            this._notifyLow();
        }
        this._render();
    }

    _setLevel(level) {
        this._state.level = level;
        if (this._settings.get_int('last-level') !== level)
            this._settings.set_int('last-level', level);
    }

    _notifyLow() {
        const s = this._state;
        const threshold = this._settings.get_int('low-battery-threshold');
        if (threshold === 0 || s.level > threshold) {
            s.lowNotified = false;
        } else if (!s.lowNotified) {
            s.lowNotified = true;
            Main.notify(s.device.name, `Battery low: ${s.level}%`);
        }
    }

    _render() {
        const s = this._state;
        if (!this._indicator || !s)
            return;
        if (!s.device) {
            this._indicator.visible = false;
            return;
        }

        if (s.noAccess) {
            this._indicator.show({
                name: s.device.name,
                icon: 'dialog-warning-symbolic',
                showIcon: true,
                text: '',
                status: `No access to ${s.device.path}, install the udev rule from the README.`,
            });
            return;
        }

        const known = s.level >= 0;
        let status;
        if (!s.charging)
            status = `Battery ${s.level}%`;
        else if (known && s.level === 100)
            status = 'Charging, probably full';
        else if (known)
            status = `Charging, last reading ${s.level}%`;
        else
            status = 'Charging, level unknown until it is unplugged';

        this._indicator.show({
            name: s.device.name,
            icon: batteryIconName(s.level, s.charging),
            showIcon: this._settings.get_boolean('show-icon'),
            // Only a real reading, not the stale one kept while charging. With
            // no text the icon shows even if turned off, so the bolt is seen.
            text: known && !s.charging && this._settings.get_boolean('show-percentage')
                ? `${s.level}%` : '',
            status,
        });
    }
}
