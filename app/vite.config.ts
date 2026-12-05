import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// One version for what the page tells a host: the desktop app's, which is the one that ships it.
const version = (JSON.parse(readFileSync(new URL("../desktop/package.json", import.meta.url), "utf8")) as { version: string }).version;

export default defineConfig({
  define: { __PLURAL_APP_VERSION__: JSON.stringify(version) },
  // The app's folder, wherever it is built from: the desktop build runs this from its own folder.
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [
    // The built app runs no inline script, so its page refuses them: a javascript: address (in a
    // frame or a link) cannot run with the app's bridge to this computer. Development keeps Vite's
    // inline preamble working.
    {
      name: "plural-csp",
      apply: "build",
      transformIndexHtml: (html: string) =>
        html.replace("frame-src 'self' http: https:; object-src 'none'", "script-src 'self'; frame-src 'self' http: https:; object-src 'none'; base-uri 'none'"),
    },react(), tailwindcss()],
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: { port: 5733, strictPort: true },
});
