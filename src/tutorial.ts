import type { Player } from './entities/player';
import { Maze } from './world/maze';
import type { LampSpot, PickupKind } from './world/props';

/**
 * The tutorial: a small hand-built maze in two halves, taught one step at a time.
 *
 *   Part one (brick tunnels): walk, sprint, flashlight, a battery, the first key, and a dead end
 *   whose wall can only be passed with a blink.
 *   Part two (the old ward, reached through that wall): the map, a cryo charge, crouching,
 *   and a real creature guarding the second key and the exit.
 *
 * Cell layout (9 x 7), S = start, K = key, B = battery, C = cryo, X = exit door, M = creature:
 *
 *   S . . . . . . . .      row 0: the long corridor
 *                B .      row 1
 *       K . . . . . .      row 2: K is the blink dead end
 *   C . .                  row 3: landing on the other side
 *   . . . . . . . . .      row 4
 *   .       .   K   . X    row 5
 *   . . . . . . . . M      row 6
 */

export interface TutorialPlan {
  maze: Maze;
  zones: Uint8Array;
  keys: [number, number][];
  pickups: [PickupKind, number, number][];
  lamps: LampSpot[];
  monsterAt: [number, number];
  startYaw: number;
  /** The wall to blink through: cell (2,2), south side. */
  blinkWall: [number, number, number, number];
}

export function buildTutorial(): TutorialPlan {
  const m = new Maze(9, null, 0, 0, 7);
  const row = (y: number, x0: number, x1: number) => {
    for (let x = x0; x <= x1; x++) {
      m.carveCell(x, y);
      if (x > x0) m.connect(x - 1, y, x, y);
    }
  };
  const col = (x: number, y0: number, y1: number) => {
    for (let y = y0; y <= y1; y++) {
      m.carveCell(x, y);
      if (y > y0) m.connect(x, y - 1, x, y);
    }
  };
  row(0, 0, 8);
  col(8, 0, 2);
  col(7, 1, 2);
  row(2, 2, 8);
  row(3, 0, 2);
  col(2, 3, 4);
  row(4, 0, 8);
  col(0, 4, 6);
  col(4, 4, 6);
  col(8, 4, 6);
  col(6, 5, 6);
  row(6, 0, 8);
  m.setExit(8, 5, 1, 0);
  m.finish(0, 0);

  // Part one is brick, its dark corner raw concrete, part two the old hospital ward.
  const zones = new Uint8Array(m.cw * m.ch);
  for (let cy = 0; cy < m.ch; cy++)
    for (let cx = 0; cx < m.cw; cx++) zones[cy * m.cw + cx] = cy >= 3 ? 1 : cx === 8 || (cx === 7 && cy === 1) ? 2 : 0;

  return {
    maze: m,
    zones,
    keys: [
      [2, 2],
      [6, 5],
    ],
    pickups: [
      ['battery', 7, 1],
      ['freeze', 0, 3],
    ],
    lamps: [
      { cx: 0, cy: 0, mode: 'steady' },
      { cx: 3, cy: 0, mode: 'steady' },
      { cx: 6, cy: 0, mode: 'flicker' },
      { cx: 7, cy: 1, mode: 'dying' },
      { cx: 5, cy: 2, mode: 'flicker' },
      { cx: 2, cy: 2, mode: 'steady' },
      { cx: 2, cy: 3, mode: 'steady' },
      { cx: 0, cy: 3, mode: 'flicker' },
      { cx: 4, cy: 4, mode: 'steady' },
      { cx: 8, cy: 4, mode: 'steady' },
      { cx: 0, cy: 6, mode: 'dying' },
      { cx: 4, cy: 6, mode: 'flicker' },
      { cx: 6, cy: 5, mode: 'dying' },
    ],
    monsterAt: [8, 6],
    startYaw: -Math.PI / 2,
    blinkWall: [2, 2, 0, 1],
  };
}

export interface TutorialView {
  player: Player;
  maze: Maze;
  keysGot: number;
  taken(kind: PickupKind): boolean;
}

interface Step {
  id: string;
  /** The instruction; [X] marks a key or button and is drawn as a keycap. */
  text: (touch: boolean) => string;
  done: (v: TutorialView, run: TutorialRun) => boolean;
}

