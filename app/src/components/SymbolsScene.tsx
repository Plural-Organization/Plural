// The Symbols wallpaper: a slow field of light cut into a grid of cells, each cell's brightness
// bucketed into four bands and every band stamped with its own small mark in a tint of the accent.
// After design.how's Symbols effect (https://design.how/vault/sandbox): the cell snap, the four
// bands and the mark per band are its method. The source here is drawn in the shader, not a video,
// and the page colour is the paper, so it works in light and dark without three.js or media files.
import { useEffect, useRef } from "react";

const VERT = `attribute vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 res;
uniform float cell;
uniform float time;
uniform vec3 paper;
uniform vec3 band[3];
uniform sampler2D atlas;

float blob(vec2 p, vec2 c, float tight) {
  vec2 d = p - c;
  return exp(-dot(d, d) * tight);
}

// The picture the marks rebuild: three soft lights wandering over a slow swell.
float field(vec2 p, float wide) {
  float t = time;
  float v = 0.0;
  v += 0.95 * blob(p, vec2(wide * (0.30 + 0.22 * sin(t * 0.11)), 0.36 + 0.22 * cos(t * 0.13)), 4.0);
  v += 0.85 * blob(p, vec2(wide * (0.72 + 0.20 * cos(t * 0.09)), 0.62 + 0.24 * sin(t * 0.12 + 1.7)), 3.2);
  v += 0.70 * blob(p, vec2(wide * (0.52 + 0.30 * sin(t * 0.07 + 3.1)), 0.20 + 0.18 * sin(t * 0.10 + 0.6)), 5.0);
  v += 0.14 * sin(p.x * 3.1 + t * 0.21 + sin(p.y * 4.3 - t * 0.16) * 1.4);
  return clamp(v, 0.0, 1.0);
}

void main() {
  vec2 grid = gl_FragCoord.xy / cell;
  vec2 centre = (floor(grid) + 0.5) * cell;
  float l = field(centre / res.y, res.x / res.y);
  float pick = floor(l * 4.0);
  if (pick < 1.0) {
    gl_FragColor = vec4(paper, 1.0);
    return;
  }
  vec2 inside = fract(grid);
  float mark = texture2D(atlas, vec2((pick - 1.0 + inside.x) / 3.0, inside.y)).a;
  vec3 tint = pick < 2.0 ? band[0] : pick < 3.0 ? band[1] : band[2];
  gl_FragColor = vec4(mix(paper, tint, mark), 1.0);
}
`;

const TILE = 32;

/** The three marks side by side, dim to bright: a dot, a ring, a plus. */
function atlas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = TILE * 3;
  canvas.height = TILE;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(16, 16, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(TILE + 16, 16, 8.5, 0, Math.PI * 2);
  ctx.arc(TILE + 16, 16, 5.5, 0, Math.PI * 2, true);
  ctx.fill("evenodd");
  ctx.fillRect(TILE * 2 + 13.5, 6, 5, 20);
  ctx.fillRect(TILE * 2 + 6, 13.5, 20, 5);
  return canvas;
}

/** A CSS colour as 0..1 red, green, blue, whatever notation the theme wrote it in. */
function rgb(probe: CanvasRenderingContext2D, colour: string): [number, number, number] {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = colour;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [(r ?? 0) / 255, (g ?? 0) / 255, (b ?? 0) / 255];
}

const mix = (a: [number, number, number], b: [number, number, number], k: number) => a.map((value, index) => value + ((b[index] ?? 0) - value) * k);

export function SymbolsScene({ still = false }: { still?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!canvas || !gl) return;
    const shader = (type: number, source: string) => {
      const made = gl.createShader(type)!;
      gl.shaderSource(made, source);
      gl.compileShader(made);
      return made;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "at");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const at_ = { res: uniform("res"), cell: uniform("cell"), time: uniform("time"), paper: uniform("paper"), band: uniform("band") };

    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const colours = () => {
      const style = getComputedStyle(canvas);
      const paper = rgb(probe, style.getPropertyValue("--background").trim() || "#111");
      const ink = rgb(probe, style.getPropertyValue("--primary").trim() || "#6d3bf5");
      gl.uniform3fv(at_.paper, paper);
      gl.uniform3fv(at_.band, [...mix(paper, ink, 0.22), ...mix(paper, ink, 0.42), ...mix(paper, ink, 0.7)]);
    };
    const size = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(at_.res, canvas.width, canvas.height);
      gl.uniform1f(at_.cell, Math.round(13 * ratio));
    };
    const draw = (seconds: number) => {
      gl.uniform1f(at_.time, seconds);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const began = performance.now();
    let frame = 0;
    let last = 0;
    let lost = false;
    const now = () => (motion.matches || still ? 8 : (performance.now() - began) / 1000 + 8);
    const loop = (stamp: number) => {
      frame = requestAnimationFrame(loop);
      // The picture moves slowly and in cells: twenty frames a second is all it shows.
      if (stamp - last < 50) return;
      last = stamp;
      draw(now());
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (lost) return;
      colours();
      draw(now());
      // Nothing moves behind a chat, or while the window is not in front.
      if (!motion.matches && !still && !document.hidden && !document.documentElement.hasAttribute("data-unfocused")) frame = requestAnimationFrame(loop);
    };
    const resize = new ResizeObserver(() => {
      size();
      if (!lost) draw(now());
    });
    resize.observe(canvas);
    // The theme writes its colours on the root element, and the window marks it when it is not in
    // front: repaint, and start or stop, when either changes.
    const theme = new MutationObserver(sync);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-unfocused"] });
    const onLost = (event: Event) => {
      event.preventDefault();
      lost = true;
      cancelAnimationFrame(frame);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    size();
    sync();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      gl.deleteTexture(texture);
      gl.deleteBuffer(quad);
      gl.deleteProgram(program);
    };
  }, [still]);
  return <canvas ref={ref} className="absolute inset-0 size-full" />;
}
