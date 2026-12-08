# L2Mix — a NeoLemmix-style player for Lemmings 2: The Tribes

L2Mix plays **Lemmings 2: The Tribes** in any modern browser, with NeoLemmix-style comforts:
frame stepping forwards and backwards, rewind, replays and fast forward. You don't need DOSBox
or `L2-FIX`.

**The gameplay is the original game.** L2Mix contains a small purpose-built PC emulator
(8086 CPU, VGA, timer, mouse, DOS file calls). It loads the game's own code modules
(`L2.RKO`, `PROCESS.RKO`, `VGA.RKO` and so on) straight from your Lemmings 2 folder and runs them.
Every skill, object, trap and collision rule works exactly as in the DOS version, because it *is*
the DOS version's code. L2Mix replaces only the tiny `L2.EXE` loader, and it adds the timeline
controls around the game.

No game files ship with L2Mix; it reads **your** copy.

## Running it

Open **`L2Mix.html`** (in this folder) in Chrome, Edge or Firefox. Click
**Choose Lemmings 2 folder…** and pick the folder that contains `L2.RKO`, `VLEMMS.DAT`, `STYLES`
and `LEVELS` (here: `../Lemm2`). The files are kept in the browser's storage, so you only do
this once. Nothing is uploaded.

Developer mode: serve the workspace over HTTP and open `dev.html`. It finds `../Lemm2` by itself:

```sh
cd ..            # the folder that contains both L2Mix and Lemm2
python3 -m http.server 8765
# open http://localhost:8765/L2Mix/dev.html
```

After changing anything in `src/`, rebuild `L2Mix.html` with `node tools/build.mjs`.

## Custom level packs

Fan-made level packs (for example *Lemmings 2: Tribes of Steel* or *Quest from Kieran 2*) are
replacement `LEVELS` folders: `LEVEL000.DAT` to `LEVEL119.DAT`, in the game's tribe order. Click
**Load pack +** above the level list and pick the pack's `.zip` (or its `LEVELnnn.DAT` files), or drop
a zip or folder onto the level list. Each pack gets its own tab next to **Base game**. The files
don't carry a name, so the tab is named after the zip or folder. ✎ renames it and × removes it.
Packs are kept in the browser like the game files. Results are recorded per pack, and replays
remember which pack they belong to.

## Controls

The mouse goes straight to the game, so play it exactly like Lemmings 2. Pick a skill on the
game's panel and click a lemming. Push the mouse against the screen edge to scroll. Use the
game's own nuke, pause, fan and fast-forward buttons. Under the game, L2Mix adds a pixel-art
control strip (frame counter, rewind, step, pause, fast forward, restart, replays) and these keys:

