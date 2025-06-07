import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ellipsoid, meshSDF, roundCone } from '../src/render/sdf';

describe('sdf mesher', () => {
  it('builds a closed, outward-facing skinned mesh', () => {
    const geo = meshSDF([ellipsoid([0, 0, 0], [0.3, 0.2, 0.25], 0), roundCone([0, 0, 0], [0.5, 0.3, 0], 0.08, 0.04, 1)], { cell: 0.02 });
    const p = geo.getAttribute('position');
    const n = geo.getAttribute('normal');
    const w = geo.getAttribute('skinWeight');
    const idx = geo.getIndex()!;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const vn = new THREE.Vector3();
    let agree = 0;
    for (let t = 0; t < idx.count; t += 3) {
      a.fromBufferAttribute(p, idx.getX(t));
      b.fromBufferAttribute(p, idx.getX(t + 1));
      c.fromBufferAttribute(p, idx.getX(t + 2));
      b.sub(a).cross(c.sub(a));
      vn.fromBufferAttribute(n, idx.getX(t));
      if (b.dot(vn) > 0) agree++;
    }
    expect(idx.count / 3).toBeGreaterThan(1000);
    expect(agree / (idx.count / 3)).toBeGreaterThan(0.995);
    for (let i = 0; i < w.count; i++) expect(w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i)).toBeCloseTo(1, 4);
  });
});
