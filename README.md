# DEAD END

A first-person horror maze game that runs in the browser. Find the keys, open the door, and don't let it hear you.

DEAD END is a ground-up web remake of **Maze-Hunt**, an earlier Unity project by the same author. It keeps the core idea (a procedural maze, keys to collect, an exit door, a creature that hunts you) and rebuilds everything else for the browser with Three.js and TypeScript.

The production build is a **single self-contained HTML file** (about 1 MB). Scripts, styles, textures and sounds are all inside it. It needs no server, CDN or network connection.

## Play

```bash
npm install
npm run dev
```

Then open http://localhost:5199. Use a desktop browser with a mouse for the full experience. Touch devices get on-screen controls.

The title screen offers two ways in:
- **Tutorial:** a short, safe level that teaches one thing at a time. It covers looking and moving, the flashlight, crouching, supplies, keys, blinking through a wall, hiding from the creature, and the exit. The creature in it cannot kill you.
- **Enter the maze:** the real game.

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
- Levels grow from 8x8 to 18x18 cells, with more keys and more creatures.
- Seeds can be shared. Type a seed on the title screen to replay the same maze.
- A fog-of-war map shows only what you have seen.

### The creature
- Its body is sculpted in code from signed distance fields and meshed into one seamless skinned mesh. Skin is stretched over a ribcage, spine and shoulder blades, and the skull face has hollow black sockets and a jaw full of needle teeth. All of its animation is procedural: gait, roar, sniffing, stagger, the clawing strike, and crouching to feed.
- Its AI has eight states: patrol, investigate, alert, chase, attack, recover, search and stunned.
- **Sight:** it has a field of view and an awareness meter. Its sight range depends on your flashlight and on whether you are crouching. Shining the light at it gets its attention.
- **Hearing:** sound travels through the corridors, measured as distance along the maze. Sprinting, landing, blinking and rattling the locked door all make noise.
- It keeps a slow "hunter instinct" that drifts it toward you over time, so hiding forever does not work.
- Attacks have a wind-up and can be dodged. It keeps arm's length when it strikes, and never walks through you or stands inside you.
- When it hits you, you are knocked back and stagger, your view is wrenched toward it, and the torch swings in your hand and cuts out for a moment.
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
- In first person you see your own hand holding the torch. It sways with your stride, lags behind fast turns, and is lit only by the light bouncing back from where the beam lands.
- The flashlight has an auto-iris, like a real eye. It dims when the beam lands on something close, so a wall or a face right in front of you is not blown out.
- Props have bevelled edges and soft contact shadows where they meet the floor. Bodies under sheets and body bags are sculpted, not built from boxes.
- A post pass adds tone mapping, colour grading, chromatic fringing, a blink warp, a fear wobble, a hurt flash and film grain. Exponential fog and drifting dust in the beam limit how far you can see.
- **The director:** when nothing is hunting you, it stages something now and then: footsteps behind you, a distant bang, a burst of sparks, a blackout, a whisper, breathing, or a glimpse of the creature at the end of a corridor that is gone when you get close. None of it can hurt you.
- The audio is positional, using HRTF panning. Walls muffle sounds that are behind them, and corridors add reverb. Footsteps, doors, drips and the ambient drone are synthesised live. The creature's voice uses the author's own recordings.
- There are three difficulty levels: Easy, Normal and Nightmare. Settings cover mouse sensitivity, invert Y, field of view, graphics quality, volume and head bob. Your best runs are saved in the browser.

## Project layout

```
index.html              Markup for the HUD, menus and touch controls
src/
  main.ts               Entry point: WebGL check, boot
  game.ts               Game loop, level flow, state machine, glue
  config.ts             All tuning numbers: world, player, noise, monster, difficulty, levels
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
  entities/
    player.ts           Movement, stamina, blink, health, hit reaction, camera
    creature.ts         Sculpted creature model and procedural animation
    monster.ts          Creature AI
  render/
    sdf.ts              Signed distance shapes and a surface-nets mesher
    viewmodel.ts        The hand and torch seen in first person
    post.ts             HDR post pass: tone mapping, grading, lens effects
    dust.ts             Dust drifting in the flashlight beam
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
- The sculpting mesher builds a closed, outward-facing mesh with valid skin weights.
- Every source file is English-only.

## Audio

The creature's roars and growls, the heartbeat, the hurt sound and the blink sound are the author's own recordings from the original Maze-Hunt project. They are converted to small mono MP3 files in `assets/audio/`.

`npm run audio` regenerates them. It needs `ffmpeg` and the original project in `../Maze-Hunt`. The converted files are already committed, so you do not need to run it.

All other sounds are synthesised at runtime with the Web Audio API.

## Tech

- [Three.js](https://threejs.org/) for rendering
- TypeScript (strict)
- [Vite](https://vite.dev/) with [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile) for the build
- [Vitest](https://vitest.dev/) for tests

All dependencies are installed locally into `node_modules`, with nothing global.
