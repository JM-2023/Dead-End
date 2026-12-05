import * as THREE from 'three';

/**
 * A shadow map only needs redrawing when the drawing would come out different: the light has
 * moved, or something it can see that casts a shadow has moved, changed pose, appeared or
 * disappeared. Lamps hang still and most of a level never moves, so most refreshes would redraw
 * the same picture.
 *
 * ShadowScan lists every shadow caster the shadow pass would draw, with bounds, on frames when a
 * map is due. It must run after world matrices are updated and before the shadow pass:
 * `scene.onBeforeRender` is exactly that point. Each light keeps a ShadowWatch: a record of the
 * light and of every caster that could show in its map, as of its last redraw. A caster cannot
 * show when it lies outside the map's reach, or entirely behind walls (an Occluder says which).
 * When nothing in the record has changed and nothing new could show, the redraw is skipped, and
 * the map is the same as if it had been redrawn.
 */

/** Bounds of something that might be anywhere. */
const UNBOUNDED = Infinity;

const sphere = new THREE.Sphere();
const box = new THREE.Box3();
const v = new THREE.Vector3();

const posVersion = (g: THREE.BufferGeometry) => {
  const p = g.getAttribute('position');
  if (!p) return -1;
  return (p as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (p as THREE.InterleavedBufferAttribute).data.version : (p as THREE.BufferAttribute).version;
};

interface GeoBounds {
  box: THREE.Box3;
  sphere: THREE.Sphere;
}

/** Each geometry's own bounds, kept apart from three's cached ones and refreshed when its vertices change. */
const geoBounds = new WeakMap<THREE.BufferGeometry, { version: number; bounds: GeoBounds | null }>();

function geometryBounds(g: THREE.BufferGeometry): GeoBounds | null {
  const version = posVersion(g);
  const known = geoBounds.get(g);
  if (known && known.version === version) return known.bounds;
  let bounds: GeoBounds | null = null;
  const p = g.getAttribute('position');
  if (p && p.count && !g.morphAttributes.position) {
    const b = new THREE.Box3().setFromBufferAttribute(p as THREE.BufferAttribute);
    const c = b.getCenter(new THREE.Vector3());
    let r2 = 0;
    for (let k = 0; k < p.count; k++) r2 = Math.max(r2, c.distanceToSquared(v.fromBufferAttribute(p as THREE.BufferAttribute, k)));
    bounds = { box: b, sphere: new THREE.Sphere(c, Math.sqrt(r2)) };
  }
  geoBounds.set(g, { version, bounds });
  return bounds;
}

/**
 * For a skinned mesh: how far its vertices reach from each bone, measured in the bone's own frame.
 * A vertex follows a weighted average of where its bones carry it, so wherever the bones go it stays
 * inside the balls of these radii around them (scaled with each bone). Null when that does not hold.
 */
const skinReaches = new WeakMap<THREE.SkinnedMesh, { geo: THREE.BufferGeometry; version: number; reach: Float64Array | null }>();

function skinReach(mesh: THREE.SkinnedMesh): Float64Array | null {
  const g = mesh.geometry;
  const version = posVersion(g);
  const known = skinReaches.get(mesh);
  if (known && known.geo === g && known.version === version) return known.reach;
  let reach: Float64Array | null = null;
  const p = g.getAttribute('position');
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  const bones = mesh.skeleton.bones;
  if (p && si && sw && !g.morphAttributes.position && mesh.bindMode === THREE.AttachedBindMode) {
    reach = new Float64Array(bones.length).fill(-1);
    const toBone = mesh.skeleton.boneInverses.map((inv) => new THREE.Matrix4().multiplyMatrices(inv, mesh.bindMatrix));
    const idx = [0, 0, 0, 0];
    const wt = [0, 0, 0, 0];
    for (let k = 0; k < p.count && reach; k++) {
      let sum = 0;
      for (let c = 0; c < 4; c++) {
        idx[c] = si.getComponent(k, c);
        wt[c] = sw.getComponent(k, c);
        sum += wt[c];
      }
      if (Math.abs(sum - 1) > 1e-5) {
        reach = null;
        break;
      }
      for (let c = 0; c < 4; c++) {
        if (wt[c] === 0) continue;
        const b = idx[c];
        if (!toBone[b]) {
          reach = null;
          break;
        }
        const d = v.fromBufferAttribute(p as THREE.BufferAttribute, k).applyMatrix4(toBone[b]).length();
        if (d > reach[b]) reach[b] = d;
      }
    }
  }
  skinReaches.set(mesh, { geo: g, version, reach });
  return reach;
}

/** Rounding in the skinning maths, with room to spare, in metres. */
const SKIN_SLACK = 1e-3;

/**
 * Bounds of a skinned mesh in its current pose, from its bones: a sphere, and the height range
 * in `span`. False when they cannot be known.
 */
function poseBounds(mesh: THREE.SkinnedMesh, out: THREE.Sphere, span: number[]): boolean {
  const reach = skinReach(mesh);
  if (!reach) return false;
  const bones = mesh.skeleton.bones;
  box.makeEmpty();
  for (let b = 0; b < bones.length; b++) if (reach[b] >= 0) box.expandByPoint(v.setFromMatrixPosition(bones[b].matrixWorld));
  if (box.isEmpty()) return false;
  box.getCenter(out.center);
  let r = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let b = 0; b < bones.length; b++) {
    if (reach[b] < 0) continue;
    const e = bones[b].matrixWorld.elements;
    const scale = Math.sqrt(Math.max(e[0] * e[0] + e[1] * e[1] + e[2] * e[2], e[4] * e[4] + e[5] * e[5] + e[6] * e[6], e[8] * e[8] + e[9] * e[9] + e[10] * e[10]));
    const ball = reach[b] * scale + SKIN_SLACK;
    r = Math.max(r, out.center.distanceTo(v.set(e[12], e[13], e[14])) + ball);
    lo = Math.min(lo, e[13] - ball);
    hi = Math.max(hi, e[13] + ball);
  }
  out.radius = r;
  span[0] = lo;
  span[1] = hi;
  return true;
}

