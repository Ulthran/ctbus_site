import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const { emit } = createRequire(import.meta.url)("./scripts/agent-files.js");

// The assets site (images, PDFs) is a separate stack with a fixed domain; Terraform asserts that this
// value still matches its output, so a mismatch fails the plan instead of shipping dead image links.
export const ASSETS_BASE_URL = "https://assets.charliebushman.com";

// Source files write asset URLs as ASSETS_BASE_URL/...; swap the token for the real origin at build time
// (inside templates and index.html too, which `define` cannot reach).
function assetsBase() {
  const swap = (code) => code.replaceAll("ASSETS_BASE_URL", ASSETS_BASE_URL);
  return {
    name: "assets-base-url",
    enforce: "pre",
    transform(code, id) {
      return /\.(?:vue|js)(?:\?|$)/.test(id) && !id.includes("node_modules")
        ? { code: swap(code), map: null }
        : null;
    },
    transformIndexHtml: { order: "pre", handler: swap },
  };
}

// Local default for /config.js (Terraform writes the deployed one, which also carries the environment name
// and the playlists URL). Set SPOTIFY_PLAYLISTS_URL to try the Music page locally.
function devConfig() {
  const body = `window.__SITE__ = { env: "dev", playlistsUrl: ${JSON.stringify(process.env.SPOTIFY_PLAYLISTS_URL ?? "")} };\n`;
  const serve = (req, res, next) => {
    if (req.url?.split("?")[0] !== "/config.js") return next();
    res.setHeader("Content-Type", "application/javascript");
    res.end(body);
  };
  return {
    name: "dev-config",
    configureServer: (s) => s.middlewares.use(serve),
    configurePreviewServer: (s) => s.middlewares.use(serve),
  };
}

// After the build: per-page HTML, Markdown copies and llms.txt for crawlers and agents (#318).
function agentFiles() {
  let outDir;
  return {
    name: "agent-files",
    apply: "build",
    configResolved: (config) => {
      outDir = config.build.outDir;
    },
    closeBundle: () => {
      emit(outDir, ASSETS_BASE_URL);
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL("./src", import.meta.url)),
  publicDir: fileURLToPath(new URL("./src/public", import.meta.url)),
  plugins: [
    assetsBase(),
    vue(),
    vuetify({ autoImport: true }),
    devConfig(),
    agentFiles(),
  ],
  build: {
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: true,
  },
});