| Input | Action |
|---|---|
| Arrow keys | Scroll (also while paused) |
| 1–8 | Select skill 1–8 on the game's panel |
| Space / P | Pause (L2Mix's own pause) |
| Click while paused | Works as usual (assign skills, pick skills) without the level moving |
| `,` / `.` | Step one frame back / forward |
| `-` / `=` | Skip one second back / forward |
| Backspace (hold) | Rewind |
| F | Fast forward ×4 |
| R | Restart (keeps the replay) |
| M | Sound on/off |
| C | Clear physics view (below) |
| S | Skill shadows on/off (below) |
| Z / X (hold) | Direction select: only pick left-facing (Z) / right-facing (X) lemmings |
| Ctrl+S / Ctrl+O | Save / load replay (`.l2rp`) |
| H | Help |
| Esc | Level select |

A game frame is one pass of the original main loop: 4 VGA refreshes, about 17.5 per second.
The emulation is fully deterministic, so a replay is just the recorded mouse input per frame.
Rewinding restores a snapshot of the whole machine and re-runs the recorded input. As in
NeoLemmix, clicking after rewinding discards the rest of the replay from that point. Scrolling and clicking while paused
run "held" frames: the game handles input as usual, but where its main loop decides whether to
move the lemmings, L2Mix selects the game's own pause button for a moment. Nothing in the level
moves (clock included), yet a click on a lemming assigns the skill right away, like NeoLemmix.
Held frames show up in the frame counter and the replay. While a
replay is playing, your first click takes over.

## Status

- All 120 tribe levels and the practice levels load and play (tested: the first level of every
  tribe, a practice level, skill assignment, nuke and end of level, rewind/replay determinism).
- **Sound:** the game's own AdLib music driver and Sound Blaster effects driver
  (`MUSIC/ADLIB.BIN`, `SBLAST.BIN`, `SBLAST.VOC`) run on an emulated OPL2 FM chip and Sound
  Blaster. L2Mix always uses these two, whatever your `L2.INI` says. Press M to mute. Sound
  pauses with the game and is silent while rewinding or fast-forwarding. The FM synth is
  written from the chip's documentation, so instruments can sound slightly different from a
  real AdLib.
- Levels are played one at a time from the level list. The L2 campaign (map screen, carrying
  survivors between the levels of a tribe, medals) isn't wired up; choose the number of
  lemmings in the menu instead. The original front end (menus and map) isn't emulated.
- The view is the original 320×200 screen, scaled up. There is no zoomed-out whole-level view
  yet.

## How it works

```
src/emu/cpu.js      8086/80186 interpreter
src/emu/vga.js      VGA (mode 13h and planar "mode X", split screen, DAC)
src/emu/rko.js      loader/linker for the game's .RKO modules
src/emu/machine.js  the PC: memory, timer/retrace clock, interrupts, DOS/BIOS/mouse,
                    replacement for the L2.EXE kernel calls, snapshots
src/emu/sound.js    sound hardware: OPL2 ports/timers, Sound Blaster DSP, DMA, IRQ 7
src/emu/opl2.js     OPL2 FM synthesizer
src/emu/mixer.js    turns the hardware log into audio (FM music + effect samples)
src/emu/game.js     boots the game, starts a level, runs one frame at a time
src/emu/session.js  input recording, snapshots, rewind, replays
src/emu/shadow.js   skill shadows (look-ahead in a sandbox copy of the game)
src/emu/shadow-worker.js  runs that look-ahead in a Web Worker
src/data/           decoders for the level list (level names, styles)
src/ui/             browser front end (panel.js: the pixel-art control strip)
tools/              build.mjs (bundles L2Mix.html), emu.mjs / emu-smoke.mjs (headless runs),
                    browser-test.mjs (Chromium smoke test), re/ (disassembly helpers)
```

The `.RKO` format (symbols, exports, a shared data segment, data and code relocations) was worked
out for this project. Data-file knowledge comes from GuyPerfect's *Lemmings 2 File Formats*.

## Skill shadows

As in NeoLemmix, select a skill and point at a lemming: L2Mix shows what the
skill would do before you click.

- white dotted area: terrain the lemming would add (builder's bridge, platformer,
  stacker, filler, glue, plants, ...)
- pink outline, darkened inside: terrain it would remove (basher, miner, digger,
  fencer, bomber's crater, bazooka/mortar/laser hits, ...)
- light blue dots: where the lemming goes (every other frame), for example a
  jumper's or pole vaulter's arc, or a climber going up a wall

Nothing is guessed. A second copy of the emulated game starts from the current
frame, clicks where you are pointing (so the game's own code chooses the lemming
and decides whether it accepts the skill), and runs the game logic ahead with
every other lemming frozen, until the lemming is back to walking and whatever it
made has stopped moving: the terrain stays unchanged and the game's flying fill
pixels (glue, sand, filler) have all landed. A long dig is followed to its end
(the limit is about 2¼ minutes of game time). The shadow is the difference that
one lemming makes. If the click wouldn't give the skill to anyone, there is no
shadow. The look-ahead runs in a Web Worker (`src/emu/shadow-worker.js`), so it
has a processor core to itself and never slows the game; without workers it
falls back to short slices between screen updates. While the level runs, the
shadow is worked out again for newer frames. Press S or the
staircase button to turn shadows off.

## Direction select

Hold **Z** to only select left-facing lemmings, or **X** for right-facing ones
(NeoLemmix's direction select; the arrow keys already scroll in L2Mix). While
held, the strip shows `< LEFT ONLY` / `RIGHT ONLY >` and a small arrow sits
under the cursor. It works in the game's own lemming picker
(PROCESS.RKO `CheckCursor`): lemmings facing the other way are left out, so the
skill goes to the best other lemming under the cursor. It is recorded in
replays.

## Clear physics view

Press **C** (or the checkerboard button) to see the level the way the game's
own code sees it, like NeoLemmix's clear physics mode. It is drawn from the
emulated game's memory, not guessed from the graphics:

- grey checkerboard: terrain (PROCESS.RKO's collision bitmap)
- blue checkerboard: steel (map cells with bit 1000h)
- purple: object trigger areas (traps, the frog, carpets, springs, switches…),
  exactly as the game tests them: some objects only react on one column of
  their area (the object's x + 8 or + 18h), and only that column is drawn
- green: exits; deep blue: water and other deadly areas; pink: other level triggers
- orange: tribe hazard cells (a walker there has a 1-in-4 chance per frame of
  the tribe's own trap death)
- a ring marks one-pixel triggers, with the pixel itself in white (L2's exits
  and the Outdoor frog are single pixels)

Triggers fire when a lemming's foot point (its x, y) is inside them. The
setting is remembered between visits.

## Fixes for bugs in the original game

- **Roper corruption.** When a rope starts, PROCESS.RKO clears 256 bytes at an
  address that is really the rope's length. On DOS that hit nothing important;
  in L2Mix it wiped VGA.RKO's variables, which corrupted terrain (stripes,
  ropes losing their hook) and could end in the game's own "out of blocks"
  halt. L2Mix sends that clear to unused memory instead.
- **Roper corruption, part 2.** When a finished rope is baked into the
  terrain, the game loses track of which rope record it is on and zeroes one
  word of VGA.RKO's data at an address taken from a rope coordinate. That write
  also goes to unused memory now.
- Left alone: when the first trapdoor opens, the game writes the trapdoor's
  frame counter into the boot module's saved DOS state (it reuses a register
  after picking the tribe's music). That only matters when quitting to DOS,
  which L2Mix never does.

These were found by fuzzing every level with random skill assignments while
logging every memory write that lands outside the writing module's own data
and the variables it imports.
- **Bomber fuses in L2Mix's pause.** The game burns fuses in its sprite
  drawing code, which skips them only when the game's own pause is on. L2Mix's
  held frames (clicking or scrolling while paused) now stop fuses too.
- **Game halts.** If the game stops itself on a fatal error, L2Mix pauses on
  the last good frame and shows GAME HALTED - REWIND instead of freezing.

