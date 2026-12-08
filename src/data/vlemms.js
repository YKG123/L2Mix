// VLEMMS.DAT (FORM type L2VL): lemming animations, chunks "LMxx".
// Each chunk: u16 count, u16 frameOffsets[count] (relative to chunk start),
// frame = {i16 x, i16 y, u16 ptr, u16 w, u16 h, u16 layerOffsets[4]} + planar data
// (layer offsets relative to the chunk start).
import { parseForm, Reader } from './form.js';
import { decodeLayers } from './sprite.js';

export const ANIM_NAMES = ['Jumper', 'Runner', 'Filler', 'Ballooner', 'Archer', 'Attractor', 'Bomber', 'Scooper',
  'Hopper', 'Skater', 'Kayaker', 'Swimmer', 'Roller', 'MagicCarpet', 'ClubBasher', 'Thrower', 'Digger', 'Climber',
  'Builder', 'Basher', 'Miner', 'Floater', 'LaserBlaster', 'Exploder', 'MagnoBooter', 'Bazooker', 'Spearer',
  'Fencer', 'Stomper', 'Skier', 'Stacker', 'PoleVaulter', 'Mortar', 'Platformer', 'Diver', 'FlameThrower',
  'Superlem', 'Surfer', 'Planter', 'Parachuter', 'Slider', 'RockClimber', 'JetPack', 'Shimmier', 'Roper',
  'Twister', 'SandPourer', 'GluePourer', 'IcarusWings', 'HangGlider', 'Blocker', 'Fall', 'FallSideways', 'Dazed',
  'Dancer1', 'Dancer2', 'Dancer3', 'Dancer4', 'Dancer5', 'Dancer6', 'Dancer7', 'Dancer8', 'Dancer9', 'Dancer10',
  'Dancer11', 'Dancer12', 'ChainSwinger', 'Exiter1', 'Exiter2', 'Exiter3', 'Exiter4', 'Exiter5', 'Exiter6',
  'Exiter7', 'Exiter8', 'Exiter9', 'Exiter10', 'Exiter11', 'Exiter12', 'ClimbInCannon', 'Drowner', 'Splatter',
  'Disintegrater', 'Attractor1', 'Attractor2', 'Attractor3', 'Attractor4', 'Attractor5', 'Attractor6',
  'Attractor7', 'Attractor8', 'Attractor9', 'Attractor10', 'Attractor11', 'UnstuckClimb', 'BellyFall',
  'BacksideFall', 'ClimbInCatapult', 'Slip', 'U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7', 'U8', 'U9', 'U10', 'U11',
  'Shrug', 'PlatformerShrug', 'ClimbOntoLedge', 'Incinerate', 'Airlock', 'Melt', 'Teleport', 'ValveTurner',
  'ClimbFromWater', 'HangDrop', 'RockClimberHangDrop', 'EdgeWobble'];

export function parseVlemms(bytes) {
  const f = parseForm(bytes);
  if (f.type !== 'L2VL') throw new Error('not VLEMMS');
  const anims = [];
  for (const c of f.chunks) {
    if (!c.id.startsWith('LM')) continue;
    const b = c.bytes;
    const r = new Reader(b);
    const n = r.u16();
    const offs = []; for (let i = 0; i < n; i++) offs.push(r.u16());
    const frames = [];
    for (let i = 0; i < n; i++) {
      // offsets are relative to the count word (chunk start)
      const fr = new Reader(b, offs[i]);
      const x = fr.i16(), y = fr.i16(); fr.u16();
      const w = fr.u16(), h = fr.u16();
      const lo = [fr.u16(), fr.u16(), fr.u16(), fr.u16()];
      frames.push({ x, y, w, h, pix: decodeLayers(b, w, h, lo) });
    }
    anims.push({ chunk: c.id, frames });
  }
  anims.forEach((a, i) => { a.name = ANIM_NAMES[i] || `A${i}`; });
  return anims;
}
