// Prints the battery of every connected GameSir controller, using the same
// code as the extension. Handy to check a new controller before adding it
// to the supported list, or to debug without restarting GNOME Shell:
//
//   gjs -m tools/query.js

import GLib from 'gi://GLib';
import {findDevices, queryBattery, CHARGING} from '../hid.js';

const hex = n => n.toString(16).padStart(4, '0');

async function main() {
    const devices = await findDevices();
    if (devices.length === 0) {
        print('No GameSir controller with a config channel found.');
        return 1;
    }

    let status = 0;
    for (const device of devices) {
        print(`${device.path}: ${device.name} (3537:${hex(device.product)})`);
        try {
            // eslint-disable-next-line no-await-in-loop
            const value = await queryBattery(device.path);
            if (value === null)
                print('  no reply (controller off or not paired?)');
            else if (value === CHARGING)
                print('  charging (the controller hides the level while charging)');
            else
                print(`  battery: ${value}%`);
        } catch (e) {
            status = 1;
            if (e.matches(GLib.file_error_quark(), GLib.FileError.ACCES))
                print('  permission denied, install the udev rule (see README.md)');
            else
                print(`  error: ${e.message}`);
        }
    }
    return status;
}

const loop = new GLib.MainLoop(null, false);
let exitCode = 0;
main().then(code => {
    exitCode = code;
}).catch(e => {
    printerr(e);
    exitCode = 1;
}).finally(() => loop.quit());
loop.run();
imports.system.exit(exitCode);
