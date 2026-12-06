# GameSir Battery

A GNOME Shell extension that shows the battery of GameSir controllers in the top bar.

GameSir controllers don't report their battery the standard way, so UPower, GNOME Settings and the usual battery extensions never see it. This extension asks the controller directly over its vendor HID channel, the same one GameSir's own apps use. No daemon or system service is involved, only a udev rule that lets your user talk to the controller.

## Supported controllers

| Controller          | Connection        | USB ID      | Status    |
|---------------------|-------------------|-------------|-----------|
| GameSir Nova 2 Lite | 2.4 GHz receiver  | `3537:1098` | Works     |
| GameSir Nova 2 Lite | USB cable         | `3537:100f` | Works     |
| GameSir Nova 2 Lite | Bluetooth         |             | Not supported |

Other GameSir controllers that have the same config channel are picked up too and shown as "GameSir controller". If yours works (see [Testing a controller](#testing-a-controller)), open an issue or a pull request so it can be added here.

## What it shows

- The battery level, with a gamepad icon and the percentage next to it. The indicator only appears while a controller is connected and answering.
- **While charging** the controller hides its level. The extension shows a charging icon with the last level it read, and after 90 minutes on the charger it shows the battery as full. You can change that time or turn it off.
- A notification when the battery drops to 15%.
- A warning icon if a controller is found but the udev rule is missing.

The icon, percentage, position in the top bar, check interval, full-after time and low-battery level can all be changed in the extension's settings.

## Install

Works with GNOME 46 to 49 (tested on 48).

1. Clone it into your extensions folder, named after the extension's uuid:

   ```bash
   git clone https://github.com/ToYoNiX/gamesir-battery.git ~/.local/share/gnome-shell/extensions/gamesir-battery@toyonix.github.io
   cd ~/.local/share/gnome-shell/extensions/gamesir-battery@toyonix.github.io
   ```

2. Install the udev rule. It gives the logged-in user access to GameSir controllers (USB vendor `3537`), which only root has otherwise:

   ```bash
   sudo install -m 644 udev/70-gamesir-battery.rules /etc/udev/rules.d/
   sudo udevadm control --reload-rules
   sudo udevadm trigger --subsystem-match=hidraw
   ```

3. Compile the settings schema:

   ```bash
   glib-compile-schemas schemas
   ```

4. Log out and back in (GNOME Shell only looks for new extensions at login on Wayland), then enable it:

   ```bash
   gnome-extensions enable gamesir-battery@toyonix.github.io
   ```

### Update

```bash
cd ~/.local/share/gnome-shell/extensions/gamesir-battery@toyonix.github.io
git pull
glib-compile-schemas schemas
```

Then log out and back in. If the udev rule changed, install it again as in step 2.

### Uninstall

```bash
gnome-extensions disable gamesir-battery@toyonix.github.io
rm -rf ~/.local/share/gnome-shell/extensions/gamesir-battery@toyonix.github.io
sudo rm /etc/udev/rules.d/70-gamesir-battery.rules
sudo udevadm control --reload-rules
```

## Testing a controller

`tools/query.js` runs the same code as the extension and prints what it finds, without restarting GNOME Shell:

```bash
gjs -m tools/query.js
```

```
/dev/hidraw0: GameSir Nova 2 Lite (3537:1098)
  battery: 62%
```

If a controller shows up as "GameSir controller" and reports a level, it works. Add its product id to `MODELS` in `hid.js` to give it a name.

## How it works

Over USB (cable or the 2.4 GHz receiver), the controller has a vendor HID interface on usage page `0xFF7A` with 64-byte reports and no report IDs. The extension finds it by looking for USB vendor `3537` and that usage page in the report descriptor, which only needs sysfs. Then it opens the interface's `/dev/hidraw*` node:

1. It writes `01 01` padded to 64 bytes, asking for the controller state.
2. It reads replies until one starts with `01`. Reports starting with anything else (`F4`, ...) are input state and are skipped.
3. Byte 18 of the reply is the battery: `0`-`100` is the level in percent, `0xFF` means it is charging.

It checks every 20 seconds, and also right away when a hidraw device is plugged in or removed. A receiver whose controller is off doesn't answer, so the indicator is hidden.
