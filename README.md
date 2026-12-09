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

Play it online at **https://ykg123.github.io/L2Mix/**, or download `L2Mix.html` and open it from
disk: it's a single self-contained file. Either way the game files never leave your computer.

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

After changing anything in `src/`, rebuild `L2Mix.html` with `node tools/build.mjs`. Every push to
`main` rebuilds it and publishes it on GitHub Pages (`.github/workflows/pages.yml`).

## Custom level packs

Fan-made level packs (for example *Lemmings 2: Tribes of Steel* or *Quest from Kieran 2*) are
replacement `LEVELS` folders: `LEVEL000.DAT` to `LEVEL119.DAT`, in the game's tribe order. Above the
level list, **Load pack +** asks what to pick (a browser's file picker shows either folders or files):

- **Folder…** loads a pack's folder, or a folder that holds several packs (as subfolders or
  zips, a few levels deep): each pack gets a tab.
- **Zips or level files…** loads one or more `.zip` files (one tab each), or a pack's `LEVELnnn.DAT` files.
- Or drop zips and folders onto the level list.

The pickers open where you last picked something (in Chrome and Edge; other browsers do this themselves).
Each pack gets its own tab next to **Base game**. The files don't carry a name, so the tab is named
after the zip or folder. ✎ renames it and × removes it. Packs are kept in the browser like the game
files. Results are recorded per pack.

To update a pack after changing it, load its folder or zip again: a pack with the same name as a tab
goes into that tab (your results stay with it), and L2Mix says which levels changed.

**Recheck replays…** plays replay files on the levels of the open tab as they are now, to check that
a pack is still solvable after changes. Pick some `.l2rp` files or a folder of them (subfolders
included). Each replay plays on the level with the number it was made on (its `LEVELnnn.DAT`), in a
second copy of the game, so a level you left stays as it is. Each replay runs to the end of the level
as the game decides it: everyone saved or gone, or the time up. A replay that stops halfway (its last
click long before the end) still runs until the clock reaches zero, which can take a while: the bar
shows the clock, and **Skip** moves on to the next replay. The results come up in a list: how many
lemmings each replay saved (✓ all, yellow some, ✗ none), with a note when the time ran out or the
replay was skipped, and a warning when a replay was made on a level with another name or on one the
tab doesn't have. Click a row to watch that replay. Your results on the level list aren't changed.

