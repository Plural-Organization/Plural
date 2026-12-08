import { describe, expect, test } from "bun:test";
import { parseAsk } from "../src/lib/ask";

const words = (text: string): string[] => text.split(" ").filter((word) => word !== "");

describe("what follows /ask", () => {
  test("a question to the session this view belongs to, as /brief always was", () => {
    expect(parseAsk(words("how was the login fixed?"))).toEqual({ kind: "ask", focus: "how was the login fixed?", update: false });
    expect(parseAsk([])).toEqual({ kind: "ask", focus: null, update: false });
  });

  test("an update is asked with the flag anywhere, or with the word first", () => {
    expect(parseAsk(words("--update"))).toEqual({ kind: "ask", focus: null, update: true });
    expect(parseAsk(words("what is left? --update"))).toEqual({ kind: "ask", focus: "what is left?", update: true });
    expect(parseAsk(words("update what is left?"))).toEqual({ kind: "ask", focus: "what is left?", update: true });
  });

  test("give and share are words of their own", () => {
    expect(parseAsk(words("give"))).toEqual({ kind: "give" });
    expect(parseAsk(words("share team"))).toEqual({ kind: "share", mode: "team" });
    expect(parseAsk(words("share"))).toEqual({ kind: "share", mode: null });
    expect(parseAsk(words("share everyone"))).toEqual({ kind: "share", mode: null });
  });
});
