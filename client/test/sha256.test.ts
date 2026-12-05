import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { sha256, sha256Fallback } from "../src/sha256";

const sample = (size: number) => new Uint8Array(size).map((_, index) => (index * 31 + 7) % 256);

afterEach(() => vi.unstubAllGlobals());

test("the fallback hash matches the real one", () => {
  for (const size of [0, 3, 55, 56, 64, 1000, 70_000]) {
    const data = sample(size);
    expect(sha256Fallback(data)).toBe(createHash("sha256").update(data).digest("hex"));
  }
});

test("a page without crypto.subtle (plain http) still hashes", async () => {
  vi.stubGlobal("crypto", {});
  const data = sample(300);
  expect(await sha256(data)).toBe(createHash("sha256").update(data).digest("hex"));
});
