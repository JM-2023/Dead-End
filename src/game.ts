import * as THREE from 'three';
import { MONSTER, NOISE, PLAYER, RUN, TUTORIAL_THREAT, WORLD, levelSpec, type Threat } from './config';
import { CreatureModel } from './entities/creature';
import { Monster, type MonsterCtx, type MonsterSound, type MonsterVoice, type PlayerView } from './entities/monster';
import { Player, type BlinkSpot } from './entities/player';
import { Dust } from './render/dust';
import { Post } from './render/post';
import { fixtureShapes } from './render/fixtureLight';
import { ShadowScan, ShadowWatch } from './render/shadowWatch';
import { Sight } from './world/sight';
import { applyProps, enhanceTree, isPhotoreal, setPhotoreal } from './render/surface';
import { diffuseReflectance, furnitureBlocks, shellHit } from './render/torchBounce';
import { ViewModel, torchGeometry } from './render/viewmodel';
import { photorealTorch } from './render/torchMetal';
import { DEFAULT_NAME, addRun, boardRows, cleanName, fmtTime, parseRuns, standingOf, standings, type RunRecord } from './leaderboard';
import { RNG, randomSeed } from './rng';
import { AudioSys, type Emitter } from './systems/audio';
import { Director } from './systems/director';
import { Input } from './systems/input';
import { TutorialRun, buildTutorial } from './tutorial';
import { drawMap } from './ui/map';
import { DEFAULT_SETTINGS, UI, loadJSON, migrateSettings, saveJSON, type Settings } from './ui/ui';
import { CrtStatic, paintedText } from './world/decals';
import { dressMaze, paintWall, type Animated, type DressOptions } from './world/dressing';
import { Maze } from './world/maze';
import { buildMazeMeshes, buildPipes, type ZoneSurface } from './world/mazeMesh';
import { Field } from './world/nav';
import { ExitDoor, KeyItem, Pickup, buildDecals, buildLamps, buildLampsAt, lampLevel, lampLive, setGlowTexture, type Lamp, type PickupKind } from './world/props';
import * as TX from './world/textures';
import { ZONE_KINDS, assignZones, tileZone } from './world/zones';

type State = 'title' | 'playing' | 'paused' | 'dying' | 'dead' | 'escaping' | 'won';
type Mode = 'run' | 'tutorial';

interface LevelStats {
  time: number;
  hurt: number;
  spotted: number;
  blinks: number;
}

const IDENTITY = new THREE.Matrix4();
const VOICE_VOL: Record<MonsterVoice, number> = { roar_spot: 1, growl_ambush: 0.9, growl_lurk: 0.75, growl_search: 0.8, growl_warn: 0.8, bite: 1, growl_feed: 0.85 };


export class Game {
  private renderer: THREE.WebGLRenderer;
  private post: Post;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private timer = new THREE.Timer();
  private input: Input;
  private audio = new AudioSys();
  private ui = new UI();
  private settings: Settings = migrateSettings(loadJSON('deadend.settings', DEFAULT_SETTINGS));
  /** The player's name, and every run played on this machine (see leaderboard.ts). */
  private name = cleanName(loadJSON('deadend.player', { name: DEFAULT_NAME }).name);
  private runs: RunRecord[] = parseRuns(loadJSON('deadend.board', { runs: [] as RunRecord[] }));
  /** The run in progress. It is on the board from its first step, and updated as it goes. */
  private run: RunRecord | null = null;
  private pace = 1;
  private tutorialDone: boolean = loadJSON('deadend.tutorial', { done: false }).done;
  private tex: {
    wall: TX.TexSet;
    floor: TX.TexSet;
    ceiling: TX.TexSet;
    rust: TX.TexSet;
    wood: TX.TexSet;
    cloth: TX.TexSet;
    scratch: THREE.Texture[];
  };
  private surfaces: ZoneSurface[];
  private crt = new CrtStatic();

  private state: State = 'title';
  private mode: Mode = 'run';
  private t = 0;
  private level = 1;
  private runSeed = 0;
  private maze!: Maze;
  private zones: Uint8Array = new Uint8Array(1);
  private world: THREE.Group | null = null;
  private keys: KeyItem[] = [];
  private pickups: Pickup[] = [];
  private door!: ExitDoor;
  private doorSeen = false;
  private lamps: Lamp[] = [];
  private animated: Animated[] = [];
  private levelTextures: THREE.Texture[] = [];
  private monsters: Monster[] = [];
  private emitters = new Map<Monster, Emitter>();
  private doorEmitter: Emitter | null = null;
  private playerField!: Field;
  private lastPlayerTile = -1;
  private explored = new Uint8Array(1);
  private exploreT = 0;
  private player = new Player();
  private pv: PlayerView = { x: 0, z: 0, crouching: false, flashlight: true, lookX: 0, lookZ: -1, alive: true };
  private ctx!: MonsterCtx;
  private rng = new RNG(1);
  private keysGot = 0;
  private levelToken = 0;
  private stats: LevelStats = { time: 0, hurt: 0, spotted: 0, blinks: 0 };
  private runTime = 0;
  private mapOpen = false;
  private bpm = 70;
  private beatPulse = 0;
  private breathT = 0;
  private stateT = 0;
  private fovKick = 0;
  private titleWatcher: CreatureModel | null = null;
  private titleYaw = 0;
  private dragHintShown = false;
  private tut: TutorialRun | null = null;
  private tutMonsterAt: [number, number] = [0, 0];
  private director = new Director();
  private dust = new Dust();
  private aiming = false;
  private blinkSpot: BlinkSpot = { x: 0, z: 0, dist: 0, through: false };
  private blinkMarker = new THREE.Group();
  private warp = 0;
  private flash = 0;
  private hurtFx = 0;
  private fearFx = 0;
  private torchCutT = 0;
  /** The flashlight beam swings when the player is hit, then settles. */
  private torchKick = new THREE.Vector2();
  private torchKickV = new THREE.Vector2();
  /** Auto-iris: the beam dims when it lands on something close, so near surfaces do not burn out. */
  private iris = 1;
  /** On death the torch falls to the floor and keeps shining, at whatever killed you. */
  private torchDropped = false;
  /** Pause when the pointer lock is lost or the tab is hidden. Only turned off by dev tooling. */
  autoPause = true;

