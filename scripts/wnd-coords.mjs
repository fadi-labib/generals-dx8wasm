// SPDX-License-Identifier: GPL-3.0-or-later
// Resolve a Generals UI gadget to canvas coordinates by reading the game's OWN layout files.
//
// Why this exists: every capture harness so far hardcodes pixel coordinates read off a
// screenshot (see the comment block in options-roundtrip-test.mjs). That works, but each
// coordinate is a magic number valid only for one window size and one shell layout, and
// finding a new one costs a boot, a capture, and a human squinting at a PNG. Tier D needs
// coordinates for the save dialog, the replay menu and the lobby, which is a lot of squinting.
//
// The game already knows where its buttons are. `.wnd` files are PLAIN TEXT and carry, per
// gadget:
//
//     SCREENRECT = UPPERLEFT: 128 52,
//                  BOTTOMRIGHT: 692 517,
//                  CREATIONRESOLUTION: 800 600;
//     NAME = "PopupSaveLoad.wnd:SaveLoadMenu";
//
// so a gadget's centre is derivable, in the layout's creation resolution, by name.
//
// THE TRANSFORM IS THE UNTRUSTWORTHY PART, and it is why this module reports its assumptions
// instead of hiding them. The engine does not simply scale 800x600 up to the canvas: this port
// pillarboxes wide canvases (DX8Wrapper::Pillarbox_*), so the UI occupies a 4:3 region centred
// horizontally, and screenshots come back shorter than the requested window height (1280x800
// requested -> 1280x713 captured, per scripts/cap-shot.mjs). `toCanvas` implements the 4:3
// pillarbox mapping, and `calibrate()` exists so a caller can CHECK that mapping against a
// coordinate already known to work rather than trusting it. If a future shell layout or a
// non-pillarboxed path breaks the assumption, calibrate() is what will say so.
import { readFileSync } from 'node:fs';

// Parse every gadget in a .wnd file. Returns Map<gadgetName, {x,y,w,h,resW,resH}> in the
// layout's own creation resolution. Gadget name is the part after "file.wnd:", because that
// is what the engine's callbacks use and what a harness author will be looking for.
export function parseWnd(path) {
  const text = readFileSync(path, 'latin1');
  const out = new Map();
  // Walk SCREENRECT/NAME pairs in order. A WINDOW block always states SCREENRECT before NAME,
  // so pairing "most recent rect" with each name is correct and avoids needing a real parser
  // for a format with nested CHILD blocks.
  const re = /SCREENRECT\s*=\s*UPPERLEFT:\s*(-?\d+)\s+(-?\d+)\s*,\s*BOTTOMRIGHT:\s*(-?\d+)\s+(-?\d+)\s*,\s*CREATIONRESOLUTION:\s*(\d+)\s+(\d+)\s*;|NAME\s*=\s*"([^"]*)"/g;
  let pending = null, m;
  while ((m = re.exec(text)) !== null) {
    if (m[1] !== undefined) {
      const [x0, y0, x1, y1, resW, resH] = m.slice(1, 7).map(Number);
      pending = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, resW, resH };
    } else if (pending) {
      const full = m[7];
      const name = full.includes(':') ? full.slice(full.indexOf(':') + 1) : full;
      // First rect wins for a given name: a .wnd may reuse a name in a header template.
      if (!out.has(name)) out.set(name, { ...pending, fullName: full });
      pending = null;
    }
  }
  return out;
}

// Map a point from a layout's creation resolution onto canvas pixels.
//
// The shell UI is stretched to fill the canvas with each axis scaled INDEPENDENTLY — it is not
// pillarboxed and the aspect ratio is not preserved. That is measured, not assumed: the first
// version of this function implemented a uniform-scale-plus-pillarbox mapping (reasonable, since
// this port does pillarbox the 3D view — DX8Wrapper::Pillarbox_*), and calibrate() against the
// one empirically known coordinate rejected it immediately:
//
//   ButtonOptions centre (644,254) @800x600, canvas 1280x713, known-good click 1029,301
//     uniform + pillarbox -> 930,302   X off by 99 px
//     independent stretch -> 1030,302  within 1 px, rounding
//
// So the pillarbox applies to the 3D scene, not to the shell's gadget layout. Keep calibrate()
// in any harness that uses this: it is what turns a wrong assumption into a loud failure rather
// than clicks landing in empty space.
export function toCanvas({ x, y, resW, resH }, canvasW, canvasH) {
  const scaleX = canvasW / resW, scaleY = canvasH / resH;
  return { x: Math.round(x * scaleX), y: Math.round(y * scaleY), scaleX, scaleY };
}

// Centre of a named gadget, in canvas pixels — what you hand to clickAt().
export function gadgetCenter(gadgets, name, canvasW, canvasH) {
  const g = gadgets.get(name);
  if (!g) {
    const near = [...gadgets.keys()].filter(k => k.toLowerCase().includes(name.toLowerCase()));
    throw new Error(`gadget ${name!==undefined?JSON.stringify(name):name} not found` +
      (near.length ? `; similar names: ${near.slice(0, 8).join(', ')}` : ''));
  }
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, canvasW, canvasH);
}

// Check the transform against a coordinate that is already known to work, so a harness can
// fail loudly on a layout change instead of clicking into empty space. Returns the pixel
// distance between predicted and expected.
export function calibrate(gadgets, name, canvasW, canvasH, expected) {
  const got = gadgetCenter(gadgets, name, canvasW, canvasH);
  const dist = Math.hypot(got.x - expected.x, got.y - expected.y);
  return { got, expected, dist };
}

// CLI: node scripts/wnd-coords.mjs <file.wnd> [canvasW canvasH] [nameFilter]
// Prints every gadget with its canvas centre — the fast way to find what to click.
if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, w = '1280', h = '713', filter] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node scripts/wnd-coords.mjs <file.wnd> [canvasW canvasH] [nameFilter]');
    process.exit(2);
  }
  const gadgets = parseWnd(file);
  const cw = Number(w), ch = Number(h);
  console.log(`${gadgets.size} gadgets in ${file}; canvas ${cw}x${ch}`);
  for (const [name, g] of gadgets) {
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const c = toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, cw, ch);
    console.log(`  ${String(name).padEnd(34)} rect ${String(g.x).padStart(4)},${String(g.y).padStart(4)} ` +
                `${String(g.w).padStart(4)}x${String(g.h).padStart(4)} @${g.resW}x${g.resH}  ` +
                `-> canvas ${String(c.x).padStart(5)},${String(c.y).padStart(4)}`);
  }
}
