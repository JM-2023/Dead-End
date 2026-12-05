import * as THREE from 'three';

const tileSize = 192;

/** World shadow maps cannot resolve a finger resting on the torch. Keep a small depth map
 * of the two held meshes for each of the three practical lights and the returning beam. */
export class GripShadows {
  private target = new THREE.WebGLRenderTarget(tileSize * 2, tileSize * 2, {
    depthTexture: new THREE.DepthTexture(tileSize * 2, tileSize * 2, THREE.UnsignedIntType),
  });
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-0.17, 0.17, 0.17, -0.17, 0.02, 1.25);
  private centre = new THREE.Vector3(0.015, -0.023, 0.034);
  private local = new THREE.Matrix4();
  private initialized = false;
  private direction = new THREE.Vector3();
  private matrices = Array.from({ length: 4 }, () => new THREE.Matrix4());
  private directions = Array.from({ length: 4 }, () => new THREE.Vector3());

  constructor(hand: THREE.Mesh, torch: THREE.Mesh, private lights: (THREE.PointLight | THREE.SpotLight)[]) {
    // Both silhouettes are closed. Their back faces preserve the contact under a finger
    // without comparing its exposed skin against its own quantised front surface.
    const depth = new THREE.MeshDepthMaterial({ side: THREE.BackSide });
    depth.colorWrite = false;
    this.target.depthTexture!.compareFunction = THREE.LessEqualCompare;
    this.target.depthTexture!.minFilter = THREE.LinearFilter;
    this.target.depthTexture!.magFilter = THREE.LinearFilter;
    this.target.scissorTest = true;
    for (const mesh of [hand, torch]) {
      this.scene.add(new THREE.Mesh(mesh.geometry, depth));
      this.attach(mesh.material as THREE.Material);
    }
  }

  private attach(material: THREE.Material) {
    const shade = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + '-grip';
    material.onBeforeCompile = (shader, renderer) => {
      shade.call(material, shader, renderer);
      shader.uniforms.gripDepth = { value: this.target.depthTexture };
      shader.uniforms.gripMatrix = { value: this.matrices };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGripPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGripPos = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vGripPos;
          uniform mat4 gripMatrix[4];
          uniform highp sampler2DShadow gripDepth;
          float gripVisibility(int slot, vec3 n, vec3 l) {
            vec3 localUV = (gripMatrix[slot] * vec4(vGripPos, 1.0)).xyz * 0.5 + 0.5;
            if (any(lessThan(localUV, vec3(0.01))) || any(greaterThan(localUV, vec3(0.99)))) return 1.0;
            vec2 tile = vec2(float(slot % 2), float(slot / 2));
            vec2 uv = (localUV.xy + tile) * 0.5;
            float bias = 0.00048 + (1.0 - clamp(dot(n, l), 0.0, 1.0)) * 0.0012;
            float z = localUV.z - bias;
            vec2 texel = 1.0 / vec2(textureSize(gripDepth, 0));
            vec2 tap = texel * 0.65;
            float sum = texture(gripDepth, vec3(uv + tap, z)) + texture(gripDepth, vec3(uv - tap, z));
            sum += texture(gripDepth, vec3(uv + vec2(tap.x, -tap.y), z)) + texture(gripDepth, vec3(uv - vec2(tap.x, -tap.y), z));
            return sum * 0.25;
          }`)
        .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin);
      // Shadow the incident light before either its specular response or the skin scattering.
      for (const [kind, slot] of [['Point', 'UNROLLED_LOOP_INDEX'], ['Spot', '3']]) {
        const call = `get${kind}LightInfo( ${kind.toLowerCase()}Light, geometryPosition, directLight );`;
        shader.fragmentShader = shader.fragmentShader.replace(call, call +
          `\nif (directLight.visible) directLight.color *= gripVisibility(${slot}, geometryNormal, directLight.direction);`);
      }
    };
    material.needsUpdate = true;
  }

  update(renderer: THREE.WebGLRenderer, hold: THREE.Object3D) {
    this.local.copy(hold.matrixWorld).invert();
    const previous = renderer.getRenderTarget();
    let drawn = false;
    try {
      if (!this.initialized) {
        // The first frame can be a blackout. Bind a complete comparison texture in that case too.
        renderer.setRenderTarget(this.target);
        renderer.clear(false, true, false);
        this.initialized = drawn = true;
      }
      this.lights.forEach((light, i) => {
        if (!light.visible || light.intensity <= 0) return;
        const direction = this.direction.setFromMatrixPosition(light.matrixWorld).applyMatrix4(this.local).sub(this.centre).normalize();
        // The grip pose is fixed. Translation or flicker alone does not invalidate its depth.
        if (direction.dot(this.directions[i]) > 0.99996) return;
        this.directions[i].copy(direction);
        this.camera.position.copy(this.centre).addScaledVector(direction, 0.65);
        this.camera.lookAt(this.centre);
        this.camera.updateMatrixWorld();
        this.matrices[i].multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
        this.target.viewport.set((i % 2) * tileSize, Math.floor(i / 2) * tileSize, tileSize, tileSize);
        this.target.scissor.copy(this.target.viewport);
        renderer.setRenderTarget(this.target);
        drawn = true;
        renderer.render(this.scene, this.camera);
      });
    } finally {
      if (drawn) renderer.setRenderTarget(previous);
    }
  }
}