const span = [0, 0];

/** Numbers per caster in ShadowScan.bounds. */
export const STRIDE = 6;

export class ShadowScan {
  readonly casters: THREE.Object3D[] = [];
  /**
   * Per caster, in world space: bounding sphere centre x, y, z and radius (Infinity when unknown),
   * then the lowest and highest it reaches.
   */
  readonly bounds: number[] = [];

  /** List the casters the shadow pass would draw: visible all the way up, castShadow, and drawable. */
  scan(scene: THREE.Object3D) {
    this.casters.length = 0;
    this.bounds.length = 0;
    scene.traverseVisible((o) => {
      if (!o.castShadow) return;
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh && !(o as THREE.Line).isLine && !(o as THREE.Points).isPoints) return;
      let r = UNBOUNDED;
      const skin = o as THREE.SkinnedMesh;
      if (skin.isSkinnedMesh) {
        if (poseBounds(skin, sphere, span)) r = sphere.radius;
      } else if (!(o as THREE.InstancedMesh).isInstancedMesh && !(o as THREE.BatchedMesh).isBatchedMesh && !mesh.morphTargetInfluences?.length) {
        const gb = geometryBounds(mesh.geometry);
        if (gb) {
          sphere.copy(gb.sphere).applyMatrix4(o.matrixWorld);
          r = sphere.radius;
          // The box, turned and scaled into world space, gives the height range.
          const e = o.matrixWorld.elements;
          const c = gb.box.getCenter(v).applyMatrix4(o.matrixWorld);
          const hx = (gb.box.max.x - gb.box.min.x) / 2;
          const hy = (gb.box.max.y - gb.box.min.y) / 2;
          const hz = (gb.box.max.z - gb.box.min.z) / 2;
          const half = Math.abs(e[1]) * hx + Math.abs(e[5]) * hy + Math.abs(e[9]) * hz;
          span[0] = c.y - half;
          span[1] = c.y + half;
        }
      }
      this.casters.push(o);
      if (r === UNBOUNDED) this.bounds.push(0, 0, 0, UNBOUNDED, -Infinity, Infinity);
      else this.bounds.push(sphere.center.x, sphere.center.y, sphere.center.z, r, span[0], span[1]);
    });
  }
}

/** Blocks sight between a light and parts of the level (see Sight). */
export interface Occluder {
  /**
   * True when the light cannot see anything within radius r of (x, z) in plan, between heights
   * `low` and `high`.
   */
  hides(x: number, z: number, r: number, low: number, high: number): boolean;
}

const pushMatrix = (out: number[], m: THREE.Matrix4) => {
  const e = m.elements;
  for (let i = 0; i < 16; i++) out.push(e[i]);
};

