// What the composer's tray refuses, and what it calls a pasted screenshot.
import { expect, test, vi } from "vitest";
import { megabytes, nameOf, refusal } from "../src/session/useAttachments.ts";

// The strings are English keys; the translations need a browser.
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "") }));

const bytes = (text: string) => new TextEncoder().encode(text);

test("a file the agent can read is not refused", () => {
  expect(refusal("main.py", bytes("def main():\n    print('hi')\n"))).toBeNull();
  expect(refusal("Makefile", bytes("all:\n\techo hi\n"))).toBeNull();
  expect(refusal("empty.txt", new Uint8Array())).toBeNull();
  expect(refusal(".env.example", bytes("KEY=changeme"))).toBeNull();
  expect(refusal("small.pdf", bytes("%PDF-1.7\n%âãÏÓ\n1 0 obj"))).toBeNull();
});

test("a secret, a kind the agent cannot read and a file over the limit are refused with a reason", () => {
  expect(refusal(".env", bytes("KEY=real"))).toContain("secret file");
  expect(refusal("site.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toContain("PDFs or text files");
  const pdf = new Uint8Array(20_000_001).fill(0x25).map((byte, index) => (index < 5 ? [0x25, 0x50, 0x44, 0x46, 0x2d][index]! : byte));
  expect(refusal("big.pdf", pdf)).toBe("Too big: PDFs can be up to 20.0 MB");
});

test("sizes read as the tray shows them", () => {
  expect([megabytes(12), megabytes(1500), megabytes(2_500_000)]).toEqual(["12 B", "2 KB", "2.5 MB"]);
});

test("a pasted screenshot is named for when it was taken, any other file keeps its name", () => {
  expect(nameOf(new File([], "report.pdf", { type: "application/pdf" }))).toBe("report.pdf");
  expect(nameOf(new File([], "image.png", { type: "image/png" }))).toMatch(/^screenshot-\d{6}\.png$/);
  expect(nameOf(new File([], "blob", { type: "image/jpeg" }))).toMatch(/^screenshot-\d{6}\.jpg$/);
});
