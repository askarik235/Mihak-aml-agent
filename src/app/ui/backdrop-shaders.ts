// The programs the graphics card runs for the background (see backdrop.tsx).
const COMMON = `#version 300 es
precision highp float;
uniform float uTime;   // seconds of flow
uniform float uWork;   // 0 calm, 1 Mihak is working
uniform vec2 uView;    // half width and half height of the view at distance 1
uniform vec2 uLook;    // where the mouse is, -1 to 1
uniform vec4 uPlace;   // right, up, tilt, size
const float FAR = 9.0;

mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// One sheet of gold thread: u runs along a thread, v goes from thread to thread.
vec3 sheet(float u, float v) {
  float t = uTime;
  float x = (u - 0.5) * 12.0;
  float w = v - 0.5;
  float twist = x * 0.72 - t * 0.11 + 0.75 * sin(x * 0.55 - t * 0.17) + 0.35 * sin(x * 1.1 + t * 0.13 + 1.7);
  float width = 2.3 + 0.5 * sin(x * 0.61 + t * 0.15) - 0.6 * uWork;
  float ripple = 0.13 * sin(x * 1.7 + w * 5.0 - t * 0.42) + 0.055 * sin(x * 3.6 - w * 8.0 + t * 0.55);
  float fan = w * width * (1.0 + 0.25 * sin(w * 3.0 + x * 0.8 - t * 0.2));
  vec2 across = vec2(cos(twist), sin(twist));
  vec2 yz = across * fan + vec2(-across.y, across.x) * ripple;
  float y = 0.42 * sin(x * 0.55 + t * 0.14) + 0.16 * sin(x * 1.2 - t * 0.2);
  float z = 0.7 * cos(x * 0.45 - t * 0.11);
  return vec3(x, y + yz.x, z + yz.y);
}

vec3 pose(vec3 p) {
  p = p * uPlace.w;
  p.xy = turn(uPlace.z) * p.xy;
  p.xz = turn(0.10 * uLook.x) * p.xz;
  p.yz = turn(-0.07 * uLook.y) * p.yz;
  p.xy += uPlace.xy;
  return p;
}
vec4 project(vec3 p) {
  float d = 5.2 - p.z;
  return vec4(p.xy / uView, d * (d - 1.0) / FAR, d);
}
`;
export const THREADS_VS = COMMON + `
uniform float uSteps;
uniform float uThreads;
out float vLight;
out float vShine;
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
  float u = float(gl_VertexID) / (uSteps - 1.0);
  float id = float(gl_InstanceID);
  float v = (id + 0.7 * hash(id)) / uThreads;
  const float E = 0.004;
  vec3 p = pose(sheet(u, v));
  vec3 along = normalize(pose(sheet(u + E, v)) - p);
  vec3 side = normalize(pose(sheet(u, v + E * 3.0)) - p);
  vec3 n = normalize(cross(along, side));
  vec3 toEye = normalize(vec3(0.0, 0.0, 5.2) - p);
  if (dot(n, toEye) < 0.0) n = -n;

  // Two lamps, as a jeweller would set them: a soft key and a tight rim.
  vec3 h1 = normalize(toEye + normalize(vec3(-0.5, 0.9, 0.6)));
  vec3 h2 = normalize(toEye + normalize(vec3(0.9, -0.2, -0.35)));
  float thread = sqrt(max(0.0, 1.0 - pow(dot(along, h1), 2.0)));
  float key = pow(max(dot(n, h1), 0.0), 7.0) * pow(thread, 5.0);
  float rim = pow(max(dot(n, h2), 0.0), 18.0);
  float edge = pow(1.0 - max(dot(n, toEye), 0.0), 3.0);

  // Light that runs along single threads. More of them while Mihak works.
  float run = fract(u * 1.9 - uTime * (0.035 + 0.05 * hash(id + 3.0)) + hash(id + 9.0));
  float chosen = step(1.0 - mix(0.03, 0.35, uWork), hash(id + 21.0));
  float behind = (0.5 - run) * 16.0; // a spark with a tail
  float pulse = chosen * (behind > 0.0 ? exp(-behind * 1.6) : exp(behind * 26.0));

  float depth = smoothstep(7.4, 3.6, 5.2 - p.z);
  float ends = smoothstep(0.0, 0.1, u) * smoothstep(1.0, 0.9, u);
  float border = smoothstep(0.0, 0.05, v) * smoothstep(1.0, 0.95, v);
  vShine = clamp(key * 0.9 + rim * 0.9 + pulse, 0.0, 1.0);
  vLight = (0.13 + 1.5 * key + 1.5 * rim + 0.22 * edge + 1.3 * pulse) * mix(0.25, 1.0, depth) * ends * (0.45 + 0.55 * border) * (0.55 + 0.45 * hash(id + 5.0));
  gl_Position = project(p);
}`;
export const THREADS_FS = `#version 300 es
precision highp float;
in float vLight;
in float vShine;
uniform float uGain;
out vec4 color;
void main() {
  vec3 deep = vec3(0.42, 0.18, 0.025);
  vec3 gold = vec3(0.92, 0.50, 0.11);
  vec3 pale = vec3(1.0, 0.72, 0.34);
  vec3 c = mix(deep, gold, smoothstep(0.02, 0.4, vShine));
  c = mix(c, pale, smoothstep(0.45, 1.0, vShine));
  color = vec4(c * vLight * uGain, 0.0);
}`;
export const SCREEN_VS = `#version 300 es
out vec2 vAt;
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); vAt = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
export const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vAt; uniform sampler2D uImage; uniform vec2 uStep; out vec4 color;
void main() {
  vec3 c = texture(uImage, vAt).rgb * 0.227;
  c += (texture(uImage, vAt + uStep * 1.385).rgb + texture(uImage, vAt - uStep * 1.385).rgb) * 0.316;
  c += (texture(uImage, vAt + uStep * 3.231).rgb + texture(uImage, vAt - uStep * 3.231).rgb) * 0.0703;
  color = vec4(c, 1.0);
}`;
export const FINISH_FS = `#version 300 es
precision highp float;
in vec2 vAt; uniform sampler2D uImage; uniform sampler2D uGlow; uniform sampler2D uWide; uniform float uSeed; uniform float uCeiling; out vec4 color;
float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed) * 43758.5453); }
void main() {
  vec3 light = texture(uImage, vAt).rgb + 0.35 * texture(uGlow, vAt).rgb + 0.30 * texture(uWide, vAt).rgb;
  // Film curve: bright gold rolls off to pale instead of clipping to orange.
  vec3 c = (light * (2.51 * light + 0.03)) / (light * (2.43 * light + 0.59) + 0.14);
  c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  vec3 ground = vec3(0.043, 0.042, 0.043);
  c = ground + c * (1.0 - ground);
  // Above half the ceiling the light flattens out and never passes it.
  float shine = dot(pow(c, vec3(2.2)), vec3(0.2126, 0.7152, 0.0722));
  float knee = uCeiling * 0.5;
  if (shine > knee) c *= pow((knee + (uCeiling - knee) * (1.0 - exp((knee - shine) / (uCeiling - knee)))) / shine, 1.0 / 2.2);
  color = vec4(c + (grain(gl_FragCoord.xy) - 0.5) / 160.0, 1.0); // hides banding in the darks
}`;
