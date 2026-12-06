import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PANEL_BOXES = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];

function switchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function spinRow(settings, key, title, subtitle, min, max) {
    const row = Adw.SpinRow.new_with_range(min, max, 1);
    row.set({title, subtitle});
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export default class GameSirBatteryPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const page = new Adw.PreferencesPage();
        window.add(page);

        const panel = new Adw.PreferencesGroup({
            title: 'Top Bar',
            description: 'With both off the icon is still shown.',
        });
        page.add(panel);
        panel.add(switchRow(settings, 'show-icon',
            'Gamepad Icon', 'The gamepad that fills up with the battery level'));
        panel.add(switchRow(settings, 'show-percentage',
            'Percentage', 'Show the battery percentage next to the icon'));
        const position = new Adw.ComboRow({
            title: 'Position',
            subtitle: 'Top bar section the indicator goes in',
            model: Gtk.StringList.new(PANEL_BOXES.map(([, label]) => label)),
        });
        position.selected = Math.max(0,
            PANEL_BOXES.findIndex(([box]) => box === settings.get_string('panel-box')));
        position.connect('notify::selected', () =>
            settings.set_string('panel-box', PANEL_BOXES[position.selected][0]));
        panel.add(position);

        const battery = new Adw.PreferencesGroup({
            title: 'Battery',
            description: 'The controller doesn\'t report its level while charging, the last reading is shown instead.',
        });
        page.add(battery);
        battery.add(spinRow(settings, 'poll-interval',
            'Check Every', 'Seconds between battery checks', 5, 600));
        battery.add(spinRow(settings, 'charge-full-minutes',
            'Full After Charging For', 'Minutes on the charger before it is shown as full, 0 turns this off', 0, 600));
        battery.add(spinRow(settings, 'low-battery-threshold',
            'Low Battery Notification', 'Notify at this percentage, 0 turns it off', 0, 50));
    }
}
