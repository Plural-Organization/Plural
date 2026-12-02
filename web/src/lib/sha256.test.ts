import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { sha256Fallback } from "./sha256";

test("the fallback hash matches the real one", () => {
  for (const size of [0, 3, 55, 56, 64, 1000, 70_000]) {
    const data = new Uint8Array(size).map((_, index) => (index * 31 + 7) % 256);
    expect(sha256Fallback(data)).toBe(createHash("sha256").update(data).digest("hex"));
  }
});

test("a file the agent cannot read is refused with what it can", async () => {
  const { refusalOf } = await import("../hooks/useAttachments");
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(refusalOf("main.py", bytes("def main():\n    print('hi')\n"))).toBeNull();
  expect(refusalOf("Makefile", bytes("all:\n\techo hi\n"))).toBeNull();
  expect(refusalOf("empty.txt", new Uint8Array())).toBeNull();
  expect(refusalOf(".env.example", bytes("KEY=changeme"))).toBeNull();
  expect(refusalOf("small.pdf", bytes("%PDF-1.7\n%âãÏÓ\n1 0 obj"))).toBeNull();
  expect(refusalOf(".env", bytes("KEY=real"))).toContain("looks like a secret file");
  expect(refusalOf("site.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toContain("PDFs or text files");
  expect(refusalOf("big.pdf", new Uint8Array(20_000_001).fill(0x25).map((byte, index) => (index < 5 ? [0x25, 0x50, 0x44, 0x46, 0x2d][index]! : byte)))).toBe("big.pdf is 20.0 MB; a PDF can be up to 20.0 MB");
});
