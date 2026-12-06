// Talks to GameSir controllers over hidraw. Shared by the extension and
// tools/query.js, so it only uses GLib/Gio and nothing from GNOME Shell.
//
// The protocol, as far as the battery goes:
//   - The controller (or its 2.4 GHz receiver) has a vendor HID interface on
//     usage page 0xFF7A, with 64-byte input and output reports and no report
//     IDs. That is the config channel the GameSir apps use.
//   - Writing 01 01 (padded to 64 bytes) asks for the controller state. The
//     reply is an input report starting with 01, and byte 18 is the battery:
//     0-100 is the level in percent, 0xFF means it is charging (the firmware
//     hides the level while charging).
//   - Other input reports on that interface (starting with F4 and so on) are
//     the controller state and are skipped.

import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');

export const VENDOR_ID = 0x3537;

// Tested controllers by USB product id. Others from GameSir that have the
// config channel are still picked up, under a generic name.
export const MODELS = new Map([
    [0x1098, 'GameSir Nova 2 Lite'], // 2.4 GHz receiver
    [0x100f, 'GameSir Nova 2 Lite'], // USB cable
]);

export const CHARGING = 0xff;

// 06 7A FF: Usage Page (0xFF7A) in a report descriptor.
const CONFIG_CHANNEL = [0x06, 0x7a, 0xff];
const REPORT_SIZE = 64;
const BATTERY_BYTE = 18;

const decoder = new TextDecoder();

async function readFile(path, cancellable) {
    const [contents] = await Gio.File.new_for_path(path).load_contents_async(cancellable);
    return contents;
}

function includes(haystack, needle) {
    outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
        for (let j = 0; j < needle.length; j++) {
            if (haystack[i + j] !== needle[j])
                continue outer;
        }
        return true;
    }
    return false;
}

// HID_ID=0003:00003537:00001098 -> {vendor: 0x3537, product: 0x1098}
function parseUevent(text) {
    const id = text.match(/^HID_ID=([0-9A-Fa-f]+):([0-9A-Fa-f]+):([0-9A-Fa-f]+)$/m);
    if (!id)
        return null;
    return {
        vendor: parseInt(id[2], 16),
        product: parseInt(id[3], 16),
    };
}

/**
 * Lists the config channels of connected GameSir controllers. Only reads
 * sysfs, which needs no special permissions.
 *
 * @param {Gio.Cancellable} [cancellable]
 * @returns {Promise<{path: string, product: number, name: string}[]>}
 */
export async function findDevices(cancellable = null) {
    const devices = [];
    const dir = Gio.File.new_for_path('/sys/class/hidraw');
    let enumerator;
    try {
        enumerator = await dir.enumerate_children_async('standard::name',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return devices;
        throw e;
    }

    const names = [];
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const infos = await enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT, cancellable);
        if (infos.length === 0)
            break;
        names.push(...infos.map(info => info.get_name()));
    }
    names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));

    for (const name of names) {
        const sys = `/sys/class/hidraw/${name}/device`;
        try {
            // eslint-disable-next-line no-await-in-loop
            const id = parseUevent(decoder.decode(await readFile(`${sys}/uevent`, cancellable)));
            if (!id || id.vendor !== VENDOR_ID)
                continue;
            // eslint-disable-next-line no-await-in-loop
            const descriptor = await readFile(`${sys}/report_descriptor`, cancellable);
            if (!includes(descriptor, CONFIG_CHANNEL))
                continue;
            devices.push({
                path: `/dev/${name}`,
                product: id.product,
                name: MODELS.get(id.product) ?? 'GameSir controller',
            });
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw e;
            // The device went away while we looked at it, skip it.
        }
    }
    return devices;
}

/**
 * Asks a controller for its battery. Resolves to 0-100, CHARGING, or null
 * when it doesn't answer in time (e.g. the receiver is plugged in but the
 * controller is off). Throws GLib.FileError.ACCES without the udev rule.
 *
 * @param {string} path - the /dev/hidraw* node from findDevices()
 * @param {object} [options]
 * @param {number} [options.timeout] - milliseconds to wait for the reply
 * @param {Gio.Cancellable} [options.cancellable]
 * @returns {Promise<number|null>}
 */
export async function queryBattery(path, {timeout = 2000, cancellable = null} = {}) {
    // Opened through GIOChannel to get a read-write fd, then wrapped in
    // pollable streams, so a controller that never answers can be given up
    // on without leaving a thread stuck in read().
    const channel = GLib.IOChannel.new_file(path, 'r+');
    channel.set_flags(GLib.IOFlags.NONBLOCK);
    const fd = channel.unix_get_fd();
    const input = new GioUnix.InputStream({fd, close_fd: false});
    const output = new GioUnix.OutputStream({fd, close_fd: false});

    const local = new Gio.Cancellable();
    // g_cancellable_connect(), not the GObject signal one: it also fires
    // right away when the parent is already cancelled.
    const parentId = cancellable?.connect(() => local.cancel());
    let timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
        timerId = 0;
        local.cancel();
        return GLib.SOURCE_REMOVE;
    });

    try {
        // Report id 0 (none) followed by the 64-byte request.
        const request = new Uint8Array(REPORT_SIZE + 1);
        request[1] = 0x01;
        request[2] = 0x01;
        output.write_bytes(new GLib.Bytes(request), local);

        for (;;) {
            // eslint-disable-next-line no-await-in-loop
            const bytes = await input.read_bytes_async(REPORT_SIZE, GLib.PRIORITY_DEFAULT, local);
            const data = bytes.toArray();
            if (data.length === 0)
                return null;
            if (data.length > BATTERY_BYTE && data[0] === 0x01) {
                const value = data[BATTERY_BYTE];
                return value <= 100 || value === CHARGING ? value : null;
            }
        }
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && !cancellable?.is_cancelled())
            return null;
        throw e;
    } finally {
        if (timerId)
            GLib.source_remove(timerId);
        if (parentId)
            cancellable.disconnect(parentId);
        channel.shutdown(false);
    }
}
