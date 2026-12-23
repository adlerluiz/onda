uniform float uTime;
uniform float uBass;
uniform float uBeat;

varying vec3 vNormal;
varying vec3 vViewDir;
varying float vDisplacement;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);

  return mix(
    mix(
      mix(hash(i + vec3(0.0, 0.0, 0.0)), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
      mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x),
      f.y
    ),
    mix(
      mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
      mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x),
      f.y
    ),
    f.z
  );
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.52;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.05 + vec3(13.1, 7.7, 5.3);
    a *= 0.48;
  }
  return v;
}

void main() {
  float plasma = fbm(normal * 2.6 + vec3(uTime * 0.32, -uTime * 0.21, uTime * 0.18)) - 0.5;
  float detail = noise(normal * 7.2 - vec3(uTime * 0.65)) - 0.5;
  float combined = plasma * 0.75 + detail * 0.25;

  float pulse = 1.0 + uBass * 0.16 + uBeat * 0.10;
  float disp = combined * (0.09 + uBass * 0.16 + uBeat * 0.10);
  vDisplacement = combined;

  vec3 displaced = position * pulse + normal * disp;
  vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);

  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);

  gl_Position = projectionMatrix * mvPosition;
}
