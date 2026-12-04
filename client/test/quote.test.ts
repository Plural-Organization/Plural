import { describe, expect, it } from "vitest";
import { asQuote, segments, withQuote } from "../src/quote";
import { trimChar, trimEndChar } from "../src/trim";

// A quadratic pass over 100k characters takes many seconds, so this bound still catches
// it. The best of several runs ignores the machine pausing the process mid-measurement.
const FAST_MS = 1000;

function time(run: () => void): number {
  let best = Infinity;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe("withQuote", () => {
  it("returns just the quote for an empty or blank draft", () => {
    expect(withQuote("", "hi")).toBe("> hi\n\n");
    expect(withQuote("  \n ", "hi")).toBe("> hi\n\n");
  });

  it("drops trailing whitespace of the draft and leaves one blank line", () => {
    expect(withQuote("hello \t\n\n", "hi")).toBe("hello\n\n> hi\n\n");
    expect(withQuote("  keep lead", "a\nb")).toBe("  keep lead\n\n> a\n> b\n\n");
  });

  it("is linear on a draft with 100k spaces that does not end in whitespace", () => {
    const draft = `a${" ".repeat(100_000)}b`;
    let out = "";
    expect(time(() => (out = withQuote(draft, "q")))).toBeLessThan(FAST_MS);
    expect(out).toBe(`${draft}\n\n> q\n\n`);
  });

  it("is linear on a draft ending in 100k spaces", () => {
    const draft = `a${" ".repeat(100_000)}`;
    expect(time(() => withQuote(draft, "q"))).toBeLessThan(FAST_MS);
    expect(withQuote(draft, "q")).toBe("a\n\n> q\n\n");
  });
});

describe("segments", () => {
  it("splits quoted and own text and trims blank edges", () => {
    expect(segments("> one\n> two\n\nmine\n\n> three")).toEqual([
      { quote: true, text: "one\ntwo" },
      { quote: false, text: "mine" },
      { quote: true, text: "three" },
    ]);
  });

  it("drops segments that are only blank", () => {
    expect(segments("\n\n")).toEqual([]);
    expect(segments(">")).toEqual([]);
  });

  it("is linear on 100k newlines inside and around text", () => {
    const text = `${"\n".repeat(100_000)}x${"\n".repeat(100_000)}y${"\n".repeat(100_000)}`;
    let out: ReturnType<typeof segments> = [];
    expect(time(() => (out = segments(text)))).toBeLessThan(FAST_MS);
    expect(out).toEqual([{ quote: false, text: `x${"\n".repeat(100_000)}y` }]);
  });

  it("is linear on a quote whose body has 100k blank lines between text", () => {
    const text = `> a${"\n>".repeat(100_000)}\n> b`;
    expect(time(() => segments(text))).toBeLessThan(FAST_MS);
  });
});

describe("asQuote", () => {
  it("quotes lines and keeps blank ones as a bare marker", () => {
    expect(asQuote("a\r\n\r\nb\n")).toBe("> a\n>\n> b");
  });
});

describe("trimming", () => {
  it("trims one character from the end or both ends", () => {
    expect(trimEndChar("a//", "/")).toBe("a");
    expect(trimEndChar("//a", "/")).toBe("//a");
    expect(trimEndChar("///", "/")).toBe("");
    expect(trimChar("--a-b--", "-")).toBe("a-b");
    expect(trimChar("---", "-")).toBe("");
    expect(trimChar("", "-")).toBe("");
  });

  it("is linear on 100k repeats", () => {
    const text = `${"/".repeat(100_000)}a${"/".repeat(100_000)}b`;
    expect(time(() => trimEndChar(text, "/"))).toBeLessThan(FAST_MS);
    expect(time(() => trimChar(text, "/"))).toBeLessThan(FAST_MS);
  });
});
