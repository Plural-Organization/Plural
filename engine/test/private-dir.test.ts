import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDir, ensurePrivateDir } from "../src/private-dir";

// These stand a Unix socket in for the daemon, or check file modes: Windows has a door file, with its own tests.
const ON_WINDOWS = process.platform === "win32";

let root = "";
const mode = (path: string) => statSync(path).mode & 0o777;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pl-private-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(ON_WINDOWS)("folders of a person's secrets", () => {
  test("a missing folder is made private, with the folders above it that were missing", () => {
    const target = join(root, ".plural", "state");
    ensurePrivateDir(target);
    expect(mode(target)).toBe(0o700);
    expect(mode(join(root, ".plural"))).toBe(0o700);
  });

  test("an open folder of the person's own is closed", () => {
    const folder = join(root, ".plural");
    mkdirSync(folder);
    chmodSync(folder, 0o755);
    ensurePrivateDir(folder);
    expect(mode(folder)).toBe(0o700);
  });

  test("a folder above the one asked for is never narrowed", () => {
    const home = join(root, "home");
    mkdirSync(home);
    chmodSync(home, 0o755);
    ensurePrivateDir(join(home, ".plural"));
    expect(mode(home)).toBe(0o755);
    expect(mode(join(home, ".plural"))).toBe(0o700);
  });

  test("a closed folder is left as it is", () => {
    const folder = join(root, "keys");
    mkdirSync(folder, { mode: 0o700 });
    expect(closeDir(folder)).toBe(false);
  });
});
