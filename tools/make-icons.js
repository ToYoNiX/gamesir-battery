// Writes the top bar icons into icons/: a gamepad that fills up from left to
// right with the battery level, in steps of 10, with and without the
// charging bolt. They are symbolic icons, so GNOME paints them in the top
// bar's text color. Run from the repo root after changing the shapes:
//
//   gjs -m tools/make-icons.js

import Gio from 'gi://Gio';

// The gamepad body with its two grips.
const BODY = 'M4.5 3H11.5C13.5 3 14.6 4.2 15 6.5L15.6 11C15.9 13 14.3 14 13 13.2L10.8 10.5H5.2L3 13.2C1.7 14 0.1 13 0.4 11L1 6.5C1.4 4.2 2.5 3 4.5 3Z';
// Cut out of it: the d-pad and two buttons, or while charging a lightning
// bolt, big enough to read at 16px.
const BUTTONS = [
    'M4 5.2h1.1v1.2h1.2v1.1H5.1v1.2H4V7.5H2.8V6.4H4Z',
    'M11.3 5.2a0.8 0.8 0 1 0 0.01 0Z',
    'M12.9 6.8a0.8 0.8 0 1 0 0.01 0Z',
].join('');
const BOLT = 'M9.5 3.6L5.8 7.6H7.9L6.7 10.3L10.4 6.3H8.3Z';

// Left and right edges of the pad, the fill goes from one to the other.
const LEFT = 0.3;
const RIGHT = 15.7;

function svg(level, charging) {
    const body = BODY + (charging ? BOLT : BUTTONS);
    const width = (RIGHT - LEFT) * level / 100;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
  <defs><clipPath id="level"><rect x="0" y="0" width="${(LEFT + width).toFixed(2)}" height="16"/></clipPath></defs>
  <path d="${body}" fill-rule="evenodd" opacity="0.35"/>
  <path d="${body}" fill-rule="evenodd" clip-path="url(#level)"/>
</svg>
`;
}

const dir = Gio.File.new_for_path('icons');
try {
    dir.make_directory_with_parents(null);
} catch (e) {
    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
        throw e;
}

const encoder = new TextEncoder();
const write = (name, text) => dir.get_child(name).replace_contents(encoder.encode(text),
    null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);

for (let level = 0; level <= 100; level += 10) {
    write(`gamesir-battery-${level}-symbolic.svg`, svg(level, false));
    write(`gamesir-battery-${level}-charging-symbolic.svg`, svg(level, true));
}
// Level not known yet (charging since before the extension saw it).
write('gamesir-battery-missing-symbolic.svg', svg(0, false));
write('gamesir-battery-missing-charging-symbolic.svg', svg(0, true));
print(`icons written to ${dir.get_path()}`);
