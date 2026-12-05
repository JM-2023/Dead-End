import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ShadowScan, ShadowWatch, STRIDE, type Occluder } from '../src/render/shadowWatch';

function setup() {
  const scene = new THREE.Scene();
  const light = new THREE.PointLight(0xffffff, 1, 11, 2);
  light.castShadow = true;
  light.position.set(0, 2.5, 0);
  scene.add(light);
  const box = (x: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
    m.position.set(x, 1, z);
    m.castShadow = true;
    scene.add(m);
    return m;
  };
  const scan = new ShadowScan();
  const watch = new ShadowWatch();
  const check = (sight: Occluder | null = null) => {
    scene.updateMatrixWorld();
    scan.scan(scene);
    return watch.changed(scan, light, sight);
  };
  return { scene, light, box, check, scan, watch };
}

describe('shadow map redraws', () => {
  it('redraws only when the light or something it can reach changes', () => {
    const { light, box, check } = setup();
    const near = box(2, 0);
    box(-3, 1);
    const outside = box(13, 0); // beyond the shadow cube on x, though within reach diagonally
    expect(check()).toBe(true); // first drawing
    expect(check()).toBe(false);
    near.position.x += 0.01;
    expect(check()).toBe(true);
    expect(check()).toBe(false);
    outside.position.z += 0.3;
    expect(check()).toBe(false);
    near.rotation.y = 0.2;
    expect(check()).toBe(true);
    light.position.y -= 0.01;
    expect(check()).toBe(true);
    expect(check()).toBe(false);
  });

  it('notices things appearing, vanishing and changing material', () => {
    const { scene, box, check } = setup();
    const a = box(1, 1);
    expect(check()).toBe(true);
    const b = box(-1, 2);
    expect(check()).toBe(true);
    b.visible = false;
    expect(check()).toBe(true);
    a.castShadow = false;
    expect(check()).toBe(true);
    a.castShadow = true;
    expect(check()).toBe(true);
    (a.material as THREE.Material).side = THREE.DoubleSide;
    expect(check()).toBe(true);
    scene.remove(a);
    expect(check()).toBe(true);
    expect(check()).toBe(false);
  });

  it('ignores what stays hidden, and redraws when it comes out', () => {
    const { box, check } = setup();
    const lurker = box(5, 0);
    const sight: Occluder = { hides: (x, _z, r) => x - r > 4 }; // everything beyond x = 4
    expect(check(sight)).toBe(true);
    lurker.position.z += 0.5;
    expect(check(sight)).toBe(false);
    lurker.rotation.y = 1;
    expect(check(sight)).toBe(false);
    lurker.position.x = 3; // steps into view
    expect(check(sight)).toBe(true);
    lurker.position.x = 6; // and back out: it has left the map
    expect(check(sight)).toBe(true);
    lurker.position.z -= 0.5;
    expect(check(sight)).toBe(false);
    // A different occluder is asked afresh.
    expect(check({ hides: () => false })).toBe(true);
    expect(check({ hides: () => false })).toBe(false);
  });

  it('starts over after forget', () => {
    const { box, check, watch } = setup();
    box(1, 0);
    expect(check()).toBe(true);
    watch.forget();
    expect(check()).toBe(true);
    expect(check()).toBe(false);
  });

  it('bounds a skinned mesh in any pose', () => {
    // A two-bone limb, weights blended along it.
    const geo = new THREE.CylinderGeometry(0.1, 0.1, 2, 8, 8);
    geo.translate(0, 1, 0);
    const pos = geo.getAttribute('position');
    const idx: number[] = [];
    const wt: number[] = [];
    for (let k = 0; k < pos.count; k++) {
      const w = THREE.MathUtils.clamp(pos.getY(k) / 2, 0, 1);
      idx.push(0, 1, 0, 0);
      wt.push(1 - w, w, 0, 0);
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wt, 4));
    const root = new THREE.Bone();
    const tip = new THREE.Bone();
    tip.position.y = 1;
    root.add(tip);
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
    mesh.add(root);
    mesh.bind(new THREE.Skeleton([root, tip]));
    mesh.castShadow = true;
    mesh.position.set(2, 0.2, -1);
    const scene = new THREE.Scene();
    scene.add(mesh);
    const scan = new ShadowScan();
    const rnd = new THREE.Vector3();
    const v = new THREE.Vector3();
    for (let pose = 0; pose < 20; pose++) {
      root.rotation.set(Math.sin(pose) * 1.5, pose * 0.7, Math.cos(pose * 1.3));
      tip.rotation.set(Math.cos(pose * 2.1) * 2, 0, Math.sin(pose * 0.4) * 2);
      tip.scale.setScalar(1 + (pose % 3) * 0.3);
      mesh.rotation.y = pose * 0.3;
      scene.updateMatrixWorld(true);
      scan.scan(scene);
      const b = scan.bounds;
      expect(scan.casters[0]).toBe(mesh);
      const centre = rnd.set(b[0], b[1], b[2]);
      for (let k = 0; k < pos.count; k++) {
        mesh.getVertexPosition(k, v).applyMatrix4(mesh.matrixWorld);
        expect(v.distanceTo(centre)).toBeLessThanOrEqual(b[3]);
        expect(v.y).toBeGreaterThanOrEqual(b[4]);
        expect(v.y).toBeLessThanOrEqual(b[5]);
      }
    }
    expect(STRIDE).toBe(6);
  });
});
