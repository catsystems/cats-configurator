import path from "node:path";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";

import packageJson from "./package.json" with { type: "json" };

const projectRoot = import.meta.dirname;

// The same standalone module is loaded on demand and inlined in offline HTML.
const plots = {
  publicDir: false,
  build: {
    emptyOutDir: false,
    rolldownOptions: {
      output: {
        minify: true,
        comments: { legal: true },
        banner: `/*! ${readFileSync(path.resolve(projectRoot, "node_modules/plotly.js-basic-dist-min/LICENSE"), "utf8")} */`,
      },
    },
    lib: {
      entry: "src/modules/plots.js",
      formats: ["es"],
      fileName: () => "flight-plots.js",
    },
  },
};

const app = {
  base: "./",
  clearScreen: false,
  server: {
    strictPort: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(projectRoot, "src"),
    },
  },
  plugins: [vue(), vuetify({ autoImport: true })],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
};

export default defineConfig(({ mode }) => (mode === "plots" ? plots : app));
