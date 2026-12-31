// Runs the free text scanner (PaddleOCR) in the browser, in a background
// thread so the page stays responsive. The photo is read on the shop's own
// computer: no outside service ever sees it.
import * as ort from "onnxruntime-web";
import { PaddleOcrService } from "ppu-paddle-ocr/web";
import { MAX_PHOTO_BYTES } from "@/lib/identity/photo";
import { readPassport } from "@/lib/identity/read-passport";

// The engine and the models come from our own site. Without this line the
// library would download the engine from a public CDN.
ort.env.wasm.wasmPaths = {
  wasm: new URL("onnxruntime-web/ort-wasm-simd-threaded.wasm", import.meta.url).href,
};

export type ScanMessage =
  | { type: "progress"; attempt: number; of: number }
  | { type: "done"; scans: string[]; photo: Blob | null } // photo: only when readable
  | { type: "error" };

const send = (m: ScanMessage) => self.postMessage(m);

type Size = "tiny" | "small";
const MODELS = "/ocr/models/";
const services = new Map<Size, Promise<PaddleOcrService>>();

function service(size: Size) {
  let s = services.get(size);
  if (!s) {
    s = (async () => {
      const svc = new PaddleOcrService({
        model: {
          detection: `${MODELS}PP-OCRv6_${size}_det.ort`,
          recognition: `${MODELS}PP-OCRv6_${size}_rec.ort`,
          charactersDictionary: `${MODELS}${size === "tiny" ? "ppocrv6_tiny_dict.txt" : "ppocrv6_dict.txt"}`,
        },
        // Same path on every computer, so what we tested is what runs.
        session: { executionProviders: ["wasm"], graphOptimizationLevel: "all" },
      });
      await svc.initialize();
      return svc;
    })();
    services.set(size, s);
  }
  return s;
}

// Each attempt looks at the photo differently. Most photos need one or two.
const ATTEMPTS: { size: Size; darker: boolean }[] = [
  { size: "tiny", darker: false },
  { size: "small", darker: true },
  { size: "tiny", darker: true },
  { size: "small", darker: false },
];

// Load the small model as soon as the page opens; the bigger one only if a
// photo needs it. A failure here is retried when a photo arrives.
service("tiny").catch(() => services.delete("tiny"));

self.onmessage = async (e: MessageEvent<Blob>) => {
  try {
    const bitmap = await createImageBitmap(e.data, { imageOrientation: "from-image" });
    const angle = findAngle(bitmap);
    const scans: string[] = [];
    let read = false;
    for (const { size, darker } of ATTEMPTS) {
      send({ type: "progress", attempt: scans.length + 1, of: ATTEMPTS.length });
      const svc = await service(size);
      const result = await svc.recognize(prepare(bitmap, angle, darker), { noCache: true });
      scans.push(result.text);
      read = readPassport(scans).status === "READ";
      if (read) break;
    }
    send({ type: "done", scans, photo: read ? await photoToKeep(bitmap) : null });
  } catch (err) {
    console.error("ID scanner failed:", err);
    services.clear(); // e.g. a model download that failed: try it afresh next time
    send({ type: "error" });
  }
};

// The copy we store: redrawn, so hidden photo data (GPS position, phone
// model) is gone, and small enough for one request to our server.
async function photoToKeep(img: ImageBitmap): Promise<Blob> {
  const k = Math.min(1, 2400 / Math.max(img.width, img.height));
  const { c, g } = canvas(img.width * k, img.height * k);
  g.drawImage(img, 0, 0, c.width, c.height);
  const photo = await c.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  return photo.size <= MAX_PHOTO_BYTES ? photo : c.convertToBlob({ type: "image/jpeg", quality: 0.5 });
}

function canvas(w: number, h: number) {
  const c = new OffscreenCanvas(Math.round(w), Math.round(h));
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#777";
  g.fillRect(0, 0, c.width, c.height);
  return { c, g };
}

// The scanner misses the long coded lines on tilted photos. At the right
// angle, rows of text give the sharpest light/dark stripes.
function findAngle(img: ImageBitmap): number {
  const w = 500;
  const h = Math.round((img.height * w) / img.width);
  let best = 0;
  let bestScore = -1;
  for (let a = -14; a <= 14; a += 0.5) {
    const { g } = canvas(w, h);
    g.translate(w / 2, h / 2);
    g.rotate((a * Math.PI) / 180);
    g.drawImage(img, -w / 2, -h / 2, w, h);
    const { data } = g.getImageData(0, 0, w, h);
    let score = 0;
    let previous = 0;
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 50; x < w - 50; x++) row += data[(y * w + x) * 4];
      row /= w;
      if (y > 0) score += (row - previous) ** 2;
      previous = row;
    }
    if (score > bestScore) [best, bestScore] = [a, score];
  }
  return best;
}

function prepare(img: ImageBitmap, angle: number, darker: boolean): OffscreenCanvas {
  const k = Math.max(1, 1500 / img.width);
  const { c, g } = canvas(img.width * k, img.height * k);
  g.translate(c.width / 2, c.height / 2);
  g.rotate((angle * Math.PI) / 180);
  g.scale(k, k);
  g.drawImage(img, -img.width / 2, -img.height / 2);
  if (darker) {
    g.resetTransform();
    g.fillStyle = "rgba(0,0,0,0.55)";
    g.fillRect(0, 0, c.width, c.height);
  }
  return c;
}
