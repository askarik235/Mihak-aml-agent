import type { NextConfig } from "next";

// What a page may load and who may show it. Everything comes from our own site,
// so a script that got in could not send customer data anywhere else.
// Next.js puts small scripts and styles inside the page ('unsafe-inline');
// the passport reader needs WebAssembly and a background worker. While
// developing, Next.js also needs eval and its live-reload socket.
const dev = process.env.NODE_ENV === "development";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  `connect-src 'self' data: blob:${dev ? " ws:" : ""}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'", // nobody can show Mihak inside their page and steal a click
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" }, // the same, for old browsers
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" }, // case ids in our addresses stay with us
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" }, // a page that opens Mihak gets no hold on its window
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" }, // other sites can't load our files into theirs
  { key: "X-Robots-Tag", value: "noindex, nofollow" }, // a staff tool: keep it out of search engines
  { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  devIndicators: false, // the round button covered the menu on narrow screens; errors still show
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // The default is 1 MB; an ID photo can be larger (see lib/identity/photo.ts).
    serverActions: { bodySizeLimit: "4mb" },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Scanner models are big and never change under the same name.
      { source: "/ocr/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
  turbopack: {
    // CPU-only build of the scanner engine: half the size of the default one.
    resolveAlias: { "onnxruntime-web": "onnxruntime-web/wasm" },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
