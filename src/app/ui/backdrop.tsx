"use client";

import { useEffect, useRef } from "react";
import { BLUR_FS, FINISH_FS, SCREEN_VS, THREADS_FS, THREADS_VS } from "@/app/ui/backdrop-shaders";

// The moving background: a sheet of fine gold threads that folds in space, drawn
// by the graphics card. It moves faster, with sparks running along the threads,
// while Mihak works. It never looks different for a result: a customer can see
// this screen.
const THREADS = 300;
const STEPS = 560; // points along each thread
const MAX_SCALE = 1.5; // sharper than this costs a lot and shows little
const SLOW_MS = 24; // slower than this per frame: draw with fewer pixels

// Where the sheet lies: right, up, tilt, size, how bright it is, and the brightest
// it may ever get. On work pages text lies on it: grey text keeps a contrast of 4.5
// only while the light behind it stays under 0.057.
const OPEN = [1.5, -0.5, 0.52, 0.95, 0.12, 1.2]; // the start page: large, beside the text
const BEHIND = [0.3, -0.3, 0.45, 1.1, 0.04, 0.054]; // work pages: dim, behind the panels
const WORKING = [0.9, -0.25, 0.45, 0.9, 0.06, 0.054]; // closer, behind the panel where Mihak speaks

export function Backdrop() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let stop = start(el);
    // The computer can take the graphics card away, for example after sleep.
    const lost = (e: Event) => {
      e.preventDefault();
      stop();
    };
    const back = () => {
      stop = start(el);
    };
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", back);
    return () => {
      stop();
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", back);
    };
  }, []);

  return <canvas ref={canvas} aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 h-full w-full print:hidden" />;
}

/** While this is on the page, the background shows that Mihak is working. */
export function Working() {
  useMark("working");
  return null;
}

/** The start page: nothing is in front of the sheet, so it may shine. */
export function OpenView() {
  useMark("open");
  return null;
}

function useMark(name: string) {
  useEffect(() => {
    document.documentElement.dataset[name] = "1";
    return () => {
      delete document.documentElement.dataset[name];
    };
  }, [name]);
}

