/// <reference types="vitest/config" />
import { createReadStream, readdirSync, readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const version = (name: string): string => JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
const PYODIDE = version("pyodide"), PDFJS = version("pdfjs-dist");

/**
 * Files two libraries fetch by address while they run, served from our own
 * origin. The version is in the path: a cached file never mixes with another
 * version's.
 */
function runtimeFiles(): Plugin {
  const all = (dir: string, only = /./) => readdirSync(dir).filter((f) => only.test(f)).map((f): [string, string] => [f, `${dir}/${f}`]);
  const files = new Map<string, string>([
    ...["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]
      .map((f): [string, string] => [`pyodide/${PYODIDE}/${f}`, `node_modules/pyodide/${f}`]),
    ...all("node_modules/pdfjs-dist/wasm").map(([f, path]): [string, string] => [`pdfjs/${PDFJS}/wasm/${f}`, path]),
    ...all("node_modules/pdfjs-dist/standard_fonts").map(([f, path]): [string, string] => [`pdfjs/${PDFJS}/fonts/${f}`, path]),
  ]);
  const TYPES: Record<string, string> = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", json: "application/json" };
  return {
    name: "runtime-files",
    generateBundle() {
      for (const [fileName, path] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = files.get((request.url ?? "").split("?")[0].slice(1));
        if (!path) return next();
        response.setHeader("Content-Type", TYPES[path.split(".").at(-1)!] ?? "application/octet-stream");
        createReadStream(path).pipe(response);
      });
    },
  };
}

/** The app is not published for other people with texts that nobody has finished. */
function finishedTexts(): Plugin {
  return {
    name: "finished-texts",
    apply: "build",
    buildStart() {
      if (!/PUBLISHED = "https?:/.test(readFileSync("src/account/server.ts", "utf8"))) return;
      for (const name of ["privacidad", "terminos"]) {
        const missing = /\[[^\]a-z]+\]|Borrador pendiente[^*\n]*/.exec(readFileSync(`src/account/legal/${name}.md`, "utf8"));
        if (missing) this.error(`Falta terminar src/account/legal/${name}.md antes de publicar para otras personas: ${missing[0]}`);
      }
    },
  };
}

export default defineConfig({
  define: { __BUILT__: JSON.stringify(new Date().toISOString()), __PYODIDE_VERSION__: JSON.stringify(PYODIDE), __PDFJS_VERSION__: JSON.stringify(PDFJS) },
  plugins: [
    react(),
    runtimeFiles(),
    finishedTexts(),
    // Precaches the whole app shell so the installed PWA opens in airplane mode.
    VitePWA({
      // "prompt" and we never prompt: a new version waits until the app is closed and
      // takes over on the next launch. "autoUpdate" reloads the page mid-use, which
      // would interrupt writing or wipe a half-typed name.
      registerType: "prompt",
      includeAssets: ["apple-touch-icon.png"],
      workbox: {
        // woff2 too: the maths fonts must be on the iPad to read a saved review offline.
        globPatterns: ["**/*.{js,css,html,woff2}"],
        // Python and the rarer parts of PDF reading are heavy: kept from their first use on, not before.
        globIgnores: ["pyodide/**", "pdfjs/**"],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              (sameOrigin && /^\/(pyodide|pdfjs)\//.test(url.pathname)) || url.href.startsWith("https://cdn.jsdelivr.net/pyodide/"),
            handler: "CacheFirst",
            options: { cacheName: "runtime-files", cacheableResponse: { statuses: [200] } },
          },
        ],
      },
      manifest: {
        name: "Write",
        short_name: "Write",
        description: "Libreta para iPad que revisa desarrollos de ingeniería",
        lang: "es",
        display: "standalone",
        background_color: "#e9e6df",
        theme_color: "#e9e6df",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  worker: { format: "es" },
  test: { environment: "node" },
});