  private flashlight: THREE.SpotLight;
  private hemi: THREE.HemisphereLight;
  private pool: {
    light: THREE.PointLight;
    lamp: Lamp | null;
    fade: number;
    shadowLamp: Lamp | null;
    nextShadow: number;
    /** What its shadow map was last drawn from. */
    watch: ShadowWatch;
    /** Redraw the shadow map this frame: 1 if anything in reach changed, 2 regardless. */
    refresh: 0 | 1 | 2;
  }[] = [];
  /** The shadow casters in the scene this frame, for the watches. */
  private shadowScan = new ShadowScan();
  /** The maze's walls, which hide whatever is behind them from a lamp's shadow map. */
  private walls: THREE.Mesh | null = null;
  /** What each lamp can see past the walls, for as long as it hangs still (null once it moves). */
  private sights = new Map<Lamp, { x: number; y: number; z: number; bothSides: boolean; sight: Sight | null }>();
  private poolT = 0;
  private viewmodel = new ViewModel();
  private nextFrame = 0;
  /** Photoreal: light thrown back into the corridor from wherever the beam lands. */
  private bounce = new THREE.SpotLight(0xffffff, 0, 6, 1.43, 1, 2);
  private bounceNormal = new THREE.Vector3();
  private bounceRay = new THREE.Ray();
  private bounceHead = new THREE.Vector3();
  private bounceWalls: THREE.Color[];
  private bounceFloors: THREE.Color[];
  private bounceCeiling: THREE.Color;
  /** The torch's beam pattern (Photoreal). */
  private cookie = TX.flashlightCookie();
  private lastDrawn = 0;
  private perfSum = 0;
  private perfN = 0;
  private resScale = 1;
  private droppedTorch: THREE.Mesh;
  private droppedGeometry = torchGeometry(0.0165);
  private droppedMaterial = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.42, metalness: 0.75 });
  private handBob = new THREE.Vector2();
  private lastYaw = 0;
  private lastPitch = 0;
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private v3 = new THREE.Vector3();
  private px = new THREE.Vector2();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NoToneMapping; // the post pass tone-maps
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.post = new Post(this.renderer);
    this.scene.background = new THREE.Color(0x020203);
    this.scene.fog = new THREE.FogExp2(0x030304, 0.09);

    this.camera = new THREE.PerspectiveCamera(this.settings.fov, innerWidth / innerHeight, 0.05, 70);
    this.scene.add(this.camera);

    // Lighting: almost nothing ambient, a flashlight, and a small pool of lamp lights moved to the nearest fixtures.
    this.hemi = new THREE.HemisphereLight(0x46505e, 0x120d09, 0.3);
    this.scene.add(this.hemi);
    this.flashlight = new THREE.SpotLight(0xfff0d8, 55, 26, 0.46, 0.55, 1.55);
    // Emit from the hand, just ahead of the eye, so even a face right in front of you is lit.
    // (The torch model does not cast shadows, so it does not block its own beam.)
    this.flashlight.position.set(0.09, -0.1, -0.05);
    this.flashlight.target.position.set(0.04, -0.12, -6);
    this.flashlight.shadow.camera.near = 0.1;
    this.flashlight.shadow.camera.far = 26;
    this.flashlight.shadow.bias = -0.0004;
    this.flashlight.shadow.normalBias = 0.03;
    this.camera.add(this.flashlight, this.flashlight.target);
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffc98a, 0, 11, 2);
      const resolution = i === 0 ? 512 : 256;
      light.shadow.mapSize.set(resolution, resolution);
      light.shadow.camera.near = 0.035;
      light.shadow.normalBias = 0.012;
      light.shadow.bias = -0.00006;
      light.shadow.autoUpdate = false;
      this.scene.add(light);
      this.pool.push({ light, lamp: null, fade: 0, shadowLamp: null, nextShadow: 0, watch: new ShadowWatch(), refresh: 0 });
    }
    this.scene.add(this.dust.points);
    this.bounce.visible = false;
    this.bounce.castShadow = true;
    this.bounce.shadow.mapSize.set(256, 256);
    this.bounce.shadow.camera.near = 0.04;
    this.bounce.shadow.normalBias = 0.025;
    this.bounce.shadow.bias = -0.0002;
    this.bounce.shadow.radius = 3;
    this.scene.add(this.bounce, this.bounce.target);
    this.scene.onBeforeRender = () => this.settleShadows();

    // The torch lying on the floor once it has been knocked out of your hand.
    this.droppedTorch = new THREE.Mesh(this.droppedGeometry, this.droppedMaterial);
    this.droppedTorch.castShadow = true;
    this.droppedTorch.visible = false;
    this.scene.add(this.droppedTorch);

    // Blink aim marker: drawn through walls, so you can see where you will come out.
    const markMat = (o: number) => new THREE.MeshBasicMaterial({ color: 0x7fd8ff, transparent: true, opacity: o, depthTest: false, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.36, 40), markMat(0.9));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.26, 32), markMat(0.18));
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.03;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 1.9, 24, 1, true), markMat(0.12));
    beam.position.y = 0.95;
    this.blinkMarker.add(ring, disc, beam);
    this.blinkMarker.renderOrder = 999;
    this.blinkMarker.traverse((o) => (o.renderOrder = 999));
    this.blinkMarker.visible = false;
    this.scene.add(this.blinkMarker);

    // Procedural textures (painted once).
    const aniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.tex = {
      wall: TX.wallTextures(),
      floor: TX.floorTextures(),
      ceiling: TX.ceilingTextures(),
      rust: TX.rustTextures(),
      wood: TX.woodTextures(),
      cloth: TX.clothTextures(),
      scratch: [TX.scratchTexture(1), TX.scratchTexture(2), TX.scratchTexture(3)],
    };
    const tileWall = TX.tileWallTextures();
    const concreteWall = TX.concreteWallTextures();
    const tileFloor = TX.tileFloorTextures();
    const plateFloor = TX.plateFloorTextures();
    for (const set of [this.tex.wall, this.tex.floor, this.tex.ceiling, tileWall, concreteWall, tileFloor, plateFloor]) set.map.anisotropy = set.normalMap.anisotropy = aniso;
    // Zone 0: brick maintenance tunnels, 1: the old hospital ward, 2: raw industrial concrete.
    this.surfaces = [
      { wall: this.tex.wall, wallU: 2, wallV: 2, wallColor: 0xffffff, wallNormal: 1.2, wallRough: 1, floor: this.tex.floor, floorRep: 4, floorColor: 0xffffff, floorMetal: 0, wallDepth: 0.022, floorDepth: 0.012, floorWet: 0.32 },
      { wall: tileWall, wallU: 2, wallV: 3, wallColor: 0xffffff, wallNormal: 0.9, wallRough: 1, floor: tileFloor, floorRep: 2, floorColor: 0xffffff, floorMetal: 0, wallDepth: 0.006, floorDepth: 0.005, floorWet: 0.22 },
      { wall: concreteWall, wallU: 2, wallV: 3, wallColor: 0xffffff, wallNormal: 1.1, wallRough: 1, floor: plateFloor, floorRep: 2, floorColor: 0xffffff, floorMetal: 0.55, wallDepth: 0.014, floorDepth: 0.004, floorWet: 0.18 },
    ];
    this.bounceWalls = this.surfaces.map(s => diffuseReflectance(s.wall.map, s.wallColor));
    this.bounceFloors = this.surfaces.map(s => diffuseReflectance(s.floor.map, s.floorColor, s.floorMetal));
    this.bounceCeiling = diffuseReflectance(this.tex.ceiling.map, 0xbdbdbd);
    setGlowTexture(TX.glowTexture());

    this.input = new Input(canvas);
    if (this.input.isTouch) this.input.bindTouch(document.getElementById('touch')!);
    this.input.onLockChange = (locked) => {
      if (!locked && this.state === 'playing' && this.autoPause) this.pause();
    };
    // If the lock was refused or lost, a click on the view tries again.
    canvas.addEventListener('click', () => {
      if (this.state === 'playing' && !this.input.locked && !this.input.isTouch) this.input.requestLock();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing' && this.autoPause) this.pause();
    });
    addEventListener('resize', () => this.resize());

    this.applyQuality();
    this.resize();
    this.bindUI();
    this.buildTitleScene();
    this.ui.loaded();
    this.renderer.setAnimationLoop((ts) => this.frame(ts));
  }

  // ================================================================ setup

  /**
   * Render resolution per quality level. Besides a cap on the device pixel ratio, each level has a
   * pixel budget, so a big or very sharp screen does not multiply the GPU's work (and its heat).
   */
  private pixelRatio(): number {
    const q = this.settings.quality;
    const dpr = devicePixelRatio || 1;
    const area = Math.max(1, innerWidth * innerHeight);
    const budget = (px: number) => Math.sqrt(px / area);
    const base =
      q === 'photoreal' ? Math.min(dpr, 2, budget(2560 * 1440)) : q === 'normal' ? Math.min(dpr, 1.5, budget(1920 * 1080)) : Math.min(dpr, 1, budget(1280 * 720)) * 0.75;
    return Math.max(0.5, base) * this.resScale;
  }

  private resize() {
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    const size = this.renderer.getDrawingBufferSize(this.px);
    this.post.setSize(size.x, size.y, this.settings.quality === 'low' ? 0 : 4);
  }

  private applyQuality() {
    const q = this.settings.quality;
    this.resScale = 1;
    this.renderer.setPixelRatio(this.pixelRatio());
    const shadows = q !== 'low';
    const photo = q === 'photoreal';
    const cookie = photo ? this.cookie : null;
    const recompile =
      this.flashlight.castShadow !== shadows ||
      this.renderer.shadowMap.enabled !== shadows ||
      this.pool[0].light.castShadow !== photo ||
      isPhotoreal() !== photo ||
      this.flashlight.map !== cookie ||
      this.bounce.visible !== photo;
    this.flashlight.map = cookie;
    this.flashlight.decay = photo ? 2 : 1.55;
    this.bounce.visible = photo;
    this.bounce.intensity = 0;
    setPhotoreal(photo);
    this.droppedTorch.geometry = photo ? photorealTorch().geometry : this.droppedGeometry;
    this.droppedTorch.material = photo ? photorealTorch().material : this.droppedMaterial;
    this.droppedTorch.receiveShadow = photo;
    this.viewmodel.setPhotoreal(photo, this.pool.map(slot => slot.light), this.bounce, this.hemi, this.post.roomColour);
    if (recompile) {
      this.renderer.shadowMap.enabled = shadows;
      this.flashlight.castShadow = shadows;
      for (const slot of this.pool) {
        slot.light.castShadow = photo;
        slot.light.shadow.needsUpdate = photo;
        slot.nextShadow = 0;
        slot.watch.forget();
      }
      this.sights.clear();
      this.scene.traverse((o) => {
        if (o.userData.photoOccluder) o.castShadow = o.receiveShadow = photo;
        const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!mat) return;
        for (const m of Array.isArray(mat) ? mat : [mat]) {
          applyProps(m);
          m.needsUpdate = true;
        }
      });
    }
    this.post.effects = photo;
    const size = q === 'photoreal' ? 2048 : 1024;
    if (this.flashlight.shadow.mapSize.x !== size) {
      this.flashlight.shadow.mapSize.set(size, size);
      this.flashlight.shadow.map?.dispose();
      this.flashlight.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    this.resize();
  }

  private bindUI() {
    this.ui.bindName(
      this.name,
      (n) => this.setName(n),
      () => (document.querySelector('[data-act="start"]') as HTMLButtonElement).click(),
    );
    this.showRecords();
    this.ui.tutorialHint(!this.tutorialDone);
    let settingsFrom: 'title' | 'pause' = 'title';
    const boot = async () => {
      this.input.requestLock(); // while the click still counts as a user gesture
      await this.audio.init().catch(() => {}); // the game still runs silently if audio is refused
      this.audio.setVolume(this.settings.volume);
    };
    this.ui.onAction(async (act) => {
      if (act !== 'start' && act !== 'tutorial') this.audio.click();
      switch (act) {
        case 'start':
        case 'newrun': {
          const typed = this.ui.typedName();
          if (typed) this.setName(typed);
          await boot();
          this.startRun();
          break;
        }
        case 'tutorial':
          await boot();
          this.startTutorial();
          break;
        case 'settings':
          settingsFrom = this.state === 'paused' ? 'pause' : 'title';
          this.ui.openSettings({ ...this.settings }, (s) => {
            const qualityChanged = s.quality !== this.settings.quality;
            if (s.fpsCap !== this.settings.fpsCap) this.nextFrame = 0;
            this.settings = { ...s };
            saveJSON('deadend.settings', this.settings);
            this.camera.fov = s.fov;
            this.camera.updateProjectionMatrix();
            this.audio.setVolume(s.volume);
            if (qualityChanged) this.applyQuality();
          });
          break;
        case 'settings-close':
          this.ui.closeSettings();
          if (settingsFrom === 'pause') this.ui.show('pause');
          break;
        case 'help':
          this.ui.help(true);
          break;
        case 'help-close':
          this.ui.help(false);
          break;
        case 'board':
          this.ui.board('title', boardRows(standings(this.runs), this.name, 10), this.name, 'No runs yet. Yours could be the first.');
          this.ui.boardPanel(true);
          break;
        case 'board-close':
          this.ui.boardPanel(false);
          break;
        case 'resume':
          this.resume();
          break;
        case 'restart':
          if (this.mode === 'tutorial') this.startTutorial();
          break;
        case 'next':
          this.startLevel(this.level + 1, false);
          break;
        case 'quit':
          // Leaving mid-run ends it: whatever was escaped so far stays on the board.
          if (this.run) this.saveRun(this.state === 'won' ? this.level : this.level - 1);
          this.run = null;
          this.toTitle();
          break;
      }
    });
  }

  private setName(n: string) {
    if (n === this.name) return;
    this.name = n;
    saveJSON('deadend.player', { name: n });
    // A run in progress is credited to whoever is playing it when it ends.
    if (this.run) {
      this.run.name = n;
      saveJSON('deadend.board', { runs: this.runs });
    }
    this.showRecords();
  }

  private showRecords() {
    const board = standings(this.runs);
    const top = board[0];
    const mine = standingOf(board, this.name);
    const lv = (n: number) => `${n} level${n === 1 ? '' : 's'}`;
    if (!top) this.ui.setRecords('No runs yet. The leaderboard is empty.');
    else if (mine && mine.rank === 1) this.ui.setRecords(`You lead the board: ${lv(mine.levels)} escaped in ${fmtTime(mine.time)}.`);
    else
      this.ui.setRecords(
        `Best: ${top.name}, ${lv(top.levels)}. ` + (mine ? `You are #${mine.rank} with ${lv(mine.levels)}.` : `${this.name} has no runs yet.`),
      );
    this.ui.board('title', boardRows(board, this.name, 10), this.name, 'No runs yet. Yours could be the first.');
  }

  /** Record how far the current run got (it is updated in place, so it is never lost). */
  private saveRun(levels: number) {
    if (!this.run) return;
    this.run.name = this.name;
    this.run.levels = Math.max(this.run.levels, levels);
    this.run.time = this.runTime;
    this.run.date = Date.now();
    saveJSON('deadend.board', { runs: this.runs });
  }

  // ================================================================ level building

  private disposeLevel() {
    this.director.dispose();
    if (this.world) {
      this.scene.remove(this.world);
      this.world.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry && !mesh.geometry.userData.shared) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
    }
    for (const t of this.levelTextures) t.dispose();
    this.levelTextures = [];
    this.animated = [];
    for (const e of this.emitters.values()) e.dispose();
    this.emitters.clear();
    this.doorEmitter?.dispose();
    this.doorEmitter = null;
    this.world = null;
    this.monsters = [];
    this.keys = [];
    this.pickups = [];
    this.titleWatcher = null;
    this.aiming = false;
    this.blinkMarker.visible = false;
    for (const p of this.pool) {
      p.lamp = null;
      p.shadowLamp = null;
      p.light.intensity = 0;
      p.refresh = 0;
      p.watch.forget();
    }
    this.bounce.intensity = 0;
    this.poolT = 0;
    this.walls = null;
    this.sights.clear();
  }

  /** Walls, floor, ceiling, pipes, lamps, claw marks and the exit door for the current maze. */
  private buildShell(lamps: (world: THREE.Group) => Lamp[]) {
    const maze = this.maze;
    const world = new THREE.Group();
    this.world = world;
    const shell = buildMazeMeshes(maze, this.surfaces, (i, j) => tileZone(maze, this.zones, i, j), this.tex.ceiling);
    world.add(shell);
    this.walls = shell.getObjectByName('walls') as THREE.Mesh;
    world.add(buildPipes(maze, () => this.rng.next()));
    this.lamps = lamps(world);
    buildDecals(maze, () => this.rng.next(), this.tex.scratch, world);
    this.door = new ExitDoor(maze, this.tex.rust, this.tex.wall);
    world.add(this.door.group);
    this.doorSeen = false;
  }

  /** Furniture, bodies, writing and the rest, kept away from keys, supplies, the start and the exit. */
  private dress(seed: number, opts: Partial<DressOptions>) {
    const m = this.maze;
    const skip = new Set<number>();
    const cellIdx = (x: number, z: number) => {
      const c = m.cellOf(x, z);
      return c.cy * m.cw + c.cx;
    };
    for (const k of this.keys) skip.add(cellIdx(k.x, k.z));
    for (const p of this.pickups) skip.add(cellIdx(p.x, p.z));
    skip.add(m.exit.cy * m.cw + m.exit.cx);
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) if (m.start.cx + dx < m.cw && m.start.cy + dy < m.ch) skip.add((m.start.cy + dy) * m.cw + m.start.cx + dx);
    const drng = new RNG(seed);
    const cells = m.cw * m.ch;
    const dressing = dressMaze(m, this.zones, { wood: this.tex.wood, cloth: this.tex.cloth, rust: this.tex.rust, ceiling: this.tex.ceiling, crt: this.crt }, {
      rnd: () => drng.next(),
      seed: drng.int(1 << 30),
      density: 1,
      skip,
      lampsAt: this.lamps,
      corpses: cells >= 100 ? 2 : 1,
      nests: 1,
      writings: Math.max(4, Math.min(9, Math.round(cells / 9))),
      onSpark: (x, y, z) => {
        const p = this.player;
        if (Math.hypot(x - p.x, z - p.z) < 18) this.audio.spatial(x, y, z, !m.lineClear(p.x, p.z, x, z), (d) => this.audio.spark(d), 2);
      },
      ...opts,
    });
    this.world!.add(dressing.group);
    this.lamps.push(...dressing.lamps);
    this.animated = dressing.animated;
    this.levelTextures.push(...dressing.textures);
  }

  private finishLevel() {
    this.lamps.push(this.door.lamp);
    enhanceTree(this.world!, { detail: 0.0006, freq: 34 });
    this.scene.add(this.world!);
    this.playerField = new Field(this.maze);
    this.explored = new Uint8Array(this.maze.tw * this.maze.th);
    this.lastPlayerTile = -1;
    this.keysGot = 0;
  }

  private buildLevel(level: number, seed: number) {
    this.disposeLevel();
    this.levelToken++;
    const spec = levelSpec(level);
    this.rng = new RNG((seed ^ Math.imul(level, 0x9e3779b1)) >>> 0);
    const looks = new RNG((seed ^ Math.imul(level + 7, 0x85ebca6b) ^ 0x5bd1e995) >>> 0);
    this.maze = new Maze(spec.size, this.rng, spec.braid, spec.rooms);
    this.zones = assignZones(this.maze, () => looks.next());
    this.buildShell((world) => buildLamps(this.maze, spec.lampEvery, () => this.rng.next(), world, (cx, cy) => this.zones[cy * this.maze.cw + cx]));
    this.placeKeys(spec.keys);
    this.placePickups(level, spec.size);
    this.dress(looks.int(1 << 30), {});
    this.finishLevel();
  }

  private buildTutorialLevel() {
    this.disposeLevel();
    this.levelToken++;
    const plan = buildTutorial();
    this.rng = new RNG(4242);
    this.maze = plan.maze;
    this.zones = plan.zones;
    this.buildShell((world) => buildLampsAt(this.maze, plan.lamps, () => this.rng.next(), world, (cx, cy) => this.zones[cy * this.maze.cw + cx]));
    for (const [cx, cy] of plan.keys) {
      const c = this.maze.cellCenter(cx, cy);
      const key = new KeyItem(c.x, c.z);
      this.keys.push(key);
      this.world!.add(key.group);
    }
    for (const [kind, cx, cy] of plan.pickups) {
      const c = this.maze.cellCenter(cx, cy);
      const it = new Pickup(kind, c.x, c.z);
      this.pickups.push(it);
      this.world!.add(it.group);
    }
    const [bx, by, bdx, bdy] = plan.blinkWall;
    const reserved = new Set([`${bx},${by},${bdx},${bdy}`, `${bx + bdx},${by + bdy},${-bdx},${-bdy}`]);
    this.dress(777, { reserved, density: 0.7, corpses: 1, nests: 0, writings: 4 });
    // Chalk on the wall that can be blinked through.
    const hint = paintedText('BLINK THROUGH', 'chalk', 31);
    this.levelTextures.push(hint.tex);
    paintWall(this.maze, this.world!, bx, by, bdx, bdy, 0, 1.55, 2.2, 2.2 / hint.aspect, hint.tex, 0.9);
    const arrow = paintedText('v   v   v', 'chalk', 32);
    this.levelTextures.push(arrow.tex);
    paintWall(this.maze, this.world!, bx, by, bdx, bdy, 0, 0.95, 1.6, 1.6 / arrow.aspect, arrow.tex, 0.9);
    this.tutMonsterAt = plan.monsterAt;
    this.finishLevel();
  }

  private startPos() {
    if (this.mode === 'tutorial') {
      const c = this.maze.cellCenter(this.maze.start.cx, this.maze.start.cy);
      return { x: c.x, z: c.z, yaw: -Math.PI / 2 };
    }
    const c = this.maze.tileCenter(2);
    return { x: c, z: c, yaw: (-3 * Math.PI) / 4 };
  }

  private placeKeys(n: number) {
    const m = this.maze;
    const dead = new Set(m.deadEnds().map((d) => d.cy * m.cw + d.cx));
    const chosen: number[] = [];
    const dists: Int32Array[] = [];
    for (let k = 0; k < n; k++) {
      let best = -Infinity;
      let pick = -1;
      for (let c = 0; c < m.cw * m.ch; c++) {
        const cx = c % m.cw;
        const cy = (c / m.cw) | 0;
        if ((cx < 2 && cy < 2) || (cx === m.exit.cx && cy === m.exit.cy) || chosen.includes(c)) continue;
        const ds = m.startDist[c];
        if (ds < 3) continue;
        let dmin = Infinity;
        for (const d of dists) dmin = Math.min(dmin, d[c]);
        const score = Math.min(ds, dmin * 1.2) + (dead.has(c) ? 2.5 : 0) + this.rng.next() * 3;
        if (score > best) {
          best = score;
          pick = c;
        }
      }
      if (pick < 0) break;
      chosen.push(pick);
      dists.push(m.cellDistances(pick % m.cw, (pick / m.cw) | 0));
      const p = m.cellCenter(pick % m.cw, (pick / m.cw) | 0);
      const key = new KeyItem(p.x + this.rng.range(-0.6, 0.6), p.z + this.rng.range(-0.6, 0.6));
      this.keys.push(key);
      this.world!.add(key.group);
    }
  }

  private placePickups(level: number, size: number) {
    const m = this.maze;
    const kinds: PickupKind[] = ['battery', 'battery', 'freeze', 'adrenaline'];
    if (level >= 2) kinds.push('medkit');
    if (size >= 12) kinds.push('battery', 'freeze');
    const taken = new Set(this.keys.map((k) => { const c = m.cellOf(k.x, k.z); return c.cy * m.cw + c.cx; }));
    const spots = this.rng.shuffle(m.deadEnds().filter((d) => !taken.has(d.cy * m.cw + d.cx) && m.startDist[d.cy * m.cw + d.cx] >= 2 && !(d.cx === m.exit.cx && d.cy === m.exit.cy)));
    while (spots.length < kinds.length) {
      const cx = this.rng.int(m.cw);
      const cy = this.rng.int(m.ch);
      if (cx < 2 && cy < 2) continue;
      spots.push({ cx, cy });
    }
    kinds.forEach((kind, i) => {
      const p = m.cellCenter(spots[i].cx, spots[i].cy);
      const it = new Pickup(kind, p.x + this.rng.range(-0.5, 0.5), p.z + this.rng.range(-0.5, 0.5));
      this.pickups.push(it);
      this.world!.add(it.group);
    });
  }

  private addMonster(x: number, z: number) {
    const monster = new Monster(this.maze, x, z, () => this.rng.next());
    this.monsters.push(monster);
    this.world!.add(monster.model.root);
    const e = this.audio.emitter();
    if (e) this.emitters.set(monster, e);
    return monster;
  }

  private spawnMonster(announce: boolean) {
    const m = this.maze;
    const p = this.player;
    this.playerField.compute(p.x, p.z);
    const cands: { x: number; z: number; d: number }[] = [];
    for (let cy = 0; cy < m.ch; cy++)
      for (let cx = 0; cx < m.cw; cx++) {
        const c = m.cellCenter(cx, cy);
        const d = this.playerField.at(c.x, c.z);
        if (!isFinite(d) || m.lineClear(p.x, p.z, c.x, c.z)) continue;
        if (this.monsters.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < 8)) continue;
        cands.push({ ...c, d });
      }
    cands.sort((a, b) => b.d - a.d);
    const far = cands.filter((c) => c.d >= MONSTER.minSpawnPath);
    const pool = far.length ? far : cands.slice(0, Math.max(1, Math.floor(cands.length / 4)));
    const at = pool[this.rng.int(pool.length)] ?? m.cellCenter(m.cw - 1, m.ch - 1);
    this.addMonster(at.x, at.z);
    if (announce) {
      this.audio.play('roar_far', { vol: 0.55, wet: 1.2, rate: 0.9 });
      this.ui.toast('Something else is down here.', 'warn', 3200);
    }
  }

  // ================================================================ flow

  private buildTitleScene() {
    this.holdTorch();
    this.mode = 'run';
    this.tut = null;
    this.buildLevel(1, randomSeed());
    const s = this.startPos();
    this.player.reset(s.x, s.z, s.yaw, 3);
    // Put a watcher at the far end of the longest straight sightline from the start room.
    const m = this.maze;
    let best: { x: number; z: number } | null = null;
    let bestD = 0;
    for (let cy = 0; cy < m.ch; cy++)
      for (let cx = 0; cx < m.cw; cx++) {
        if (cx < 2 && cy < 2) continue;
        const c = m.cellCenter(cx, cy);
        const d = Math.hypot(c.x - s.x, c.z - s.z);
        if (d > bestD && d < 22 && m.lineClear(s.x, s.z, c.x, c.z) && m.circleFree(c.x, c.z, 0.5)) {
          bestD = d;
          best = c;
        }
      }
    if (best) {
      const w = new CreatureModel();
      w.root.position.set(best.x, 0, best.z);
      w.root.rotation.y = Math.atan2(s.x - best.x, s.z - best.z);
      this.world!.add(w.root);
      this.titleWatcher = w;
      this.titleYaw = Math.atan2(-(best.x - s.x), -(best.z - s.z));
    } else this.titleYaw = s.yaw;
    this.state = 'title';
    this.ui.show('title');
    this.ui.hud(false);
    this.ui.touch(false);
    this.ui.objective(null);
  }

  /** A new run: level 1 of the fixed sequence, full hearts, on the board from the start. */
  private startRun() {
    this.runSeed = RUN.seed;
    this.runTime = 0;
    this.runs = addRun(this.runs, { name: this.name, levels: 0, time: 0, date: Date.now() });
    this.run = this.runs[this.runs.length - 1];
    saveJSON('deadend.board', { runs: this.runs });
    this.startLevel(1, true);
  }

  private startLevel(level: number, fresh: boolean) {
    this.mode = 'run';
    this.tut = null;
    this.level = level;
    this.buildLevel(level, this.runSeed);
    const spec = levelSpec(level);
    const s = this.startPos();
    if (fresh) this.player.reset(s.x, s.z, s.yaw, RUN.hp);
    else this.player.carryOver(s.x, s.z, s.yaw);
    this.playerField.compute(s.x, s.z);
    for (let i = 0; i < spec.monsters; i++) this.spawnMonster(false);
    this.ui.setLevel('Level', String(level));
    this.ui.objective(null);
    this.pace = spec.pace;
    this.beginPlay(spec.threat);
    const them = spec.monsters === 1 ? 'Something is down here with you.' : `${spec.monsters} of them are down here.`;
    this.ui.toast(level === 1 ? `Find ${this.keys.length} keys. Find the door.` : `Level ${level}. ${this.keys.length} keys. ${them}`, '', 3800);
  }

  private startTutorial() {
    this.mode = 'tutorial';
    this.level = 1;
    this.runTime = 0;
    this.buildTutorialLevel();
    const s = this.startPos();
    this.player.reset(s.x, s.z, s.yaw, 3);
    this.playerField.compute(s.x, s.z);
    this.tut = new TutorialRun(s.x, s.z);
    this.ui.setLevel('Tutorial', '');
    this.pace = 0.75;
    this.beginPlay(TUTORIAL_THREAT);
    this.ui.objective(this.tut.text(this.input.isTouch), this.tut.index + 1, this.tut.total);
  }

  /** Everything shared by a fresh level and the tutorial once the world exists. */
  private beginPlay(diff: Threat) {
    this.player.onStep = (kind, noise) => {
      const c = this.maze.cellOf(this.player.x, this.player.z);
      this.audio.footstep(kind, ZONE_KINDS[this.zones[c.cy * this.maze.cw + c.cx]] ?? 'concrete');
      this.noise(noise);
    };
    this.doorEmitter = this.audio.emitter();
    this.stats = { time: 0, hurt: 0, spotted: 0, blinks: 0 };
    this.bpm = 72;
    this.mapOpen = false;
    this.ui.map(false);
    this.ui.setKeys(0, this.keys.length);
    this.ui.setHearts(this.player.hp, this.player.maxHp);
    this.ui.setCryo(this.player.cryo);
    this.ui.show(null);
    this.ui.hud(true);
    this.ui.touch(this.input.isTouch);
    this.ui.fade(1);
    requestAnimationFrame(() => this.ui.fade(0));
    this.ctx = {
      maze: this.maze,
      playerField: this.playerField,
      player: this.pv,
      diff,
      speedBoost: 1,
      others: this.monsters,
      rnd: () => this.rng.next(),
      hitPlayer: (m) => this.hitPlayer(m),
      sound: (m, s) => this.creatureSound(m, s),
      step: (m, loud) => {
        const e = this.emitters.get(m);
        if (e) this.audio.monsterStep(e, loud);
      },
      spotted: () => {
        this.stats.spotted++;
        this.bpm = Math.max(this.bpm, 130);
      },
    };
    this.director.reset();
    this.torchCutT = 0;
    this.torchKick.set(0, 0);
    this.torchKickV.set(0, 0);
    this.holdTorch();
    this.hurtFx = 0;
    this.state = 'playing';
    this.input.enabled = true;
    this.input.reset();
    this.audio.resume();
    this.audio.duck(1, 0.3);
    this.input.requestLock();
  }

  private pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.aiming = false;
    this.blinkMarker.visible = false;
    this.audio.suspend();
    this.input.exitLock();
    this.ui.pauseMeta(this.mode === 'tutorial' ? 'Tutorial' : `Level ${this.level}  /  run time ${fmtTime(this.runTime)}. Ending the run keeps the levels escaped so far.`);
    this.ui.pauseMode(this.mode === 'run');
    this.ui.show('pause');
    this.ui.map(false);
    this.mapOpen = false;
  }

  private resume() {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.ui.show(null);
    this.audio.resume();
    this.input.reset();
    this.input.requestLock();
  }

  private toTitle() {
    this.input.exitLock();
    this.input.enabled = false;
    this.audio.resume();
    this.audio.setTension(0);
    this.audio.duck(1, 0.6);
    this.ui.fade(0);
    this.buildTitleScene();
    this.showRecords();
    this.ui.tutorialHint(!this.tutorialDone);
  }

  private hitPlayer(m: Monster): boolean {
    if (this.state !== 'playing') return false;
    const p = this.player;
    if (this.mode === 'tutorial' && p.hp <= 1) {
      // The tutorial never kills: it only shows what would have happened.
      if (p.invulnT > 0) return false;
      p.invulnT = PLAYER.invuln;
      p.shake = 1;
      p.react(m.x, m.z);
      this.knockTorch();
      this.audio.impact();
      this.audio.play('hurt', { vol: 0.9 });
      this.ui.hurt();
      this.hurtFx = 1;
      this.ui.toast('In the real maze, that would have killed you. Keep going.', 'warn', 2600);
      return true;
    }
    if (!p.hurt()) return false;
    p.react(m.x, m.z);
    this.knockTorch();
    this.audio.impact();
    this.audio.play('hurt', { vol: 0.9 });
    this.ui.hurt();
    this.hurtFx = 1;
    this.ui.setHearts(this.player.hp, this.player.maxHp);
    this.stats.hurt++;
    this.noise(NOISE.hurt);
    if (!this.player.alive) {
      m.killed();
      this.dropTorch(m);
      this.audio.heartStop();
      this.state = 'dying';
      this.stateT = 0;
      this.aiming = false;
      this.blinkMarker.visible = false;
      this.ui.map(false);
      this.ui.prompt(null);
    } else this.ui.toast(this.player.hp === 1 ? 'One more and you are dead.' : 'Run.', 'warn', 1600);
    return true;
  }

  /** A creature's voice or body sound, from its own emitter. Breathing only carries a short way. */
  private creatureSound(m: Monster, s: MonsterSound) {
    const e = this.emitters.get(m);
    if (!e) return;
    switch (s) {
      case 'breath':
      case 'breath_hard':
        if (Math.hypot(m.x - this.player.x, m.z - this.player.z) < 16) this.audio.creatureBreath(e, s === 'breath_hard');
        return;
      case 'swipe':
        this.audio.swipe(e);
        return;
      case 'tear':
        this.audio.tear(e);
        return;
      default:
        this.audio.play(s, { to: e, vol: VOICE_VOL[s] });
    }
  }

  /** 0..1: how squarely the torch beam is on a point, and whether it can reach it. */
  private beamOn(at: THREE.Vector3): number {
    const p = this.player;
    if (!p.flashlight || !p.alive || this.flashlight.intensity <= 0) return 0;
    const cam = this.camera.position;
    const dir = this.camera.getWorldDirection(this.v3);
    const dx = at.x - cam.x;
    const dy = at.y - cam.y;
    const dz = at.z - cam.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 15 || d < 0.6) return 0;
    const cos = (dx * dir.x + dy * dir.y + dz * dir.z) / d;
    const aim = THREE.MathUtils.smoothstep(cos, 0.93, 0.99);
    if (aim <= 0 || !this.maze.lineClear(p.x, p.z, at.x, at.z)) return 0;
    return aim * (1 - THREE.MathUtils.smoothstep(d, 9, 15)) * Math.min(1, this.flashlight.intensity / 30);
  }

  private dropTorch(m: Monster) {
    const p = this.player;
    this.scene.attach(this.flashlight);
    this.scene.attach(this.flashlight.target);
    const side = Math.random() < 0.5 ? -1 : 1;
    const rx = Math.cos(p.yaw) * side;
    const rz = -Math.sin(p.yaw) * side;
    this.flashlight.position.set(p.x + rx * 0.45 - p.lookX * 0.2, 0.08, p.z + rz * 0.45 - p.lookZ * 0.2);
    // Aim it up at where the face will be once it crouches over you, so it is lit from below.
    const dx = m.x - p.x;
    const dz = m.z - p.z;
    const dl = Math.hypot(dx, dz) || 1;
    this.flashlight.target.position.set(p.x + (dx / dl) * 0.55, 1.0, p.z + (dz / dl) * 0.55);
    this.droppedTorch.position.copy(this.flashlight.position).setY(0.03);
    this.droppedTorch.lookAt(m.x, 0.03, m.z);
    this.droppedTorch.rotateY(Math.PI); // the model's head points down -z; lookAt aims +z
    this.droppedTorch.visible = true;
    this.torchDropped = true;
  }

  private holdTorch() {
    if (!this.torchDropped) return;
    this.camera.add(this.flashlight, this.flashlight.target);
    this.flashlight.position.set(0.09, -0.1, -0.05);
    this.flashlight.target.position.set(0.04, -0.12, -6);
    this.droppedTorch.visible = false;
    this.torchDropped = false;
  }

  private knockTorch() {
    const a = Math.random() * Math.PI * 2;
    this.torchKickV.set(Math.cos(a) * 9, Math.sin(a) * 6);
    this.torchCutT = Math.max(this.torchCutT, 0.06);
  }

  private noise(radius: number) {
    if (!this.ctx) return;
    for (const m of this.monsters) m.hear(this.player.x, this.player.z, radius, this.playerField.at(m.x, m.z), this.ctx);
  }

  // ================================================================ frame

  /**
   * Frame pacing. Drawing faster than needed only heats the machine, so frames are capped
   * (60 by default), menus and death screens draw at 30, and a paused game at 5.
   */
  private paced(ts: number): boolean {
    const s = this.state;
    const cap = s === 'paused' ? 5 : s === 'playing' || s === 'dying' ? this.settings.fpsCap : Math.min(this.settings.fpsCap || 60, 30);
    if (cap <= 0) return true;
    const interval = 1000 / cap;
    if (ts < this.nextFrame - 1) return false;
    this.nextFrame = Math.max(this.nextFrame + interval, ts);
    return true;
  }

  /**
   * Photoreal only: if frames keep arriving late, render at a lower resolution rather than
   * letting the GPU run flat out; win it back slowly once there is headroom.
   */
  private adaptResolution(ts: number) {
    const gap = ts - this.lastDrawn;
    this.lastDrawn = ts;
    if (this.settings.quality !== 'photoreal' || this.state !== 'playing' || gap > 250) {
      this.perfSum = 0;
      this.perfN = 0;
      return;
    }
    this.perfSum += gap;
    this.perfN++;
    if (this.perfSum < 1500) return;
    const avg = this.perfSum / this.perfN;
    this.perfSum = 0;
    this.perfN = 0;
    const target = 1000 / (this.settings.fpsCap || 60);
    let next = this.resScale;
    if (avg > target * 1.12) next = Math.max(0.6, this.resScale - 0.1);
    else if (avg < target * 1.03 && this.resScale < 1) next = Math.min(1, this.resScale + 0.05);
    if (next !== this.resScale) {
      this.resScale = next;
      this.resize();
    }
  }

  private frame(ts: number) {
    if (!this.paced(ts)) return;
    this.adaptResolution(ts);
    this.timer.update(ts);
    const dt = Math.min(0.05, this.timer.getDelta());
    this.t += dt;
    this.stateT += dt;
    switch (this.state) {
      case 'title':
        this.updateTitle(dt);
        break;
      case 'playing':
        this.updatePlaying(dt);
        break;
      case 'dying':
        this.updateWorld(dt);
        if (this.stateT > 3.4) this.die();
        break;
      case 'escaping':
        this.updateWorld(dt);
        if (this.stateT > 1.4) this.escaped();
        break;
      case 'dead':
      case 'won':
        this.updateWorld(dt);
        break;
      case 'paused':
        break;
    }
    if (this.state !== 'title' && this.state !== 'paused') {
      this.ui.ecg.update(dt, this.bpm, this.player.alive);
      this.ui.ecg.draw();
    }
    this.post.render(this.scene, this.camera, this.t, this.viewmodel.visible ? this.viewmodel.scene : undefined);
    this.input.endFrame();
  }

  private updateAmbient(dt: number) {
    this.crt.update(this.t);
    for (const a of this.animated) a.update(this.t, dt);
    this.updateLamps(dt);
    // Dust only shows inside the flashlight cone.
    this.camera.updateMatrixWorld();
    this.flashlight.getWorldPosition(this.v1);
    this.flashlight.target.getWorldPosition(this.v2);
    this.v2.sub(this.v1).normalize();
    if (this.bounce.visible) this.updateTorchBounce(this.v1, this.v2);
    this.dust.update(this.camera, this.v1, this.v2, this.flashlight.intensity / (this.bounce.visible ? 82 : 55), this.t, this.renderer.domElement.height, this.post.effects);
  }

  private updateTitle(dt: number) {
    const s = this.startPos();
    this.camera.position.set(s.x, PLAYER.eye, s.z);
    const yaw = this.titleYaw + Math.sin(this.t * 0.15) * 0.22;
    this.camera.rotation.set(Math.sin(this.t * 0.23) * 0.04 - 0.02, yaw, 0, 'YXZ');
    this.flashlight.intensity = (this.bounce.visible ? 82 : 55) * (0.92 + Math.sin(this.t * 11) * 0.02);
    this.viewmodel.visible = false;
    this.titleWatcher?.update(dt, { speed: 0, pose: 'sniff', poseT: 0, agitation: 0.2, eye: new THREE.Color(0.9, 0.72, 0.45) });
    this.updateAmbient(dt);
    const pp = this.post.params;
    pp.fear = 0.15;
    pp.warp = 0;
    pp.flash = 0;
    pp.hurt = 0;
    pp.desat = 0.1;
    this.ui.titleEcg.update(dt, 64 + Math.sin(this.t * 0.3) * 6, true);
    this.ui.titleEcg.draw();
  }

  private updatePlaying(dt: number) {
    const p = this.player;
    const inp = this.input;
    this.stats.time += dt;
    this.runTime += dt;

    if (inp.pressed('pause') && !inp.locked) {
      this.pause();
      return;
    }

    p.update(dt, inp, this.maze, this.settings);
    // When something attacks, the eyes go to its face (the player can still look away).
    for (const m of this.monsters) {
      if (m.state !== 'attack' || Math.hypot(m.x - p.x, m.z - p.z) > 2.4) continue;
      m.model.headPosition(this.v2);
      p.lookToward(this.v2.x, this.v2.y + 0.12, this.v2.z, 6, dt);
    }
    // Bodies do not overlap: the player cannot walk into a creature.
    for (const m of this.monsters) {
      const dx = p.x - m.x;
      const dz = p.z - m.z;
      const d = Math.hypot(dx, dz);
      const gap = MONSTER.standoff * 0.8;
      if (d < gap && d > 1e-3) {
        p.x = m.x + (dx / d) * gap;
        p.z = m.z + (dz / d) * gap;
        this.maze.resolveCircle(p, PLAYER.radius);
      }
    }
    if (inp.dragLook && !inp.locked && !inp.isTouch && !this.dragHintShown && this.stats.time > 3.8) {
      this.dragHintShown = true;
      this.ui.toast('Mouse capture is not available here. Hold the left button and drag to look.', '', 5000);
    }

    // ---- blink: hold to aim (a marker shows the landing spot, even behind a wall), release to go.
    // A touch tap has no "held" phase, so it blinks at once.
    const held = inp.down('blink');
    if (inp.pressed('blink')) {
      if (p.blinkCd > 0) this.ui.toast('Blink is recharging.', '', 1000);
      else if (held) this.aiming = true;
      else this.doBlink();
    }
    if (this.aiming) {
      if (p.blinkCd > 0 || !p.alive) this.aiming = false;
      else if (!held) {
        this.aiming = false;
        this.doBlink();
      }
    }
    const show = this.aiming && p.blinkTarget(this.maze, inp, this.blinkSpot);
    this.blinkMarker.visible = show;
    if (show) {
      this.blinkMarker.position.set(this.blinkSpot.x, 0, this.blinkSpot.z);
      const pulse = 1 + Math.sin(this.t * 9) * 0.06;
      this.blinkMarker.scale.set(pulse, 1, pulse);
    }

    if (inp.pressed('flashlight')) {
      if (p.battery > 0) {
        p.flashlight = !p.flashlight;
        this.audio.click();
      } else this.ui.toast('The battery is dead.', 'warn', 1500);
    }
    if (inp.pressed('item')) this.useCryo();
    if (inp.pressed('map')) {
      this.mapOpen = !this.mapOpen;
      this.ui.map(this.mapOpen);
      if (this.mapOpen) this.tut?.signal('map');
    }

    this.updateWorld(dt);
    this.interact();
    this.collect();
    if (this.mode === 'tutorial') this.updateTutorial(dt);
    else this.updateDirector(dt);

    // ---- HUD
    this.ui.setBattery(p.battery, p.flashlight);
    this.ui.setBlink(1 - p.blinkCd / PLAYER.blinkCooldown);
    this.ui.setStamina(p.stamina / PLAYER.staminaMax, p.winded);
    this.ui.setBpm(this.bpm);
    if (p.winded) {
      this.breathT -= dt;
      if (this.breathT <= 0) {
        this.breathT = 1.2;
        this.audio.breath();
      }
    }
  }

  private doBlink() {
    const p = this.player;
    if (!p.blinkTarget(this.maze, this.input, this.blinkSpot)) {
      this.ui.toast('Nowhere to blink to.', '', 1000);
      return;
    }
    p.blinkTo(this.blinkSpot);
    this.audio.play('blink', { vol: 0.8 });
    this.noise(NOISE.blink);
    this.stats.blinks++;
    this.fovKick = 1;
    this.warp = 1;
    this.flash = this.blinkSpot.through ? 0.22 : 0.12;
  }

  private updateTutorial(dt: number) {
    const tut = this.tut!;
    const done = tut.update(dt, {
      player: this.player,
      maze: this.maze,
      keysGot: this.keysGot,
      taken: (kind) => this.pickups.some((it) => it.kind === kind && it.taken),
    });
    if (!done) return;
    this.audio.pickup();
    if (done === 'crouch') {
      const [cx, cy] = this.tutMonsterAt;
      const c = this.maze.cellCenter(cx, cy);
      this.addMonster(c.x, c.z);
      this.audio.play('roar_far', { vol: 0.6, wet: 1.2, rate: 0.9 });
    }
    this.ui.objective(tut.text(this.input.isTouch), tut.index + 1, tut.total);
  }

  private updateDirector(dt: number) {
    const p = this.player;
    const near = this.nearestMonster();
    this.director.update(dt, {
      maze: this.maze,
      t: this.t,
      player: { x: p.x, z: p.z, lookX: p.lookX, lookZ: p.lookZ, flashlight: p.flashlight, alive: p.alive },
      lamps: this.lamps,
      world: this.world!,
      audio: this.audio,
      threat: near,
      pace: this.pace,
      fright: (n) => (this.bpm = Math.min(185, this.bpm + n)),
      torchCut: (s) => (this.torchCutT = Math.max(this.torchCutT, s)),
    });
  }

  /** Everything that keeps moving even while dying or after the result screen appears. */
  private updateWorld(dt: number) {
    const p = this.player;
    // Player field follows the player's tile.
    const tile = this.maze.tileAt(p.z) * this.maze.tw + this.maze.tileAt(p.x);
    if (tile !== this.lastPlayerTile) {
      this.lastPlayerTile = tile;
      this.playerField.compute(p.x, p.z);
    }
    Object.assign(this.pv, { x: p.x, z: p.z, crouching: p.crouching, flashlight: p.flashlight, lookX: p.lookX, lookZ: p.lookZ, alive: p.alive });
    this.ctx.speedBoost = 1 + this.keysGot * MONSTER.perKeyBoost;
    for (const m of this.monsters) m.update(dt, this.ctx);
    this.door.update(dt);
    if (this.door.state === 'open' && this.maze.isSolid(this.maze.exit.ti, this.maze.exit.tj)) this.maze.setDoorOpen(true);
    // Keys and supplies give a small glint when the torch beam crosses them.
    for (const k of this.keys) if (!k.collected) k.update(this.t, this.beamOn(k.shinePoint));
    for (const it of this.pickups) if (!it.taken) it.update(this.t, this.beamOn(it.shinePoint));

    // ---- camera & flashlight
    p.applyCamera(this.camera, dt);
    this.fovKick = Math.max(0, this.fovKick - dt * 3);
    const fov = this.settings.fov + this.fovKick * 14 + (p.sprinting ? 4 : 0);
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * (1 - Math.exp(-10 * dt));
      this.camera.updateProjectionMatrix();
    }
    let flick = 1;
    const nearest = this.nearestMonster();
    if (p.battery < 0.15) flick *= Math.random() < 0.06 ? 0.15 : 0.85 + Math.random() * 0.15;
    if (nearest.d < 7) flick *= Math.random() < (nearest.hunting ? 0.12 : 0.04) ? 0.1 : 1; // the creature makes the light stutter
    this.torchCutT = Math.max(0, this.torchCutT - dt);
    if (this.torchCutT > 0) flick = 0;
    // Beam swing after a hit: a damped spring on the aim point.
    this.torchKickV.addScaledVector(this.torchKick, -120 * dt);
    this.torchKickV.multiplyScalar(Math.exp(-7 * dt));
    this.torchKick.addScaledVector(this.torchKickV, dt);
    if (!this.torchDropped) this.flashlight.target.position.set(0.04 + this.torchKick.x, -0.12 + this.torchKick.y, -6);
    const near = this.beamDistance();
    const irisWant = THREE.MathUtils.clamp((near / 2.8) ** 1.45, 0.02, 1);
    this.iris += (irisWant - this.iris) * (1 - Math.exp(-(irisWant < this.iris ? 16 : 4) * dt));
    const on = p.flashlight && (p.alive || this.torchDropped);
    this.flashlight.intensity = !on ? 0 : this.torchDropped ? 9 * flick : (this.bounce.visible ? 82 : 55) * flick * this.iris;
    // The hand: lit only by what the beam throws back, and by nothing at all when the torch is off.
    let dYaw = p.yaw - this.lastYaw;
    dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
    this.viewmodel.turn(dYaw, p.pitch - this.lastPitch);
    this.lastYaw = p.yaw;
    this.lastPitch = p.pitch;
    const lit = !this.bounce.visible && on && !this.torchDropped ? flick * (0.05 + 0.32 * THREE.MathUtils.smoothstep(6, 0.4, near)) : 0;
    this.viewmodel.visible = p.alive;
    let amb = 0.004;
    if (!this.bounce.visible) for (const sl of this.pool) {
      if (sl.light.intensity <= 0) continue;
      const d2 = sl.light.position.distanceToSquared(this.camera.position);
      amb += (sl.light.intensity * 0.004) / (1 + d2);
    }
    this.viewmodel.update(this.camera, lit, Math.min(amb, 0.12), on ? 7 * flick : 0.01, this.torchKick, p.handBob(this.handBob), this.t, dt);

    // ---- audio listener & emitters
    const cam = this.camera;
    const fwd = this.v1.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.audio.setListener(cam.position.x, cam.position.y, cam.position.z, fwd.x, fwd.y, fwd.z);
    for (const [m, e] of this.emitters) {
      const straight = Math.hypot(m.x - p.x, m.z - p.z);
      const occluded = !this.maze.lineClear(p.x, p.z, m.x, m.z);
      e.update(m.x, 1.5, m.z, occluded, straight / Math.max(straight, this.playerField.at(m.x, m.z)));
    }
    if (this.doorEmitter) {
      const occ = !this.maze.lineClear(p.x, p.z, this.door.x + this.door.inX, this.door.z + this.door.inZ);
      this.doorEmitter.update(this.door.x, 1.5, this.door.z, occ, 0.6);
    }

    // ---- heart, nerves and the picture
    const fear = 1 - THREE.MathUtils.smoothstep(nearest.d, 5, 24);
    const seen = this.monsters.some((m) => m.hunting && m.sees);
    const exertion = p.sprinting ? 1 : (1 - p.stamina / PLAYER.staminaMax) * 0.6;
    const target = p.alive ? Math.min(185, 66 + exertion * 30 + fear * 75 + (seen ? 28 : 0)) : 0;
    this.bpm += (target - this.bpm) * (1 - Math.exp(-(target > this.bpm ? 2 : 0.5) * dt));
    this.beatPulse = Math.max(0, this.beatPulse - dt * 4);
    this.ui.ecg.onBeat = () => {
      this.beatPulse = 1;
      const audible = THREE.MathUtils.clamp((this.bpm - 82) / 70, 0, 1);
      if (audible > 0.02) this.audio.heartbeat(audible * 0.95, 1 + (this.bpm - 70) / 380);
    };
    this.ui.fx(dt, p.alive ? fear * (seen ? 1 : 0.55) : 0, p.hp === 1 && p.alive, this.beatPulse);
    const over = this.state === 'dead' || this.state === 'won';
    const nerves = over ? 0 : p.alive ? Math.max(fear * (seen ? 1 : 0.6), THREE.MathUtils.smoothstep(this.bpm, 95, 170) * 0.7) : 0.3;
    this.fearFx += (nerves - this.fearFx) * (1 - Math.exp(-3 * dt));
    this.audio.setTension(this.fearFx);
    this.warp = Math.max(0, this.warp - dt * 3.2);
    this.flash = Math.max(0, this.flash - dt * 2.5);
    this.hurtFx = Math.max(0, this.hurtFx - dt * 1.6);
    const pp = this.post.params;
    pp.fear = this.fearFx;
    pp.warp = this.warp * this.warp * 0.32;
    pp.flash = this.flash;
    pp.hurt = this.hurtFx;
    pp.desat = !p.alive ? 0.7 : p.hp === 1 ? 0.35 + this.beatPulse * 0.1 : p.hp < p.maxHp ? 0.12 : 0.04;

    this.updateAmbient(dt);
    this.updateExplored(dt);
    if (this.mapOpen) {
      drawMap(this.ui.mapCanvas(), this.maze, this.explored, {
        px: p.x,
        pz: p.z,
        lookX: p.lookX,
        lookZ: p.lookZ,
        keys: this.keys,
        pickups: this.pickups,
        door: { seen: this.doorSeen, unlocked: this.door.state !== 'locked' },
        t: this.t,
      });
    }
  }

  /** How far the flashlight beam travels before it lands on a wall, the floor or a creature. */
  private beamDistance(): number {
    const p = this.player;
    const cam = this.camera.position;
    const cp = Math.cos(p.pitch);
    const dx = p.lookX * cp;
    const dz = p.lookZ * cp;
    const dy = Math.sin(p.pitch) - 0.03; // positive pitch looks up
    let d = 8;
    if (dy < -0.01) d = Math.min(d, cam.y / -dy);
    if (dy > 0.01) d = Math.min(d, (WORLD.height - cam.y) / dy);
    for (let s = 0.15; s < d; s += 0.12) {
      if (this.maze.pointSolid(cam.x + dx * s, cam.z + dz * s)) {
        d = s;
        break;
      }
    }
    for (const m of this.monsters) {
      const ox = m.x - cam.x;
      const oz = m.z - cam.z;
      const along = ox * dx + oz * dz;
      if (along > 0 && along < d && Math.hypot(ox - dx * along, oz - dz * along) < 0.45) d = along - 0.2;
      // Its face can come much closer than its body.
      const h = m.model.headPosition(this.v1);
      const hx = h.x - cam.x;
      const hy = h.y - cam.y;
      const hz = h.z - cam.z;
      const ha = hx * dx + hy * dy + hz * dz;
      if (ha > 0 && ha < d && Math.hypot(hx - dx * ha, hy - dy * ha, hz - dz * ha) < 0.4) d = ha - 0.08;
    }
    return Math.max(0.2, d);
  }

  private nearestMonster(): { d: number; hunting: boolean } {
    let d = Infinity;
    let hunting = false;
    for (const m of this.monsters) {
      const pd = this.playerField.at(m.x, m.z);
      if (pd < d) {
        d = pd;
        hunting = m.hunting;
      }
    }
    return { d, hunting };
  }

  // ================================================================ interaction

  private interact() {
    const p = this.player;
    const door = this.door;
    // Aim at the maze-side face of the door.
    const fx = door.x + door.inX * (WORLD.wall / 2);
    const fz = door.z + door.inZ * (WORLD.wall / 2);
    const dx = fx - p.x;
    const dz = fz - p.z;
    const d = Math.hypot(dx, dz);
    const facing = (dx * p.lookX + dz * p.lookZ) / Math.max(d, 0.01) > 0.45;
    const near = d < PLAYER.interactRange && facing && door.state !== 'open' && door.state !== 'opening';
    const verb = this.input.isTouch ? 'Tap [Door]' : 'Press [E]';
    if (near) {
      this.ui.prompt(door.state === 'locked' ? `Locked. ${this.keysGot} of ${this.keys.length} keys.` : `${verb} to open the exit`);
      if (this.input.pressed('interact')) {
        if (door.state === 'locked') {
          this.audio.doorLocked(this.doorEmitter);
          this.noise(NOISE.lockedDoor);
        } else {
          door.open();
          this.audio.doorOpen(this.doorEmitter);
          this.noise(NOISE.lockedDoor);
        }
      }
    } else this.ui.prompt(null);

    // Walk through the open doorway to escape.
    if (door.state === 'open' || door.state === 'opening') {
      const ti = this.maze.tileAt(p.x);
      const tj = this.maze.tileAt(p.z);
      const past = (p.x - door.x) * -door.inX + (p.z - door.z) * -door.inZ;
      if ((ti === this.maze.exit.ti && tj === this.maze.exit.tj) || past > -0.2) {
        if (door.state === 'open') this.escape();
      }
    }
  }

  private collect() {
    const p = this.player;
    const r = PLAYER.pickupRange;
    for (const k of this.keys) {
      if (k.collected || Math.hypot(k.x - p.x, k.z - p.z) > r) continue;
      k.collected = true;
      k.group.visible = false;
      this.keysGot++;
      this.audio.keyChime();
      this.noise(NOISE.keyPickup);
      this.ui.setKeys(this.keysGot, this.keys.length);
      const total = this.keys.length;
      if (this.keysGot >= total) {
        this.door.unlock();
        this.doorSeen = true;
        this.audio.doorUnlock(this.doorEmitter);
        this.ui.toast('Somewhere, a heavy lock just gave way. The exit is on your map.', 'good', 4200);
        // Every creature heard that too, and wanders over to see what it was.
        for (const m of this.monsters) m.hear(this.door.x + this.door.inX * 2, this.door.z + this.door.inZ * 2, 100, 60, this.ctx);
      } else this.ui.toast(`Key ${this.keysGot} of ${total}`, 'good', 1800);
      if (this.mode === 'run' && levelSpec(this.level).spawnAtKeys.includes(this.keysGot)) {
        const token = this.levelToken;
        window.setTimeout(() => {
          if (token === this.levelToken && (this.state === 'playing' || this.state === 'paused')) this.spawnMonster(true);
        }, 2500);
      }
    }
    for (const it of this.pickups) {
      if (it.taken || Math.hypot(it.x - p.x, it.z - p.z) > r) continue;
      let msg = '';
      switch (it.kind) {
        case 'battery':
          p.battery = Math.min(1, p.battery + 0.5);
          msg = 'Battery. The light will last a while longer.';
          break;
        case 'freeze':
          p.cryo++;
          this.ui.setCryo(p.cryo);
          msg = this.input.isTouch ? 'Cryo charge. Tap Cryo to freeze anything close.' : 'Cryo charge. Press G to freeze anything close.';
          break;
        case 'adrenaline':
          p.boostT = 10;
          p.stamina = PLAYER.staminaMax;
          p.winded = false;
          msg = 'Adrenaline. Ten seconds of running without tiring.';
          break;
        case 'medkit':
          if (p.hp >= p.maxHp) {
            this.ui.prompt('Health is already full.');
            continue;
          }
          p.hp++;
          this.ui.setHearts(p.hp, p.maxHp);
          msg = 'Patched up.';
          break;
      }
      it.taken = true;
      it.group.visible = false;
      this.audio.pickup();
      this.ui.toast(msg, '', 2400);
    }
  }

  private useCryo() {
    const p = this.player;
    if (p.cryo <= 0) {
      this.ui.toast('No cryo charges.', '', 1200);
      return;
    }
    p.cryo--;
    this.ui.setCryo(p.cryo);
    this.audio.cryo();
    this.ui.frost();
    let hit = 0;
    for (const m of this.monsters) {
      if (Math.hypot(m.x - p.x, m.z - p.z) < 10 && this.maze.lineClear(p.x, p.z, m.x, m.z)) {
        m.stun();
        hit++;
      }
    }
    this.ui.toast(hit ? `Frozen for ${MONSTER.stunTime} seconds. Go.` : 'The cold hits nothing.', hit ? 'good' : '', 1800);
    this.noise(6);
  }

  // ================================================================ lighting & discovery

  private updateTorchBounce(origin: THREE.Vector3, dir: THREE.Vector3) {
    const light = this.bounce;
    const n = this.bounceNormal;
    const limit = 11;
    const d = this.flashlight.intensity > 0 && !this.torchDropped ? shellHit(this.maze, origin, dir, limit, n) : Infinity;
    this.bounceRay.set(origin, dir);
    if (!Number.isFinite(d) || furnitureBlocks(this.maze, origin, dir, d) || this.monsters.some(m => this.creatureBlocksBounce(m.model, d)) ||
        (this.titleWatcher && this.creatureBlocksBounce(this.titleWatcher, d))) {
      light.intensity = 0;
      light.shadow.autoUpdate = !light.shadow.map;
      return;
    }
    // Offset the returning light into the room. Its wide cone faces away from the illuminated
    // surface, and a coarse shadow map keeps this diffuse fill on the near side of other walls.
    light.position.copy(origin).addScaledVector(dir, d).addScaledVector(n, 0.07);
    light.target.position.copy(light.position).add(n);
    const zone = tileZone(this.maze, this.zones, this.maze.tileAt(light.position.x), this.maze.tileAt(light.position.z));
    const albedo = n.y > 0 ? this.bounceFloors[zone] : n.y < 0 ? this.bounceCeiling : this.bounceWalls[zone];
    light.color.copy(this.flashlight.color).multiply(albedo);
    const cosine = Math.max(0, -n.dot(dir));
    light.intensity = this.flashlight.intensity * 0.27 * cosine * (1 - THREE.MathUtils.smoothstep(d, 5, limit));
    light.shadow.autoUpdate = true;
  }

  /**
   * Runs after the world matrices are updated and before the shadow pass. A shadow map is only
   * redrawn when the drawing would differ from the one it holds (see ShadowWatch), and a dark
   * torch needs none, so skipping those changes nothing on screen.
   */
  private settleShadows() {
    const torch = this.flashlight.shadow;
    torch.autoUpdate = this.flashlight.intensity > 0 || !torch.map;
    if (!this.pool.some((s) => s.refresh)) return;
    this.shadowScan.scan(this.scene);
    const walled = this.wallShadowSides();
    for (const slot of this.pool) {
      if (!slot.refresh) continue;
      const sight = walled && slot.lamp ? this.sightFor(slot.lamp, slot.light, walled === 2) : null;
      if (slot.watch.changed(this.shadowScan, slot.light, sight) || slot.refresh === 2) slot.light.shadow.needsUpdate = true;
      slot.refresh = 0;
    }
  }

  /**
   * How the walls are drawn into shadow maps where the maze plan says they stand: 2 from both
   * sides, 1 from the far side only (as single-sided faces are), 0 not reliably.
   */
  private wallShadowSides(): 0 | 1 | 2 {
    const w = this.walls;
    if (!w || !this.shadowScan.casters.includes(w) || !w.matrixWorld.equals(IDENTITY)) return 0;
    const mats = w.material as THREE.Material[];
    if (!mats.every((m) => m.visible && m.side === THREE.FrontSide)) return 0;
    return mats.every((m) => m.shadowSide === THREE.DoubleSide) ? 2 : mats.every((m) => m.shadowSide === null || m.shadowSide === THREE.BackSide) ? 1 : 0;
  }

  /** What a lamp's light can see past the walls, or null if the lamp has moved since it was first asked. */
  private sightFor(lamp: Lamp, light: THREE.PointLight, bothSides: boolean): Sight | null {
    const e = light.matrixWorld.elements;
    const known = this.sights.get(lamp);
    if (!known || known.bothSides !== bothSides) {
      // In plan the shadow map's cube reaches the light's distance times root two; casters stretch it a few metres.
      const sight = new Sight(this.maze, e[12], e[13], e[14], light.distance * Math.SQRT2 + 8, WORLD.height, bothSides);
      this.sights.set(lamp, { x: e[12], y: e[13], z: e[14], bothSides, sight });
      return sight;
    }
    if (known.x !== e[12] || known.y !== e[13] || known.z !== e[14]) known.sight = null;
    return known.sight;
  }

  /** A posed capsule from the feet to the skull keeps a close creature's silhouette off the wall probe. */
  private creatureBlocksBounce(model: CreatureModel, distance: number) {
    const root = model.root.position;
    if (this.bounceRay.origin.distanceToSquared(root) > (distance + 2.5) ** 2) return false;
    const head = model.headPosition(this.bounceHead);
    const separation = this.bounceRay.distanceSqToSegment(root, head, this.v3);
    return separation < 0.45 ** 2 && this.v3.distanceToSquared(this.bounceRay.origin) < distance ** 2;
  }

  private updateLamps(dt: number) {
    const cam = this.camera.position;
    for (const l of this.lamps) {
      let level = lampLevel(l, this.t) * this.director.lampScale(l, this.t);
      // Lights stutter around the creature when it is on the move.
      for (const m of this.monsters) {
        if (m.state === 'patrol' || m.state === 'stunned') continue;
        if (Math.hypot(m.x - l.x, m.z - l.z) < 7 && Math.sin(this.t * 41 + l.seed) + Math.sin(this.t * 17 + l.seed * 2) > 0.8) level *= 0.08;
      }
      l.level = level;
      if (l.bulb) l.bulb.emissiveIntensity = l.level * 2.6;
    }
    this.poolT -= dt;
    if (this.poolT <= 0) {
      this.poolT = 0.2;
      const ranked = this.lamps
        .filter((l) => lampLive(l, this.t))
        .map((l) => {
          let d = (l.x - cam.x) ** 2 + (l.z - cam.z) ** 2 - (l.priority ?? 0);
          // A visible lamp down the corridor contributes more than a slightly nearer one behind a wall.
          if (this.bounce.visible && !this.maze.lineClear(cam.x, cam.z, l.x, l.z)) d += 36;
          return { l, d };
        })
        .sort((a, b) => a.d - b.d)
        .slice(0, this.pool.length)
        .map((r) => r.l);
      // Keep lamps that are still wanted in their slot; give free slots to new ones.
      for (const slot of this.pool) if (slot.lamp && !ranked.includes(slot.lamp)) slot.lamp = null;
      for (const l of ranked) {
        if (this.pool.some((s) => s.lamp === l)) continue;
        const free = this.pool.find((s) => !s.lamp);
        if (free) {
          free.lamp = l;
          free.fade = 0;
        }
      }
      // Reserve the most detailed, frequently refreshed shadow map for the nearest fixture.
      const near = this.pool.find((s) => s.lamp === ranked[0]);
      const first = this.pool[0];
      if (near && near !== first) {
        [near.lamp, first.lamp] = [first.lamp, near.lamp];
        [near.fade, first.fade] = [first.fade, near.fade];
      }
    }
    for (const [i, slot] of this.pool.entries()) {
      const l = slot.lamp;
      const light = slot.light;
      if (!l) {
        light.intensity = 0;
        slot.shadowLamp = null;
        slot.refresh = 0;
        // A samplerCubeShadow must have a depth cubemap even when the light is dark.
        if (light.castShadow && !light.shadow.map) {
          light.shadow.needsUpdate = true;
          slot.watch.forget();
        }
        continue;
      }
      slot.fade = Math.min(1, slot.fade + dt * 3);
      light.position.set(l.x, l.y + (light.castShadow ? l.emitterLift ?? 0 : 0), l.z);
      if (light.castShadow) fixtureShapes[i].set(l.tubeAxis?.x ?? 0, l.tubeAxis?.y ?? 0, l.tubeAxis?.z ?? 0, l.uplight ?? 0);
      light.color.copy(l.color);
      light.intensity = l.power * l.level * slot.fade;
      const forced = !light.shadow.map || slot.shadowLamp !== l;
      if (light.castShadow && (forced || (light.intensity > 0.03 && this.t >= slot.nextShadow))) {
        // Redrawn just before the shadow pass, and only if the drawing would change (settleShadows).
        slot.refresh = forced ? 2 : 1;
        // Light output can flicker every frame without changing its depth map.
        slot.nextShadow = this.t + (i === 0 ? 1 / 30 : i === 1 ? 1 / 8 : 1 / 7);
        slot.shadowLamp = l;
        light.shadow.radius = l.emitterLift ? 2.4 : 1.3;
      }
    }
  }

  private updateExplored(dt: number) {
    this.exploreT -= dt;
    if (this.exploreT > 0) return;
    this.exploreT = 0.2;
    const m = this.maze;
    const p = this.player;
    const pi = m.tileAt(p.x);
    const pj = m.tileAt(p.z);
    const R = 7;
    for (let j = pj - R; j <= pj + R; j++)
      for (let i = pi - R; i <= pi + R; i++) {
        if (!m.inBounds(i, j) || m.isSolid(i, j)) continue;
        const k = j * m.tw + i;
        if (this.explored[k]) continue;
        const cx = m.tileCenter(i);
        const cz = m.tileCenter(j);
        if (Math.hypot(cx - p.x, cz - p.z) < 13 && m.lineClear(p.x, p.z, cx, cz)) this.explored[k] = 1;
      }
    const see = (x: number, z: number) => Math.hypot(x - p.x, z - p.z) < 15 && m.lineClear(p.x, p.z, x, z);
    for (const k of this.keys) if (!k.seen && see(k.x, k.z)) k.seen = true;
    for (const it of this.pickups) if (!it.seen && see(it.x, it.z)) it.seen = true;
    if (!this.doorSeen && see(this.door.x + this.door.inX * (WORLD.wall / 2 + 0.05), this.door.z + this.door.inZ * (WORLD.wall / 2 + 0.05))) this.doorSeen = true;
  }

  // ================================================================ endings

  private die() {
    this.state = 'dead';
    // The maze goes quiet behind the result: nothing keeps playing under it but a faint drone.
    this.audio.duck(0, 2.4, 0.3);
    this.audio.setTension(0);
    this.input.exitLock();
    this.input.enabled = false;
    this.ui.hud(false);
    this.ui.touch(false);
    this.ui.objective(null);
    const escaped = this.level - 1;
    const before = standingOf(standings(this.runs.filter((r) => r !== this.run)), this.name);
    this.saveRun(escaped);
    this.run = null;
    const board = standings(this.runs);
    const mine = standingOf(board, this.name);
    const best = !!mine && mine.levels === escaped && (!before || escaped > before.levels || (escaped === before.levels && this.runTime < before.time));
    const lv = escaped === 1 ? '1 level' : `${escaped} levels`;
    this.ui.verdict(
      'dead',
      `${this.name} escaped ${lv}.` + (mine ? ` ${best && before ? 'A new personal best, ' : best ? 'That puts you ' : 'Your best stays '}#${mine.rank} of ${board.length} on the board.` : ''),
    );
    this.ui.stats('dead', [
      ['Died on level', String(this.level)],
      ['Keys found there', `${this.keysGot} of ${this.keys.length}`],
      ['Total run time', fmtTime(this.runTime)],
      ['Times it saw you', String(this.stats.spotted)],
    ]);
    this.ui.board('dead', boardRows(board, this.name, 5), this.name, '');
    this.showRecords();
    this.ui.show('dead');
  }

  private escape() {
    if (this.state !== 'playing') return;
    this.state = 'escaping';
    this.stateT = 0;
    this.input.enabled = false;
    this.aiming = false;
    this.blinkMarker.visible = false;
    this.ui.prompt(null);
    this.ui.map(false);
    this.ui.fade(1, true);
    this.audio.duck(0.15, 1.2);
  }

  private escaped() {
    this.state = 'won';
    this.input.exitLock();
    this.ui.hud(false);
    this.ui.touch(false);
    this.ui.objective(null);
    this.audio.setTension(0);
    if (this.mode === 'tutorial') {
      this.tutorialDone = true;
      saveJSON('deadend.tutorial', { done: true });
      this.ui.tutorialHint(false);
      this.ui.show('tutdone');
      window.setTimeout(() => this.ui.fade(0), 50);
      return;
    }
    this.saveRun(this.level);
    const board = standings(this.runs);
    const mine = standingOf(board, this.name);
    const next = levelSpec(this.level + 1);
    const total = next.monsters + next.spawnAtKeys.length;
    this.ui.wonTitle(`You escaped level ${this.level}`);
    this.ui.verdict('won', mine ? `${this.name} is #${mine.rank} of ${board.length} on the board.` : '');
    this.ui.stats('won', [
      ['Time in this maze', fmtTime(this.stats.time)],
      ['Total run time', fmtTime(this.runTime)],
      ['Hearts left', `${this.player.hp} of ${this.player.maxHp}`],
      ['Times it saw you', String(this.stats.spotted)],
      ['Next maze', `${next.size} x ${next.size}, ${next.keys} keys`],
      ['Down there', `${total} creature${total > 1 ? 's' : ''}, ${next.threat.speed > levelSpec(this.level).threat.speed ? 'faster' : 'as fast'}`],
    ]);
    this.ui.show('won');
    window.setTimeout(() => this.ui.fade(0), 50);
  }
}
