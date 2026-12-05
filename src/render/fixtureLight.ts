import * as THREE from 'three';

// The three point lights all cast shadows, so Three preserves pool order in both scene passes.
// xyz is the half length and orientation of a tube. w is the uplight fraction of its fitting.
export const fixtureShapes = Array.from({ length: 3 }, () => new THREE.Vector4(0, 0, 0, 0));

/** Apply the fitting's emission pattern inside Three's existing per-light loop, before visibility. */
export function applyFixtureLights(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.fixtureShapes = { value: fixtureShapes };
  const getLight = 'getPointLightInfo( pointLight, geometryPosition, directLight );';
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec4 fixtureShapes[3];')
    .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin)
    .replace(getLight, `${getLight}
      {
        vec4 fixture = fixtureShapes[ i ];
        if (fixture.w > 0.0 && directLight.visible) {
          vec3 toCentre = pointLight.position - geometryPosition;
          float down = dot(directLight.direction, viewMatrix[1].xyz);
          // A small upward lobe represents light escaping past the reflector and local scattering.
          directLight.color *= mix(fixture.w, 1.18, smoothstep(-0.46, 0.72, down));
          float len = length(fixture.xyz);
          if (len > 0.0) {
            vec3 axis = mat3(viewMatrix) * (fixture.xyz / len);
            float along = dot(toCentre, axis);
            vec3 perp = toCentre - along * axis;
            float radius = sqrt(dot(perp, perp) + 0.004);
            // Integral of inverse-square attenuation along the tube, normalized to the total output.
            float mean = (atan((along + len) / radius) - atan((along - len) / radius)) / (2.0 * len * radius);
            directLight.color *= mean * max(dot(toCentre, toCentre), 0.01);
            // The nearest part of the emitter to the mirror ray supplies the specular highlight.
            vec3 reflected = reflect(-geometryViewDir, geometryNormal);
            float align = dot(reflected, axis);
            float t = (align * dot(reflected, toCentre) - along) / max(0.02, 1.0 - align * align);
            directLight.direction = normalize(toCentre + clamp(t, -len, len) * axis);
          }
        }
      }`);
}