Replays work like NeoLemmix's: a replay plays on whatever level you load it on, and the matching
is up to you, so a replay still works after someone fixes a different level of the pack (or this
one, if the fix doesn't change the route). **Load replay…** on the level list opens the level it was
made on when you have a level with the same number and name; otherwise it asks you to click the
level to play it on. Ctrl+O during a level plays the replay on that level, after asking if the
replay names a different one.

## Playtesting a level

To try a level you're making (with a Lemmings 2 level editor, say), you don't need a pack:

- **Open level file…** on the level list, or drop one `.DAT` file onto the level list or the game.
- From the command line, or as an editor's "test" command:
  `node tools/playtest.mjs path/to/level.dat [--game path/to/Lemm2]`. It serves L2Mix on
  `http://127.0.0.1:8642/` and opens the level in your browser. Running it again while it's
  still running sends the new level to the L2Mix tab it opened, without opening another tab. The same
  level again restarts it in its new form with your replay. `playtest.mjs` needs
  [Node.js](https://nodejs.org) and `L2Mix.html` in the same folder or the folder above it; both are on
  the website (`https://ykg123.github.io/L2Mix/playtest.mjs`).

  In **Tiled**: *File → Commands → Edit Commands…*, add a command with executable `node` and
  arguments `/path/to/playtest.mjs "%mapfile" --game /path/to/Lemm2`, and tick *Save map before
  executing*. `%mapfile` is the file Tiled saves: if your map is a `.tmx` that you export to `.DAT`,
  put the exported file's path there instead. Give it a shortcut, and one key press saves and plays
  the level.

Restart (**R**) reads the file again. If it changed, the level starts over in its new form and
keeps your replay, so: save in the editor, press R, and try again. (For a file you opened or
dropped, re-reading works in Chrome and Edge. Other browsers may not let a page read a file again:
if R says LEVEL UNCHANGED or FILE UNREADABLE there, open the file again.) The level plays in its tribe's first slot, or in its own slot if it's named `LEVELnnn.DAT`.
Results for these levels aren't recorded.

The command-line server is a separate address from `L2Mix.html` on disk, so the browser asks for
the Lemmings 2 folder once more there, unless you pass `--game`.

## Controls

The mouse goes straight to the game, so play it exactly like Lemmings 2. Pick a skill on the
game's panel and click a lemming. Push the mouse against the screen edge to scroll. Use the
game's own nuke, pause, fan and fast-forward buttons. Under the game, L2Mix adds a pixel-art
control strip (frame counter, rewind, step, pause, fast forward, restart, replays) and these keys:

| Input | Action |
|---|---|
| Arrow keys | Scroll (also while paused) |
| 1–8 | Select skill 1–8 on the game's panel |
| W | Select the fan on the game's panel |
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
| Q | Save state (below) |
| E | Load state: the one last saved or loaded |
| T | Save state list |
| H | Controls |
| Esc | Level select. A level you haven't finished stays as you left it: **Resume** on the level list (or Esc again) goes back to it |

These are the defaults. Every key can be changed in **Controls** (H, or the button on the level
list): + adds a key, × removes one. Any key works, with or without Ctrl/Alt/Shift, and so do a
modifier on its own (say Left Shift for direction select) and the middle, back and forward mouse
buttons. A key does one thing, so giving it to another action moves it. The bindings are kept in
the browser.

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
src/ui/             browser front end (panel.js: the pixel-art control strip, keys.js: key bindings)
tools/              build.mjs (bundles L2Mix.html), emu.mjs / emu-smoke.mjs (headless runs),
                    browser-test.mjs (Chromium smoke test), playtest.mjs (play one level
                    file from the command line), re/ (disassembly helpers)
```

The `.RKO` format (symbols, exports, a shared data segment, data and code relocations) was worked
out for this project. Data-file knowledge comes from GuyPerfect's *Lemmings 2 File Formats*.

## Save states

Press **Q** to save the moment you're at, and **E** to go straight back to it. There are 5
slots: Q fills the next free one, and when all are full it replaces the oldest. **T** (or
the bookmark button on the strip) opens the list: each state with a picture of the screen,
its frame, the clock and how many lemmings are out and in. Click one to load it, ⤓ to save the
current moment over it, × to delete it, or an empty slot to save there. E loads the highlighted
state: the one you saved or loaded last.

A state is the whole emulated machine at that frame plus the replay as it was then, so loading
one also brings back the replay: a state saved while you were rewound in a replay plays the rest
of that replay on from there, until you click. Rewinding works as usual after a load.

Loading never loses anything: where you were goes into the ↶ entry at the bottom of the list,
and clicking it takes you back (it swaps with where you are, so you can go back and forth).

States aren't files and aren't kept: they last while you play this level. Leaving with Esc and
coming back with Resume, restarting (R) or Retry keep them; playing a level from the level list
(this one too), going on to the next level, or an opened level file being reloaded after a
change drops them.

## Skill shadows

As in NeoLemmix, select a skill and point at a lemming: L2Mix shows what the
skill would do before you click.

- white dotted area: terrain the lemming would add (builder's bridge, platformer,
  stacker, filler, glue, plants, ...)
- pink outline, darkened inside: terrain it would remove (basher, miner, digger,
  fencer, bomber's crater, bazooka/mortar/laser hits, ...)
- light blue dots: where the lemming goes (every other frame), for example a
  jumper's or pole vaulter's arc, or a climber going up a wall
- orange dotted line: the flight of what it fires or throws (spear, rock,
  arrow, rocket, mortar shell, a roper's hook)

**Ropers and archers** wait for a second click that fires the rope or the arrow
toward the cursor. While one is waiting (or still getting its rope gun or bow
ready, which takes it 15 to 20 frames after the skill is given), the shadow follows the mouse anywhere
on the level and shows where a click right there would send the shot. A red ✕
means the game won't fire in that direction, so the click would be wasted (the
lemming has a limited number of tries). Clicking while paused fires too: the level
moves on by one frame, because the lemming only reads the click in a frame where
it moves, or, if it's still getting ready (the game would ignore the click then),
until it's ready, so the shot goes where its shadow showed.

Nothing is guessed. A second copy of the emulated game starts from the current
frame, clicks where you are pointing (so the game's own code chooses the lemming
and decides whether it accepts the skill), and runs the game logic ahead with
every other lemming frozen, until the lemming is back to walking and whatever it
made has stopped moving: the terrain stays unchanged, the game's flying fill
pixels (glue, sand, filler) have all landed, and its projectiles (a bazooka's
rocket, a mortar's shell, ...) have hit something, however far they fly.
Other lemmings are frozen, but a projectile someone else already fired keeps
flying, so a hole it makes shows up in the shadow too. A long dig is followed to its end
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
- entrance hatches as they look in the game, with a white arrow where the
  lemmings drop out
- teleporters get a numbered badge: a lemming entering one comes out of the
  other one with the same number, in both directions. The game pairs them by
  level order: the 1st and 2nd teleporter in the level, the 3rd and 4th, and so
  on, up to 10. "?" marks one without a partner, so level makers can see a
  broken pairing at a glance: an 11th or later teleporter does nothing, and the
  last of an odd number sends lemmings to whatever the game's table holds after
  it (nothing sensible).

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
- **Skier trails.** The skis are drawn straight into the screen page, and the
  game notes which 8x8 cells to repaint afterwards. A left-facing ski just past
  the right edge of the screen could be drawn beyond the end of its line, into
  the next line's hidden left margin, where nothing repaints it. Scrolling then
  brings it into view as a stray line hanging in the sky. This is in the DOS
  game too. L2Mix now clips the skis there, which changes nothing you can see.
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