/** Starts drawing; returns how to stop. Without WebGL the page simply stays dark. */
function start(el: HTMLCanvasElement): () => void {
  const context = el.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!context || !context.getExtension("EXT_color_buffer_float")) return () => {};
  const gl = context;
  gl.getExtension("OES_texture_float_linear");

  const threads = program(gl, THREADS_VS, THREADS_FS);
  const blur = program(gl, SCREEN_VS, BLUR_FS);
  const finish = program(gl, SCREEN_VS, FINISH_FS);
  gl.bindVertexArray(gl.createVertexArray()); // the points are computed, not stored

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const marks = document.documentElement.dataset;
  let targets: Targets | null = null;
  let quality = 1;
  let slow = 0;
  let clock = 47; // a moment with good folds
  let last = 0;
  let frame = 0;
  let work = marks.working ? 1 : 0;
  // On phones and tablets the start page's text lies on the sheet too.
  const open = () => (innerWidth < 1024 || innerHeight < 480 ? [...OPEN.slice(0, 5), BEHIND[5]] : OPEN);
  const place = [...(marks.open ? open() : BEHIND)];
  const look = { x: 0, y: 0, toX: 0, toY: 0 };

  function resize() {
    const scale = Math.min(devicePixelRatio, MAX_SCALE) * quality;
    el.width = Math.max(16, Math.round(innerWidth * scale));
    el.height = Math.max(16, Math.round(innerHeight * scale));
    free(gl, targets);
    targets = makeTargets(gl, el.width, el.height);
    draw();
  }

  function draw() {
    if (!targets || gl.isContextLost()) return;
    const { drawing, full, small, small2, tiny, tiny2 } = targets;
    const { width, height } = el;

    gl.bindFramebuffer(gl.FRAMEBUFFER, drawing);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // light adds up where threads cross
    gl.useProgram(threads.id);
    gl.uniform1f(threads.at("uTime"), clock);
    gl.uniform1f(threads.at("uWork"), work);
    gl.uniform2f(threads.at("uView"), (0.46 * width) / height, 0.46);
    gl.uniform2f(threads.at("uLook"), look.x, look.y);
    gl.uniform4f(threads.at("uPlace"), place[0], place[1], place[2], place[3]);
    gl.uniform1f(threads.at("uSteps"), STEPS);
    gl.uniform1f(threads.at("uThreads"), THREADS);
    gl.uniform1f(threads.at("uGain"), place[4]);
    gl.drawArraysInstanced(gl.LINE_STRIP, 0, STEPS, THREADS);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawing);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, full.buffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);

    // The glow: the same picture, small and blurred, twice.
    gl.useProgram(blur.id);
    soften(full, small, 1, 0);
    soften(small, small2, 0, 1);
    soften(small2, small, 1.5, 0);
    soften(small, small2, 0, 1.5);
    soften(small2, tiny, 1, 0);
    soften(tiny, tiny2, 0, 1);
    soften(tiny2, tiny, 2, 0);
    soften(tiny, tiny2, 0, 2);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(finish.id);
    [full, small2, tiny2].forEach((image, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, image.texture);
    });
    gl.uniform1i(finish.at("uImage"), 0);
    gl.uniform1i(finish.at("uGlow"), 1);
    gl.uniform1i(finish.at("uWide"), 2);
    gl.uniform1f(finish.at("uSeed"), clock % 10);
    gl.uniform1f(finish.at("uCeiling"), place[5]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  function soften(from: Image, to: Image, dx: number, dy: number) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.buffer);
    gl.viewport(0, 0, to.width, to.height);
    gl.bindTexture(gl.TEXTURE_2D, from.texture);
    gl.uniform2f(blur.at("uStep"), dx / to.width, dy / to.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const passed = last ? now - last : 16;
    last = now;
    const s = Math.min(passed, 60) / 1000; // a hidden tab doesn't jump ahead
    const ease = 1 - Math.exp(-s * 1.8);
    work += ((marks.working ? 1 : 0) - work) * ease;
    clock += s * (1 + 2.2 * work);
    const goal = marks.open ? open() : marks.working ? WORKING : BEHIND;
    for (let i = 0; i < place.length; i++) place[i] += (goal[i] - place[i]) * ease;
    look.x += (look.toX - look.x) * ease;
    look.y += (look.toY - look.y) * ease;
    // A slower computer gets a softer picture instead of a jerky one.
    slow = passed < 200 ? slow * 0.97 + (passed > SLOW_MS ? 0.03 : 0) : slow;
    if (slow > 0.6 && quality > 0.5) {
      quality -= 0.25;
      slow = 0;
      resize();
      return;
    }
    draw();
  }

  function run() {
    cancelAnimationFrame(frame);
    last = 0;
    if (still.matches) {
      place.splice(0, place.length, ...(marks.open ? open() : BEHIND));
      draw();
    } else frame = requestAnimationFrame(tick);
  }
  function follow(e: PointerEvent) {
    look.toX = (e.clientX / innerWidth) * 2 - 1;
    look.toY = (e.clientY / innerHeight) * 2 - 1;
  }
  // With reduced motion nothing ticks, so a new page has to ask for a new picture.
  const pages = new MutationObserver(() => {
    if (still.matches) run();
  });

  resize();
  run();
  pages.observe(document.documentElement, { attributeFilter: ["data-open"] });
  addEventListener("resize", resize);
  addEventListener("pointermove", follow);
  still.addEventListener("change", run);
  return () => {
    cancelAnimationFrame(frame);
    pages.disconnect();
    removeEventListener("resize", resize);
    removeEventListener("pointermove", follow);
    still.removeEventListener("change", run);
    free(gl, targets);
    targets = null;
    for (const p of [threads, blur, finish]) gl.deleteProgram(p.id);
  };
}

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const id = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) continue; // only when the graphics card was just lost
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(id, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(id);
  const places = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(id, name));
    return places.get(name) ?? null;
  };
  return { id, at };
}

type Image = { texture: WebGLTexture; buffer: WebGLFramebuffer; width: number; height: number };
type Targets = ReturnType<typeof makeTargets>;

/** The pictures drawn on the way to the screen. They can hold light brighter than white. */
function makeTargets(gl: WebGL2RenderingContext, width: number, height: number) {
  const image = (part: number): Image => {
    const w = Math.max(1, Math.round(width / part));
    const h = Math.max(1, Math.round(height / part));
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, buffer, width: w, height: h };
  };
  const smooth = gl.createRenderbuffer(); // four samples per pixel: smooth threads
  gl.bindRenderbuffer(gl.RENDERBUFFER, smooth);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA16F, width, height);
  const drawing = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, drawing);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, smooth);
  return { smooth, drawing, full: image(1), small: image(4), small2: image(4), tiny: image(16), tiny2: image(16) };
}

function free(gl: WebGL2RenderingContext, targets: Targets | null) {
  if (!targets) return;
  const { smooth, drawing, ...images } = targets;
  gl.deleteRenderbuffer(smooth);
  gl.deleteFramebuffer(drawing);
  for (const image of Object.values(images)) {
    gl.deleteTexture(image.texture);
    gl.deleteFramebuffer(image.buffer);
  }
}
