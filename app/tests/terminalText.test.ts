import { describe, expect, it } from "vitest";
import { cardLayout, newPart, QUOTE_CHARS, quotable, serverIn } from "~/lib/terminalText";

describe("newPart", () => {
  it("takes only what was not written yet, and says when some was missed", () => {
    expect(newPart(0, { text: "abc", end: 3 })).toBe("abc");
    expect(newPart(3, { text: "abc", end: 3 })).toBe("");
    expect(newPart(5, { text: "abc", end: 3 })).toBe("");
    expect(newPart(2, { text: "abcde", end: 5 })).toBe("cde");
    expect(newPart(2, { text: "de", end: 5 })).toBeNull();
  });
});

describe("serverIn", () => {
  it("finds a dev server's address through its colours", () => {
    expect(serverIn("  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\r\n")).toEqual({ port: 5173, path: "/" });
    expect(serverIn("on http://0.0.0.0:8000/docs (Press CTRL+C to quit)")).toEqual({ port: 8000, path: "/docs" });
    expect(serverIn("http://127.0.0.1:3000 then http://[::]:4000/")).toEqual({ port: 4000, path: "/" });
  });
  it("finds none in other addresses", () => {
    for (const text of ["https://example.com:8080/", "localhost:5173", "http://localhost/", "http://localhost:99999/", "http://localhost.evil.com:80/"]) expect(serverIn(text)).toBeNull();
  });
});

describe("quotable", () => {
  it("drops the empty ends of lines, and keeps the end of a long piece", () => {
    expect(quotable("\n  a   \nb\t\n\n")).toBe("  a\nb");
    const long = quotable("x".repeat(QUOTE_CHARS) + "error");
    expect(long).toHaveLength(QUOTE_CHARS + 1);
    expect(long.endsWith("error")).toBe(true);
  });
});

describe("cardLayout", () => {
  it("keeps the chat readable beside the card, and lies over it where both do not fit", () => {
    expect(cardLayout(1112, 600)).toEqual({ width: 600, beside: true });
    expect(cardLayout(900, 600)).toEqual({ width: 476, beside: true });
    expect(cardLayout(700, 600)).toEqual({ width: 600, beside: false });
    expect(cardLayout(400, 600)).toEqual({ width: 376, beside: false });
    expect(cardLayout(0, 600)).toEqual({ width: 0, beside: false });
  });
});
