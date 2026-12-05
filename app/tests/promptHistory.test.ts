import { NOT_BROWSING } from "@plural/client";
import { describe, expect, it } from "vitest";
import { recall } from "../src/lib/promptHistory";

const entries = ["newest", "two\nlines"];

describe("recall", () => {
  it("walks back, forward and out again, keeping the draft", () => {
    const first = recall(entries, NOT_BROWSING, "ArrowUp", "draft", 5, 5)!;
    expect(first.value).toBe("newest");
    const second = recall(entries, first.browsing, "ArrowUp", "newest", 6, 6)!;
    expect(second.value).toBe("two\nlines");
    expect(recall(entries, second.browsing, "ArrowDown", "two\nlines", 9, 9)!.value).toBe("newest");
    expect(recall(entries, second.browsing, "Escape", "two\nlines", 9, 9)!.value).toBe("draft");
  });

  it("leaves the arrows to the cursor inside a message or over a selection", () => {
    expect(recall(entries, NOT_BROWSING, "ArrowUp", "a\nb", 3, 3)).toBeNull();
    expect(recall(entries, { position: 1, draft: "" }, "ArrowDown", "two\nlines", 0, 0)).toBeNull();
    expect(recall(entries, NOT_BROWSING, "ArrowUp", "draft", 0, 5)).toBeNull();
    expect(recall(entries, NOT_BROWSING, "ArrowDown", "draft", 5, 5)).toBeNull();
  });

  it("ends the walk once the picked message is edited", () => {
    const edited = { position: 0, draft: "old draft" };
    expect(recall(entries, edited, "Escape", "newest, changed", 0, 0)).toBeNull();
    expect(recall(entries, edited, "ArrowUp", "newest, changed", 0, 0)!.browsing).toEqual({ position: 0, draft: "newest, changed" });
  });
});