const STEPS: Step[] = [
  {
    id: 'look',
    text: (t) => (t ? 'Drag on the right side of the screen to look around. Walk with the left stick.' : 'Look around with the mouse. Walk with [W] [A] [S] [D].'),
    done: (v, run) => Math.hypot(v.player.x - run.startX, v.player.z - run.startZ) > 2.5,
  },
  {
    id: 'sprint',
    text: (t) => (t ? 'Push the stick all the way forward to sprint to the end of this corridor.' : 'Hold [Shift] to sprint to the end of this corridor.') + ' Running is fast, but loud and tiring.',
    done: (v) => v.maze.cellOf(v.player.x, v.player.z).cx === 8,
  },
  {
    id: 'light-off',
    text: (t) => `It is dark around the corner. ${t ? 'Tap [Light]' : 'Press [Q]'} to switch your flashlight off: you will see less, but you will be much harder to spot.`,
    done: (v) => !v.player.flashlight,
  },
  {
    id: 'light-on',
    text: (t) => `${t ? 'Tap [Light]' : 'Press [Q]'} again to switch it back on. The battery drains while it is on.`,
    done: (v) => v.player.flashlight,
  },
  {
    id: 'battery',
    text: () => 'Supplies lie on the floor and glint when your light crosses them. Walk into the battery to pick it up.',
    done: (v) => v.taken('battery'),
  },
  {
    id: 'key',
    text: () => 'Keys unlock the exit. Take the key at the far end of this corridor.',
    done: (v) => v.keysGot >= 1,
  },
  {
    id: 'blink',
    text: (t) =>
      t
        ? 'A dead end, but not for you. Face the marked wall and tap [Blink]: it takes you straight through walls.'
        : 'A dead end, but not for you. Face the marked wall, hold [F] to aim your blink, then let go. It goes straight through walls.',
    done: (v) => v.maze.cellOf(v.player.x, v.player.z).cy >= 3,
  },
  {
    id: 'map',
    text: (t) => `${t ? 'Tap [Map]' : 'Press [M]'} to look at the map. It only shows places you have already seen.`,
    done: (_v, run) => run.flags.has('map'),
  },
  {
    id: 'cryo',
    text: (t) => `Pick up the cryo charge just to the west. It freezes anything close to you for a few seconds (${t ? 'tap [Cryo]' : 'press [G]'}).`,
    done: (v) => v.taken('freeze'),
  },
  {
    id: 'crouch',
    text: (t) => `${t ? 'Tap [Crouch]' : 'Hold [C]'} and walk a few steps. Crouch-walking is almost silent.`,
    done: (_v, run) => run.crouchWalk > 1.2,
  },
  {
    id: 'stealth',
    text: (t) =>
      `You are not alone. It hunts by sight and by sound. Find the last key in the ward without being caught. If it gets close, ${t ? 'tap [Cryo]' : 'press [G]'} to freeze it.`,
    done: (v) => v.keysGot >= 2,
  },
  {
    id: 'exit',
    text: (t) => `The exit is unlocked. The lamp over the door burns steady now. Go to it and ${t ? 'tap [Door]' : 'press [E]'} to open it.`,
    done: () => false,
  },
];

/** Progress through the tutorial steps. */
export class TutorialRun {
  index = 0;
  readonly total = STEPS.length;
  readonly flags = new Set<string>();
  crouchWalk = 0;

  constructor(
    readonly startX: number,
    readonly startZ: number,
  ) {}

  get id(): string {
    return STEPS[this.index].id;
  }

  text(touch: boolean): string {
    return STEPS[this.index].text(touch);
  }

  signal(flag: string) {
    this.flags.add(flag);
  }

  /** Returns the id of a step that was just completed, if any. */
  update(dt: number, v: TutorialView): string | null {
    const p = v.player;
    if (this.id === 'crouch' && p.crouching && p.speed > 0.4) this.crouchWalk += dt;
    const step = STEPS[this.index];
    if (this.index < STEPS.length - 1 && step.done(v, this)) {
      this.index++;
      this.flags.clear();
      return step.id;
    }
    return null;
  }
}
