uniform float uTime;
uniform float uBass;
uniform float uBeat;
uniform vec3 uColorCore;
uniform vec3 uColorRim;

varying vec3 vNormal;
varying vec3 vViewDir;
varying float vDisplacement;

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vViewDir);
  float ndotv = max(dot(n, v), 0.0);
  float fresnel = pow(1.0 - ndotv, 2.8);

  float granules = smoothstep(-0.32, 0.36, vDisplacement);
  vec3 incandescent = vec3(1.0, 0.98, 0.95);
  vec3 photosphere = mix(uColorCore * 1.15, incandescent, granules * (0.62 + uBass * 0.28));
  vec3 limbGlow = mix(photosphere, uColorRim * 1.35, fresnel * 0.88);

  float coreBrightness = 1.1 + pow(ndotv, 1.6) * 0.45;
  float audioBoost = uBass * 0.42 + uBeat * 0.35 + fresnel * 0.55;
  gl_FragColor = vec4(limbGlow * (coreBrightness + audioBoost), 1.0);
}