const same = (a: number[], b: number[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const tex = (t: THREE.Texture | null | undefined) => (t ? t.id : -1);
/** Materials carry a unique id at runtime that the type declarations leave out. */
const matId = (m: THREE.Material) => (m as unknown as { id: number }).id;

/** Everything about a caster that the shadow pass reads when drawing it. */
function describe(o: THREE.Object3D, out: number[]) {
  out.length = 0;
  const mesh = o as THREE.Mesh;
  const g = mesh.geometry;
  out.push(o.layers.mask, g.id, posVersion(g), g.index ? g.index.version : -1, g.drawRange.start, g.drawRange.count, g.groups.length);
  pushMatrix(out, o.matrixWorld);
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const mat of mats) {
    const m = mat as THREE.MeshStandardMaterial;
    out.push(matId(m), m.version, m.visible ? 1 : 0, m.side, m.shadowSide ?? -1, m.wireframe ? 1 : 0, m.alphaTest, m.alphaToCoverage ? 1 : 0, m.clipShadows ? 1 : 0);
    if (m.alphaTest > 0 || m.alphaToCoverage) out.push(tex(m.map), m.map?.version ?? -1, tex(m.alphaMap), m.alphaMap?.version ?? -1);
    if (m.displacementMap) out.push(tex(m.displacementMap), m.displacementMap.version, m.displacementScale, m.displacementBias);
  }
  const custom = (o as THREE.Mesh).customDistanceMaterial ?? (o as THREE.Mesh).customDepthMaterial;
  if (custom) out.push(matId(custom), custom.version);
  if (mesh.morphTargetInfluences) for (const w of mesh.morphTargetInfluences) out.push(w);
  const skin = o as THREE.SkinnedMesh;
  if (skin.isSkinnedMesh) {
    pushMatrix(out, skin.bindMatrix);
    for (const bone of skin.skeleton.bones) pushMatrix(out, bone.matrixWorld);
  }
  const inst = o as THREE.InstancedMesh;
  if (inst.isInstancedMesh) out.push(inst.count, inst.instanceMatrix.version);
}

export class ShadowWatch {
  /** The light as of the last redraw. */
  private lit: number[] = [];
  private next: number[] = [];
  /** Every caster that could show in the map at the last redraw, by object id. */
  private drawn = new Map<number, number[]>();
  /** Casters `hiddenBy` found hidden from this light, as they were then. */
  private hidden = new Map<number, number[]>();
  private hiddenBy: Occluder | null = null;
  private seen = new Set<number>();
  private desc: number[] = [];

  /**
   * True when what `light` would draw into its shadow map may differ from the last time this
   * returned true (or since `forget`). Call it only when the map is redrawn if it says so, so the
   * record always matches the map. `sight`, if given, must be for the light where it is now.
   */
  changed(scan: ShadowScan, light: THREE.PointLight, sight: Occluder | null = null): boolean {
    const lit = this.next;
    lit.length = 0;
    pushMatrix(lit, light.matrixWorld);
    const shadow = light.shadow;
    const cam = shadow.camera;
    // The map's six views end at the far plane on every side: a cube around the light.
    const cube = light.distance || cam.far;
    lit.push(cube, cam.near, shadow.mapSize.x, shadow.mapSize.y, cam.layers.mask);
    const e = light.matrixWorld.elements;
    const lx = e[12];
    const ly = e[13];
    const lz = e[14];
    const lightSame = same(lit, this.lit);
    if (!lightSame || sight !== this.hiddenBy) this.hidden.clear();
    this.hiddenBy = sight;
    const { casters, bounds } = scan;
    const desc = this.desc;

    if (lightSame) {
      // Unchanged when every recorded caster is still there as it was, and anything else that
      // could reach the map is hidden from the light.
      let unchanged = true;
      this.seen.clear();
      for (let k = 0; k < casters.length && unchanged; k++) {
        if (!this.inReach(bounds, k, lx, ly, lz, cube)) continue;
        const o = casters[k];
        describe(o, desc);
        const was = this.drawn.get(o.id);
        if (was) {
          if (same(was, desc)) this.seen.add(o.id);
          else unchanged = false;
        } else if (!this.isHidden(o.id, desc, bounds, k, sight)) {
          unchanged = false;
        }
      }
      if (unchanged && this.seen.size === this.drawn.size) return false;
    }

    // Redraw: record the light and everything that could show in its map now.
    this.next = this.lit;
    this.lit = lit;
    const drawn = this.drawn;
    this.seen.clear();
    for (let k = 0; k < casters.length; k++) {
      if (!this.inReach(bounds, k, lx, ly, lz, cube)) continue;
      const o = casters[k];
      describe(o, desc);
      if (this.isHidden(o.id, desc, bounds, k, sight)) continue;
      const rec = drawn.get(o.id);
      if (rec) {
        rec.length = 0;
        for (const x of desc) rec.push(x);
      } else drawn.set(o.id, desc.slice());
      this.seen.add(o.id);
    }
    for (const id of drawn.keys()) if (!this.seen.has(id)) drawn.delete(id);
    return true;
  }

  /** The map was redrawn behind this watch's back: the next check must redraw it again. */
  forget() {
    this.lit.length = 0;
    this.drawn.clear();
    this.hidden.clear();
  }

  /** Whether caster k may reach into the map: into the cube of half size `cube` around the light. */
  private inReach(bounds: number[], k: number, lx: number, ly: number, lz: number, cube: number): boolean {
    const b = k * STRIDE;
    const r = bounds[b + 3];
    if (r === UNBOUNDED) return true;
    const dx = Math.max(0, Math.abs(bounds[b] - lx) - cube);
    const dy = Math.max(0, Math.abs(bounds[b + 1] - ly) - cube);
    const dz = Math.max(0, Math.abs(bounds[b + 2] - lz) - cube);
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  /** Whether `sight` hides this caster, remembering the answer for as long as the caster and light stay put. */
  private isHidden(id: number, desc: number[], bounds: number[], k: number, sight: Occluder | null): boolean {
    if (!sight) return false;
    const known = this.hidden.get(id);
    if (known && same(known, desc)) return true;
    const b = k * STRIDE;
    if (bounds[b + 3] === UNBOUNDED || !sight.hides(bounds[b], bounds[b + 2], bounds[b + 3], bounds[b + 4], bounds[b + 5])) {
      if (known) this.hidden.delete(id);
      return false;
    }
    if (known) {
      known.length = 0;
      for (const x of desc) known.push(x);
    } else this.hidden.set(id, desc.slice());
    return true;
  }
}
