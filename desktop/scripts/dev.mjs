// Runs the page from Vite with hot reload and opens the app on it.
import { spawn } from "node:child_process";
import { createServer } from "vite";

const server = await createServer({ configFile: "../app/vite.config.ts" });
await server.listen();
const url = server.resolvedUrls?.local[0] ?? "http://localhost:5733/";
await import("./build-electron.mjs");
const electron = (await import("electron")).default;
const child = spawn(electron, ["."], { stdio: "inherit", env: { ...process.env, PLURAL_GUI_DEV_URL: url } });
child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
