// L2 level file (LEVELS/LEVELnnn.DAT, FORM type L2LV).
import { parseForm, Reader } from './form.js';

export const SKILLS = ['None', 'Jumper', 'Runner', 'Filler', 'Ballooner', 'Archer', 'Attractor', 'Bomber',
  'Scooper', 'Hopper', 'Skater', 'Kayaker', 'Swimmer', 'Roller', 'MagicCarpet', 'ClubBasher', 'Thrower',
  'Digger', 'Climber', 'Builder', 'Basher', 'Miner', 'Floater', 'LaserBlaster', 'Exploder', 'MagnoBooter',
  'Bazooker', 'Spearer', 'Fencer', 'Stomper', 'Skier', 'Stacker', 'PoleVaulter', 'Mortar', 'Platformer',
  'Diver', 'FlameThrower', 'Superlem', 'Surfer', 'Planter', 'Parachuter', 'Slider', 'RockClimber', 'JetPack',
  'Shimmier', 'Roper', 'Twister', 'SandPourer', 'GluePourer', 'IcarusWings', 'HangGlider', 'Blocker'];

const ARR_WIDTH = [80, 64, 50, 40, 32, 24, 20];

export function parseLevel(bytes, fileName = '') {
  const f = parseForm(bytes);
  if (f.type !== 'L2LV') throw new Error('not a level file');
  let r = new Reader(f.get('L2LH').bytes);
  const h = {};
  h.name = r.str(24).replace(/\0.*$/, '').trim();
  const ids = []; for (let i = 0; i < 8; i++) ids.push(r.u16());
  const amounts = r.bytes(8);
  h.skills = ids.map((id, i) => ({ id, name: SKILLS[id] || `S${id}`, amount: amounts[i] })).filter(s => s.amount > 0 && s.id > 0);
  h.minutes = r.u8(); r.u8(); h.seconds = r.u8(); r.u8();
  h.styleId = r.u16(); h.startX = r.u16(); h.startY = r.u16();
  h.clipLeft = r.u16(); h.clipTop = r.u16(); h.clipRight = r.u16(); h.clipBottom = r.u16();
  h.acceptableLoss = r.u16(); h.releaseRate = r.i16();

  r = new Reader(f.get('L2MH').bytes);
  const mapStyle = r.u16(), arrangement = r.u16();

  const mp = f.get('L2MP').bytes;
  const nCells = mp.length / 4;
  const mdv = new DataView(mp.buffer, mp.byteOffset, mp.length);
  const stride = (ARR_WIDTH[arrangement] ?? 40) + 2;
  const rows = Math.floor(nCells / stride);

  // Level size in tiles (from the scroll clip rect + one screen).
  const W = Math.floor((h.clipRight + 320) / 16);
  const H = Math.floor((h.clipBottom + 160) / 8);
  const cells = new Uint16Array(W * H).fill(0xffff); // tile ids
  const layers = new Uint16Array(W * H);
  // Map data has a 1-column border on the left and 2 rows on top.
  for (let my = 2; my < rows - 2; my++) {
    const ty = my - 2; if (ty >= H) break;
    for (let mx = 1; mx < stride - 1; mx++) {
      const tx = mx - 1; if (tx >= W) break;
      const i = (my * stride + mx) * 4;
      layers[ty * W + tx] = mdv.getUint16(i, true);
      cells[ty * W + tx] = mdv.getUint16(i + 2, false);
    }
  }

  r = new Reader(f.get('L2BO').bytes);
  const objects = [];
  for (let i = 0; i < 64; i++) {
    const id = r.u16(), x = r.i16(), y = r.i16(), rx = r.u16(), ry = r.u16();
    if (id !== 0xffff) objects.push({ id, x, y, rx, ry });
  }
  return { fileName, ...h, mapStyle, arrangement, widthTiles: W, heightTiles: H,
    width: W * 16, height: H * 8, cells, layers, objects };
}
