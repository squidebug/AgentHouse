// The mark on the app's taskbar button for sessions that wait for the user:
// how many, on a small disc. Drawn here pixel by pixel, so that no picture per
// number and no drawing library is needed; Electron takes the pixels as they are.

/** The picture's side in pixels: twice the 16 the taskbar shows it at, for a screen that is scaled. */
export const BADGE_SIZE = 32;
// The page's color for what waits for the user, as its dark theme has it, and a brown dark enough to be
// read on it. (That one is the badge's own: the page writes in the first color, never on it.)
const DISC = [0xff, 0xb7, 0x7c];
const INK = [0x3b, 0x1d, 0x00];

// Digits five dots wide and seven high, a row a string.
const GLYPHS: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
};

/** What the disc says for a number: itself up to nine, `9+` beyond, since two digits are as much as fits. */
export const badgeText = (count: number): string => (count > 9 ? '9+' : String(Math.max(0, Math.floor(count))));

/**
 * The disc with the number on it, as BADGE_SIZE rows of BADGE_SIZE pixels:
 * four bytes each, blue, green, red and how solid, the colors already weighed
 * by that last one (what Electron's `createFromBitmap` reads).
 */
export function badge(count: number): Buffer {
  const text = badgeText(count);
  // One digit three pixels a dot; two of them two pixels a dot, a dot's width apart.
  const dot = text.length === 1 ? 3 : 2;
  const width = text.length * 5 * dot + (text.length - 1) * dot;
  const left = Math.round((BADGE_SIZE - width) / 2);
  const top = Math.round((BADGE_SIZE - 7 * dot) / 2);
  const inked = (x: number, y: number): boolean => {
    const column = Math.floor((x - left) / dot);
    const row = Math.floor((y - top) / dot);
    if (column < 0 || row < 0 || row >= 7) return false;
    const glyph = GLYPHS[text[Math.floor(column / 6)] ?? ''];
    return column % 6 < 5 && glyph?.[row]?.[column % 6] === '1';
  };
  const pixels = Buffer.alloc(BADGE_SIZE * BADGE_SIZE * 4);
  const middle = BADGE_SIZE / 2;
  for (let y = 0; y < BADGE_SIZE; y += 1) {
    for (let x = 0; x < BADGE_SIZE; x += 1) {
      // How much of the pixel the disc covers: sixteen points of it, so that its edge is not a staircase.
      let covered = 0;
      for (let i = 0; i < 16; i += 1) {
        const dx = x + ((i % 4) + 0.5) / 4 - middle;
        const dy = y + (Math.floor(i / 4) + 0.5) / 4 - middle;
        if (dx * dx + dy * dy <= middle * middle) covered += 1;
      }
      const alpha = covered / 16;
      const [red, green, blue] = inked(x, y) ? INK : DISC;
      const at = (y * BADGE_SIZE + x) * 4;
      pixels[at] = Math.round(blue! * alpha);
      pixels[at + 1] = Math.round(green! * alpha);
      pixels[at + 2] = Math.round(red! * alpha);
      pixels[at + 3] = Math.round(255 * alpha);
    }
  }
  return pixels;
}
