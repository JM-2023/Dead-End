/** Trace the part of the room visible in standing water, using the resolved scene colour and depth. */
export const FLOOR_REFLECTION_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform mat4 proj;
uniform mat4 projInv;
uniform vec3 floorNormal;
varying vec2 vUv;

vec2 projectPoint(vec3 p) {
  vec4 clip = proj * vec4(p, 1.0);
  return clip.xy / clip.w * 0.5 + 0.5;
}

// Positive when the ray has passed behind the first visible surface, in view-space metres.
float depthGap(vec3 p, vec2 uv) {
  float ndc = texture2D(tDepth, uv).r * 2.0 - 1.0;
  float sceneZ = -proj[3][2] / (proj[2][2] + ndc);
  return sceneZ - p.z;
}

void main() {
  gl_FragColor = vec4(0.0);
  // Only floor materials write a water mask into the opaque scene's alpha channel.
  if (texture2D(tScene, vUv).a > 0.995) return;
  float ndc = texture2D(tDepth, vUv).r * 2.0 - 1.0;
  vec4 p = projInv * vec4(vUv * 2.0 - 1.0, ndc, 1.0);
  vec3 surface = p.xyz / p.w;
  vec3 incident = normalize(surface);
  float cosTheta = dot(-incident, floorNormal);
  if (cosTheta <= 0.0) return;

  vec3 ray = reflect(incident, floorNormal);
  vec3 origin = surface + floorNormal * 0.025;
  float previous = 0.0;
  float distanceAlongRay = 0.09;
  for (int i = 0; i < 22; ++i) {
    vec3 point = origin + ray * distanceAlongRay;
    if (point.z >= -0.06) return;
    vec2 uv = projectPoint(point);
    if (any(lessThanEqual(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return;
    if (depthGap(point, uv) > 0.0) {
      // Refine the first crossing. Reject silhouette jumps where no surface touches the ray.
      float lo = previous;
      float hi = distanceAlongRay;
      for (int j = 0; j < 5; ++j) {
        float mid = (lo + hi) * 0.5;
        vec3 probe = origin + ray * mid;
        if (depthGap(probe, projectPoint(probe)) > 0.0) hi = mid;
        else lo = mid;
      }
      point = origin + ray * hi;
      uv = projectPoint(point);
      float gap = depthGap(point, uv);
      float confidence = 1.0 - smoothstep(0.035, 0.09 + hi * 0.008, gap);
      vec2 edge = min(uv, 1.0 - uv);
      confidence *= smoothstep(0.0, 0.045, min(edge.x, edge.y)) * (1.0 - smoothstep(9.0, 18.0, hi));
      // Water reflects about two percent head-on and much more at grazing angles.
      float fresnel = 0.0204 + 0.9796 * pow(1.0 - cosTheta, 5.0);
      float weight = fresnel * confidence;
      gl_FragColor = vec4(texture2D(tScene, uv).rgb * weight, weight);
      return;
    }
    previous = distanceAlongRay;
    distanceAlongRay = distanceAlongRay * 1.20 + 0.085;
    if (distanceAlongRay > 18.0) return;
  }
}
`;
