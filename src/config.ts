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
  invuln: 2.2, // seconds after a hit (original: 10 s)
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
  perKeyBoost: 0.035, // +3.5 % chase speed per collected key
  turnRate: 7,
  attackRange: 1.6,
  hitRange: 2.1,
  standoff: 1.05, // body-to-body distance it keeps from the player (its arms and head reach past this)
  feedGap: 1.2, // where it crouches over a body on the floor
  windup: 0.42,
  recoverHit: 1.6,
  recoverMiss: 0.75,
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

export type Difficulty = 'easy' | 'normal' | 'nightmare';

export const DIFFICULTY: Record<Difficulty, { label: string; speed: number; sight: number; hp: number; hunt: number; hint: string }> = {
  easy: { label: 'Easy', speed: 0.88, sight: 0.8, hp: 4, hunt: 0.5, hint: 'Slower, half-blind stalkers. 4 hearts.' },
  normal: { label: 'Normal', speed: 1, sight: 1, hp: 3, hunt: 1, hint: 'The intended experience. 3 hearts.' },
  nightmare: { label: 'Nightmare', speed: 1.1, sight: 1.25, hp: 2, hunt: 1.6, hint: 'Faster, sharper, relentless. 2 hearts.' },
};

export interface LevelSpec {
  size: number; // cells per side
  keys: number;
  monsters: number; // at start
  spawnAtKeys: number[]; // extra monster appears when this many keys are held
  braid: number; // fraction of dead ends opened into loops
  rooms: number;
  lampEvery: number; // roughly one lamp per N cells
}

export function levelSpec(level: number): LevelSpec {
  const table: LevelSpec[] = [
    { size: 8, keys: 3, monsters: 1, spawnAtKeys: [], braid: 0.45, rooms: 1, lampEvery: 4 },
    { size: 10, keys: 4, monsters: 1, spawnAtKeys: [2], braid: 0.4, rooms: 2, lampEvery: 5 },
    { size: 12, keys: 5, monsters: 2, spawnAtKeys: [3], braid: 0.38, rooms: 2, lampEvery: 6 },
  ];
  if (level <= table.length) return table[level - 1];
  const extra = level - table.length;
  return {
    size: Math.min(12 + extra, 18),
    keys: 5,
    monsters: 2 + Math.floor(extra / 2),
    spawnAtKeys: [2, 4],
    braid: 0.35,
    rooms: 3,
    lampEvery: 7,
  };
}
