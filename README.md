# DEAD END

A first-person horror maze game that runs in the browser. Find the keys, open the door, and don't let it hear you.

DEAD END is a ground-up web remake of **Maze-Hunt**, an earlier Unity project by the same author. It keeps the core idea (a procedural maze, keys to collect, an exit door, a creature that hunts you) and rebuilds everything else for the browser with Three.js and TypeScript.

The production build is a **single self-contained HTML file** (about 1.5 MB). Scripts, styles, textures and sounds are all inside it. It needs no server, CDN or network connection.

## Play

[Play Dead End in your browser](https://jm-2023.github.io/Dead-End/). Choose **Tutorial** to learn the controls or **Enter the maze** to start a ranked run.

To run it locally:

```bash
npm install
npm run dev
```

Then open http://localhost:5199. Use a desktop browser with a mouse for the full experience. Touch devices get on-screen controls.

The title screen offers two ways in:
- **Tutorial:** a short, safe level that teaches one thing at a time. It covers looking and moving, the flashlight, crouching, supplies, keys, blinking through a wall, hiding from the creature, and the exit. The creature in it cannot kill you. Each instruction is written on a scrap of paper; finished steps are crossed out and counted in tally marks.
- **Enter the maze:** a ranked run under your name (see below).

### Runs and the leaderboard

- Type your name on the title screen (or in the pause menu during a run). Each name is its own player on the board.
- A run is one life: three hearts carried from maze to maze. It ends when the creatures catch you, or when you end it from the pause menu or a results screen.
- The difficulty is fixed, not random and not chosen: every run goes down the same sequence of mazes on the same curve, so runs compare fairly. Level 1 is a 7x7 maze with one slow, short-sighted creature. Each level after it is larger, with fewer loops, fewer lamps, more keys and more creatures, which move faster, see further and hunt more often. The curve flattens out at level 11 (22x22 cells).
- The leaderboard ranks each name by its best run: the most levels escaped, then the shortest total play time. A run is saved as it goes, so it counts even if the tab is closed.
- Everything stays on this computer, in the browser's local storage. Names keep to plain English characters.

To make the single-file build:

```bash
npm run build
```

The result is `dist/index.html`. Serve it with `npm run preview`, or host it on any static host, such as GitHub Pages.

## Controls

| Action | Keyboard / mouse | Touch |
| --- | --- | --- |
| Move | `W A S D` or arrow keys | Left stick |
| Look | Mouse (click the game to capture it) | Drag on the right side |
| Sprint | `Shift` | Push the stick to the edge |
| Crouch | `C` | Crouch button |
| Jump | `Space` | |
| Open the exit door | `E` | Door button |
| Blink (short teleport, goes through walls) | Hold `F` to aim, release to go | Blink button |
| Flashlight | `Q` or right-click | Light button |
| Use a cryo charge | `G` | Cryo button |
| Map | `M` or `Tab` | Map button |
| Pause | `Esc` or `P` | |

If the browser refuses pointer lock (some embedded frames do), the game switches to drag-to-look: hold the left mouse button and drag.

## Features

### The maze
- Every level is a new procedural maze, built with a recursive backtracker. Part of the dead ends are then opened into loops ("braiding"), so you can escape a chase by running in a circle. There are also small rooms and a start room.
- The maze is split into areas with their own look, so it reads as a place: brick service tunnels, an abandoned hospital ward with tiled walls, and raw industrial concrete. Area names are stencilled at their entrances.
- Each area is dressed to match:
  - Tunnels: slatted crates, steel drums, gas cylinders, shelving.
  - Ward: tube-frame beds (some with a body under the sheet), wheelchairs, drip stands, body bags.
  - Concrete: lockers, filing cabinets, desks with a CRT still showing static.
- There are also bodies slumped under tarps, ritual circles of candles, writing on the walls, swinging lamps, chains, and sparking wires.
- Levels grow from 7x7 to 22x22 cells, with more keys and more creatures (see the curve in `config.ts`).
- A fog-of-war map shows only what you have seen.

### The creature
- Its body is sculpted in code from signed distance fields and meshed into skinned meshes on one skeleton. Skin is stretched over a ribcage, spine and shoulder blades. The head is meshed separately at a much finer resolution and built like a real skull under shrunken skin: a heavy brow over deep orbits with lidded, clouded eyes, a rotted-away nose, hollow temples and cheeks under the cheekbones, and long, uneven, yellowed teeth in receded gums, on a jaw hinged at the ear. All of its animation is procedural: gait, roar, sniffing, stagger, the clawing strike, and crouching to feed.
- Its AI has eight states: patrol, investigate, alert, chase, attack, recover, search and stunned.
- **Sight:** it has a field of view and an awareness meter. Its sight range depends on your flashlight and on whether you are crouching. Shining the light at it gets its attention.
- **Hearing:** sound travels through the corridors, measured as distance along the maze. Sprinting, landing, blinking and rattling the locked door all make noise.
- It keeps a slow "hunter instinct" that drifts it toward you over time, so hiding forever does not work.
- Attacks have a wind-up and can be dodged. It keeps arm's length when it strikes, and never walks through you or stands inside you.
- When it hits you, you are knocked back and stagger, your view is wrenched toward it, and the torch swings in your hand and cuts out for a moment.
- After a hit you get a fair chance to get away. For 3 seconds nothing can hurt you and you can sprint without tiring. The creature that hit you will not strike again for 5 seconds: it stalks you from a couple of metres away, moving at half speed at first and picking up again over the last 2 seconds. However deep the level, a chasing creature is never faster than you at a sprint.
- If it kills you, the torch falls from your hand. You end up on your back on the floor, looking up at it as it crouches over you, lit from below by the torch on the ground.
- Its eye colour tells you its mood: amber means it is wandering, orange means it is searching, and red means it is coming for you.

### Survival tools
- **Stamina:** sprinting tires you out. Run dry and you are winded for a moment.
- **Blink:** a short teleport on a cooldown. Hold to see where you will come out, even on the other side of a wall. It never lands you inside a wall or a prop. It is loud.
- **Flashlight:** it lets you see, but it also lets you be seen. The battery drains over time.
- **Pickups:**
  - Batteries recharge the flashlight.
  - Cryo charges freeze nearby creatures.
  - Adrenaline gives ten seconds of tireless running.
  - Med kits restore a heart.
- **Heart monitor:** an ECG line tracks your pulse, which rises when the creature is close. The heartbeat you hear follows it.

### Presentation
- Textures (brick, tile, concrete, wood, rust and cloth) are generated in code when the game loads, with normal maps for lighting detail.
- The light is the flashlight and old fittings: tired twin-tube fluorescents with louvre grilles (some hanging on chains, some with a dead or dangling tube) and bare bulbs in wire cages. All of them give plain warm or neutral white, and many flicker or are dying. There are no coloured glows.
- Keys and supplies are real objects lying on the floor. They glint when your torch beam crosses them.
- The exit has a caged work lamp over it, which stutters while the door is locked and burns steady once it opens.
- In first person you see your own hand holding the torch. It sways with your stride and lags behind fast turns. In Photoreal, it picks up the colour and shadows of nearby lamps and the light returning from the torch beam.
- The flashlight has an auto-iris, like a real eye. It dims when the beam lands on something close, so a wall or a face right in front of you is not blown out.
- Props have bevelled edges and soft contact shadows where they meet the floor. Bodies under sheets and body bags are sculpted, not built from boxes.
- A post pass adds tone mapping, colour grading, chromatic fringing, a blink warp, a fear wobble, a hurt flash and film grain. In Photoreal it also adds ambient occlusion and bloom (see below). Exponential fog and drifting dust in the beam limit how far you can see.
- **The director:** when nothing is hunting you, it stages something now and then: footsteps behind you, a distant bang, a burst of sparks, a blackout, a whisper, breathing, or a glimpse of the creature at the end of a corridor that is gone when you get close. None of it can hurt you.
- The audio is positional, using HRTF panning. Walls muffle sounds that are behind them, and corridors add reverb. The creature's voice uses the author's own recordings, with several takes of each sound so it rarely repeats itself. Between growls it breathes, louder and faster in a chase. Footsteps change with the floor (brick, tile or concrete), and the tunnels keep up a slowly shifting drone with distant noises: pipes, chains, rats, knocking, falling grit.
- When you die the creature feeds briefly and then goes quiet. The maze fades out behind the result screen, so nothing keeps playing under it.
- Settings cover mouse sensitivity, invert Y, field of view, graphics quality, frame rate limit, volume and head bob.

### Graphics quality and heat
Three graphics levels can be switched at any time in Settings, and take effect at once:
- **Low:** for older machines. Lower resolution, no shadows and no multisampling.
- **Normal (default):** the standard look, tuned to run cool.
- **Photoreal:** adds on top of Normal:
  - Ambient occlusion (soft darkening where surfaces meet) and a gentle bloom on bright bulbs.
  - Chipped blocks, recessed mortar and tile joints show relief and shade their recesses as the beam moves across them.
  - Damp surfaces darken. Standing water reflects visible parts of the corridor, with stronger reflections when viewed at a shallow angle.
  - The torch projects its reflector and lens pattern. Light that strikes the walls, floor or ceiling spills back into the room with the colour of that surface.
  - Up to three nearby lamps cast shadows across walls, props and the hand holding the torch. Fluorescent fittings spread light along the length of their tubes.
  - Finger joints and nail beds respond differently to a lamp. Fingers cast contact shadows onto the cut metal grip, and the worn aluminium rims catch narrow highlights as you turn.
  - The creature's skin is wrinkled and blotched, with a faint damp sheen.

To keep the machine cool, the game never draws more frames than it needs:
- Frames are capped at 60 per second by default. The limit can be set to 30 (coolest) or turned off.
- Menus and the title screen draw at 30 frames per second, and a paused game at 5.
- Each quality level has a pixel budget, so a large or very sharp screen does not multiply the work.
- In Photoreal, the resolution lowers itself if the GPU cannot keep up, and recovers when it can.
- A lamp's shadows are only redrawn when something it can see has moved, so nothing changes on screen. Movement entirely behind walls does not count. The torch's shadows are not drawn while it is off.

An earlier build on an Apple M4 Max with a 1280 x 720 Retina window used about 23% of the GPU in Normal and 9% in Low at 60 fps.

## Project layout

```
index.html              Markup for the HUD, menus and touch controls
src/
  main.ts               Entry point: WebGL check, boot
  game.ts               Game loop, level flow, state machine, glue
  config.ts             All tuning numbers: world, player, noise, monster, and the run's difficulty curve
  leaderboard.ts        Local runs and the leaderboard: names, ranking, storage
  rng.ts                Seeded random numbers
  tutorial.ts           The tutorial level and its step-by-step objectives
  world/
    maze.ts             Maze generation, tile grid, collision, line of sight
    nav.ts              Distance fields and steering (Dijkstra)
    zones.ts            Splits the maze into tunnels, ward and concrete areas
    mazeMesh.ts         Merged wall/floor/ceiling geometry, pipes
    textures.ts         Procedural PBR textures
    decals.ts           Painted writing, blood, handprints, stencils, CRT static
    dressing.ts         Places and builds the props in every area
    propkit.ts          Bevelled boxes, lathe shapes, contact shadows, sculpted bodies
    fixtures.ts         Light fittings: fluorescent tubes, caged bulbs
    props.ts            Keys, pickups, lamps, exit door, claw marks
    sight.ts            What a lamp can see past the walls, for skipping shadow redraws
  entities/
    player.ts           Movement, stamina, blink, health, hit reaction, camera
    creature.ts         Sculpted creature model and procedural animation
    monster.ts          Creature AI
  render/
    sdf.ts              Signed distance shapes and a clipped surface-nets mesher
    viewmodel.ts        The hand and torch seen in first person
    post.ts             HDR post pass: ambient occlusion, bloom, tone mapping, grading, lens effects
    surface.ts          Photoreal material detail: parallax relief, micro detail, wet patches, skin
    dust.ts             Dust drifting in the flashlight beam
    shadowWatch.ts      Skips shadow map redraws that would draw the same picture
  systems/
    audio.ts            WebAudio: positional emitters, reverb, synthesised sounds
    director.ts         Scares staged while nothing is hunting you
    input.ts            Keyboard, mouse, pointer lock, touch
  ui/
    ui.ts               HUD, menus, settings, ECG monitor
    map.ts              Fog-of-war map
  style.css             All styles
assets/audio/           The author's sound clips (MP3)
scripts/convert-audio.sh  Rebuilds assets/audio from the original Unity project
tests/                  Vitest tests
```

## Tests

```bash
npm test
```

The tests check these things:
- Every generated maze is fully connected and its exit is valid.
- The pathfinding reaches its goals.
- The creature hears, chases, loses the player and recovers from a stun as expected.
- A blink goes through a wall but never lands inside a wall, a prop or outside the maze.
- The tutorial can only be finished by blinking through its wall, and every area gets a zone.
- The run's difficulty curve starts gentle, never gets easier, and gives every run the same mazes.
- The leaderboard ranks runs correctly, lists each player once, keeps names English-only, and never loses anyone's best run.
- The sculpting mesher builds a closed, outward-facing mesh with valid skin weights.
- Saved settings from older versions are mapped onto the current quality levels and frame rate limits.
- A lamp's shadow redraw is skipped only when nothing it can see has changed, and walls never hide anything a line of sight reaches.
- Every source file is English-only.

## Audio

The creature's roars and growls, the heartbeat, the hurt sound and the blink sound are the author's own recordings from the original Maze-Hunt project. They are converted to small mono MP3 files in `assets/audio/`.

A sound can have several takes: `growl_lurk.mp3`, `growl_lurk_2.mp3`, `growl_lurk_3.mp3` and so on. The game levels every take to the first one, never plays the same take twice in a row, and varies the pitch and level a little each time.

`npm run audio` regenerates them. It needs `ffmpeg` and the original project in `../Maze-Hunt`. The converted files are already committed, so you do not need to run it.

All other sounds (footsteps, breathing, claws, doors, water and the ambience) are synthesised at runtime with the Web Audio API.

## Tech

- [Three.js](https://threejs.org/) for rendering
- TypeScript (strict)
- [Vite](https://vite.dev/) with [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile) for the build
- [Vitest](https://vitest.dev/) for tests

All dependencies are installed locally into `node_modules`, with nothing global.
