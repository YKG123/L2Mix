// L2Mix's own control strip, drawn as pixel art at the game's resolution and
// placed directly under the game's skill panel (NeoLemmix-style: an info line
// and a row of icon buttons). Everything here is drawn in code.

export const PANEL_W = 320, PANEL_H = 30;

// 5x7 pixel font, one number per row (bit 4 = leftmost pixel)
export const FONT = {
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0], '/': [1, 1, 2, 4, 8, 16, 16], '.': [0, 0, 0, 0, 0, 12, 12],
  '%': [24, 25, 2, 4, 8, 19, 3], '<': [2, 4, 8, 16, 8, 4, 2], '>': [8, 4, 2, 1, 2, 4, 8], '?': [14, 17, 1, 2, 4, 0, 4], ' ': [0, 0, 0, 0, 0, 0, 0],
};

// Icons: '#' = icon colour
const ICONS = {
  back10: ['#...#....', '#..##...#', '#.###..##', '#####.###', '#########', '#####.###', '#.###..##', '#..##...#', '#...#....'],
  back1: ['......#.#', '.....##.#', '....###.#', '...####.#', '..#####.#', '...####.#', '....###.#', '.....##.#', '......#.#'],
  pause: ['.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.', '.##...##.'],
  fwd1: ['#.#......', '#.##.....', '#.###....', '#.####...', '#.#####..', '#.####...', '#.###....', '#.##.....', '#.#......'],
  fwd10: ['....#...#', '#...##..#', '##..###.#', '###.#####', '#########', '###.#####', '##..###.#', '#...##..#', '....#...#'],
  ff: ['#...#...#....', '##..##..##...', '###.###.###..', '####.###.###.', '#####.###.###', '####.###.###.', '###.###.###..', '##..##..##...', '#...#...#....'],
  restart: ['..#####..', '.#.....#.', '#.......#', '#........', '#.....###', '#......##', '#.....#.#', '.#.......', '..####...'],
  save: ['########.', '#.#####.#', '#.#####.#', '#.......#', '#.......#', '#.#####.#', '#.#...#.#', '#.#...#.#', '#########'],
  load: ['###......', '#..#.....', '#...#####', '#.......#', '#########', '#.......#', '#.......#', '#.......#', '#########'],
  states: ['.#######.', '.#.....#.', '.#.###.#.', '.#.....#.', '.#.###.#.', '.#.....#.', '.#..#..#.', '.#.#.#.#.', '.##...##.'],
  help: ['..####...', '.#....#..', '......#..', '.....#...', '....#....', '....#....', '.........', '....#....', '....#....'],
  sound: ['....#....', '...##..#.', '####.#..#', '#..#..#.#', '#..#..#.#', '#..#..#.#', '####.#..#', '...##..#.', '....#....'],
  phys: ['##..##..#', '##..##..#', '..##..##.', '..##..##.', '##..##..#', '##..##..#', '..##..##.', '..##..##.', '##..##..#'],
  shadow: ['.......##', '.......#.', '.....##..', '.....#...', '...##....', '...#.....', '.##......', '.#.......', '#........'],
  menu: ['#########', '.........', '.........', '#########', '.........', '.........', '#########', '.........', '.........'],
};

export const BUTTONS = [
  { act: 'back10', tip: 'Back 1 second (hold to rewind)' },
  { act: 'back1', tip: 'Back 1 frame' },
  { act: 'pause', tip: 'Pause (clicks and skill keys still work while paused)' },
  { act: 'fwd1', tip: 'Forward 1 frame' },
  { act: 'fwd10', tip: 'Forward 1 second' },
  { act: 'ff', tip: 'Fast forward x4' },
  { act: 'restart', tip: 'Restart, keeping the replay' },
  { act: 'save', tip: 'Save replay' },
  { act: 'load', tip: 'Load replay' },
  { act: 'states', tip: 'Save states: the list' },
  { act: 'sound', tip: 'Sound on/off' },
  { act: 'phys', tip: 'Clear physics view: terrain, steel and trigger areas' },
  { act: 'shadow', tip: 'Skill shadows: point at a lemming with a skill selected to see what it would do' },
  { act: 'help', tip: 'Controls' },
  { act: 'menu', tip: 'Level select' },
];
const BW = 19, BH = 18, BY = PANEL_H - BH - 1;
BUTTONS.forEach((b, i) => { b.x = 3 + i * (BW + 2); b.y = BY; b.w = BW; b.h = BH; });

