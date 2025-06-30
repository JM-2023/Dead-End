// Central tuning table. Every gameplay number lives here so balancing never means hunting through systems.

export const WORLD = {
  cell: 3.2, // corridor width (m)
  wall: 0.8, // wall thickness (m)
  height: 3.0, // ceiling height (m)
};

export const PLAYER = {
  radius: 0.32,
  eye: 1.62,
  crouchEye: 1.0,
  walk: 3.0,
  sprint: 5.3,
  crouch: 1.55,
  accel: 14,
  staminaMax: 5.0, // seconds of sprint
  staminaRegen: 0.75, // per second
  staminaDelay: 0.9,
  windedUntil: 0.35, // fraction of stamina needed after running dry
  jumpVel: 4.0,
  gravity: 13,
  blinkDist: 5.5, // enough to pass through one wall (cell centre to cell centre is 4 m)
  blinkMin: 0.8,
  blinkCooldown: 10,
  invuln: 3.0, // seconds after a hit, against every creature (original: 10 s)
  adrenaline: 3.0, // seconds of free sprint after being hurt
  batteryDrain: 1 / 240, // full battery lasts ~4 min
  interactRange: 2.4,
  pickupRange: 1.15,
};

// Noise radii, measured as *path* distance through the maze.
export const NOISE = {
  sprintStep: 15,
  walkStep: 6.5,
  crouchStep: 2.2,
  land: 8,
  blink: 13,
  lockedDoor: 10,
  keyPickup: 9,
  hurt: 12,
};

export const MONSTER = {
  radius: 0.45,
  patrol: 1.7,
  investigate: 2.8,
  chase: 4.35,
  chaseMax: 5.0, // m/s: never faster than a sprinting player (5.3), however deep the level or many the keys
  perKeyBoost: 0.035, // +3.5 % chase speed per collected key
  turnRate: 7,
  attackRange: 1.6,
  hitRange: 2.1,
  standoff: 1.05, // body-to-body distance it keeps from the player (its arms and head reach past this)
  feedGap: 1.2, // where it crouches over a body on the floor
  windup: 0.42,
  recoverHit: 1.6,
  recoverMiss: 0.75,
  // After landing a blow it is sated for a while, which gives the player a fair chance to get away:
  sated: 5.0, // seconds before the same creature can strike again
  satedSpeed: 0.5, // how fast it moves at first, as a fraction of its usual speed...
  satedEase: 2.0, // ...regaining full speed over the last seconds of that window
  holdOff: 2.6, // and it stalks at this distance instead of closing in
  roarTime: 1.05,
  sight: 17, // flashlight on
  sightDark: 8.5, // flashlight off
  sightCrouchDark: 5,
  beamNotice: 24, // can notice the flashlight beam pointed at it from this far
  fovDeg: 130,
  closeSense: 2.4, // always senses the player this close
  loseTime: 3.2, // keeps tracking without sight for this long
  searchTime: 7,
  stunTime: 5,
  minSpawnPath: 26,
  huntInterval: [18, 30] as [number, number], // seconds between "hunter instinct" re-targets
};

/** How dangerous the creatures are. 1 is the base tuning above. */
export interface Threat {
  speed: number; // movement speed
  sight: number; // how far it sees
  hunt: number; // how often it homes in on the player by instinct
}

/** The tutorial's creature: slow and half-blind. */
export const TUTORIAL_THREAT: Threat = { speed: 0.88, sight: 0.8, hunt: 0.5 };

/**
 * A run: one life of hearts carried from level to level, until the creatures get you. Every run
 * plays the same fixed sequence of mazes on the same difficulty curve, so the leaderboard
 * compares like with like.
 */
export const RUN = {
  hp: 3,
  seed: 0x0de4d3e,
};

export interface LevelSpec {
  size: number; // cells per side
  keys: number;
  monsters: number; // at start
  spawnAtKeys: number[]; // an extra creature appears when this many keys are held
  braid: number; // fraction of dead ends opened into loops (fewer loops: more dead ends, fewer escapes)
  rooms: number;
  lampEvery: number; // roughly one lamp per N cells
  threat: Threat;
  pace: number; // how often the director stages scares
}

/** The fixed difficulty curve. Everything grows with depth until it reaches its cap. */
export function levelSpec(level: number): LevelSpec {
  const n = Math.max(1, Math.floor(level));
  const k = n - 1;
  const grow = (from: number, step: number, cap: number) => Math.round(Math.min(cap, from + step * k) * 1000) / 1000;
  const keys = Math.min(6, 2 + Math.floor(n / 2));
  const spawnAtKeys: number[] = [];
  if (n >= 2) spawnAtKeys.push(Math.ceil(keys / 2));
  if (n >= 4) spawnAtKeys.push(keys - 1);
  return {
    size: Math.min(22, 6 + n + Math.floor(n / 2)),
    keys,
    monsters: Math.min(5, 1 + Math.floor(k / 2)),
    spawnAtKeys,
    braid: Math.max(0.12, grow(0.5, -0.035, 1)),
    rooms: Math.min(4, 1 + Math.floor(n / 3)),
    lampEvery: Math.min(9, 4 + Math.floor(k / 2)),
    threat: { speed: grow(0.8, 0.035, 1.12), sight: grow(0.7, 0.06, 1.3), hunt: grow(0.35, 0.15, 2) },
    pace: grow(0.75, 0.08, 1.5),
  };
}
