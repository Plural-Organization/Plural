import { describe, expect, it } from "vitest";
import { ATTACH_LIMITS, attachCommands, attachKind, attachProblem, fileSize, isSecretName, PART_BYTES } from "../src/attach";

const bytes = (text: string) => new TextEncoder().encode(text);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

describe("attachKind", () => {
  it.each([
    ["a small text file", bytes("hello\n"), "text"],
    ["an empty file", new Uint8Array(), "text"],
    ["JSON", bytes('{"a": 1}'), "text"],
    ["UTF-8 beyond ASCII", bytes("привет, 你好"), "text"],
    ["UTF-16 with its BOM", new Uint8Array([0xff, 0xfe, 0x68, 0x00]), "text"],
    ["a PNG", png, "image"],
    ["a WebP", new Uint8Array([...bytes("RIFF"), 0, 0, 0, 0, ...bytes("WEBPVP8L")]), "image"],
    ["a PDF", bytes("%PDF-1.4\n%âã"), "document"],
    ["a zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), null],
  ])("tells %s by its bytes", (_, data, kind) => {
    expect(attachKind(data)).toBe(kind);
  });
});

describe("isSecretName", () => {
  it.each([".env", ".env.local", ".env.production", "server.key", "cert.pem", "id_rsa", ".npmrc"])("refuses %s", (name) => {
    expect(isSecretName(name)).toBe(true);
  });
  it.each([".env.example", ".env.sample", ".env.local.template", "config.json", "keys.ts", "Makefile"])("takes %s", (name) => {
    expect(isSecretName(name)).toBe(false);
  });
});

describe("attachProblem", () => {
  it("says why a file is refused", () => {
    expect(attachProblem("notes.txt", bytes("hi"))).toBeNull();
    expect(attachProblem(".env", bytes("A=1"))).toEqual({ reason: "secret" });
    expect(attachProblem("a.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toEqual({ reason: "unsupported" });
    const big = new Uint8Array(ATTACH_LIMITS.text + 1).fill(0x61);
    expect(attachProblem("big.log", big)).toEqual({ reason: "too_big", kind: "text", limit: ATTACH_LIMITS.text });
  });
});

describe("attachCommands", () => {
  it("sends a small file in one command, as before", () => {
    expect(attachCommands("a.txt", bytes("hi"), "f".repeat(64))).toEqual([{ type: "file.attach", name: "a.txt", content_b64: "aGk=", sha256: "f".repeat(64) }]);
  });

  it("splits a big one into ordered parts that each fit a frame", () => {
    const data = new Uint8Array(PART_BYTES * 2 + 5).fill(7);
    const commands = attachCommands("big.pdf", data, "a".repeat(64));
    expect(commands.map((command) => [command.part, command.parts])).toEqual([[0, 3], [1, 3], [2, 3]]);
    expect(commands.every((command) => command.content_b64.length < 4 * 1024 * 1024 - 1024)).toBe(true);
    const joined = commands.map((command) => atob(command.content_b64)).join("");
    expect(joined.length).toBe(data.byteLength);
  });
});

it("shows sizes the way people read them", () => {
  expect(fileSize(200)).toBe("200 B");
  expect(fileSize(0)).toBe("0 B");
  expect(fileSize(3_300_000)).toBe("3.3 MB");
});