const rgb = (r, g, b) => 0xff000000 | (b << 16) | (g << 8) | r;
const C = {
  bg: rgb(0, 0, 0), face: rgb(56, 40, 88), hover: rgb(80, 60, 120), light: rgb(140, 112, 184), dark: rgb(20, 12, 36),
  icon: rgb(224, 216, 240), iconDim: rgb(120, 108, 140), on: rgb(248, 208, 48),
  text: [rgb(176, 255, 176), rgb(128, 240, 128), rgb(96, 216, 96), rgb(72, 192, 72), rgb(56, 168, 56), rgb(40, 144, 40), rgb(32, 120, 32)],
  red: [rgb(255, 176, 160), rgb(255, 128, 112), rgb(240, 96, 80), rgb(216, 72, 64), rgb(192, 56, 48), rgb(168, 40, 40), rgb(144, 32, 32)],
  yellow: [rgb(255, 248, 176), rgb(255, 232, 128), rgb(248, 216, 96), rgb(232, 192, 72), rgb(216, 168, 56), rgb(192, 144, 40), rgb(168, 120, 32)],
};

export class Panel {
  constructor() {
    this.buf = new Uint32Array(PANEL_W * PANEL_H);
    this.hover = null; this.pressed = null;
  }
  px(x, y, c) { if (x >= 0 && y >= 0 && x < PANEL_W && y < PANEL_H) this.buf[y * PANEL_W + x] = c; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c); }
  text(s, x, y, ramp = C.text) {
    for (const ch of s.toUpperCase()) {
      const g = FONT[ch] || FONT['?'];
      for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r] & (16 >> c)) {
        this.px(x + c + 1, y + r + 1, C.dark);       // drop shadow
        this.px(x + c, y + r, ramp[r]);
      }
      x += 6;
    }
    return x;
  }
  static textWidth(s) { return s.length * 6; }
  icon(name, cx, cy, col) {
    const ic = ICONS[name], w = ic[0].length, h = ic.length;
    const x0 = cx - (w >> 1), y0 = cy - (h >> 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ic[y][x] === '#') this.px(x0 + x, y0 + y, col);
  }
  button(b, on) {
    const down = this.pressed === b.act;
    this.rect(b.x, b.y, b.w, b.h, this.hover === b.act ? C.hover : C.face);
    const tl = down ? C.dark : C.light, br = down ? C.light : C.dark;
    this.rect(b.x, b.y, b.w, 1, tl); this.rect(b.x, b.y, 1, b.h, tl);
    this.rect(b.x, b.y + b.h - 1, b.w, 1, br); this.rect(b.x + b.w - 1, b.y, 1, b.h, br);
    if (on) { // selected: yellow frame, as the active state reads in NeoLemmix
      this.rect(b.x - 1, b.y - 1, b.w + 2, 1, C.on); this.rect(b.x - 1, b.y + b.h, b.w + 2, 1, C.on);
      this.rect(b.x - 1, b.y - 1, 1, b.h + 2, C.on); this.rect(b.x + b.w, b.y - 1, 1, b.h + 2, C.on);
    }
    this.icon(b.act, b.x + (b.w >> 1) + (down ? 1 : 0), b.y + (b.h >> 1) + (down ? 1 : 0), on ? C.on : C.icon);
  }
  // state: { left, right, rightColor, status, statusColor, on: Set(act) }
  draw(state) {
    this.buf.fill(C.bg);
    this.text(state.left, 2, 2);
    if (state.status) this.text(state.status, 2 + Panel.textWidth(state.left) + 12, 2, C[state.statusColor] || C.yellow);
    if (state.right) this.text(state.right, PANEL_W - Panel.textWidth(state.right) - 2, 2, C[state.rightColor] || C.text);
    for (const b of BUTTONS) this.button(b, state.on.has(b.act));
  }
  hit(x, y) { return BUTTONS.find(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) || null; }
}
