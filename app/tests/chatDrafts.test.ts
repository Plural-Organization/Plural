// A channel's unsent text and files outlive its composer: leaving the chat while a picture goes up
// loses nothing, and a failed send keeps the picture to try again.
import { expect, test } from "vitest";
import type { Pending } from "../src/state/attachments.ts";
import { changeDraft, draftOf, forgetProblems, sendDraft } from "../src/state/chatDrafts.ts";

const picture = (key: string): Pending => ({ key, file: { name: `${key}.png`, mime: "image/png", data: "" } as unknown as Pending["file"], preview: null, size: 10 });
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

test("a draft is kept by its thread, and an empty one is forgotten", () => {
  changeDraft("c1", (draft) => ({ ...draft, text: "hi", pending: [picture("p1")] }));
  changeDraft("c2", (draft) => ({ ...draft, text: "other" }));
  expect(draftOf("c1").pending.map((item) => item.key)).toEqual(["p1"]);
  expect(draftOf("c2").text).toBe("other");
  changeDraft("c2", (draft) => ({ ...draft, text: "" }));
  expect(draftOf("c2")).toEqual({ text: "", pending: [], busy: false, problem: null });
  changeDraft("c1", () => ({ text: "", pending: [], busy: false, problem: null }));
});

test("a picture going up stays in the draft until it is sent", async () => {
  changeDraft("c3", (draft) => ({ ...draft, text: "look", pending: [picture("p1")] }));
  let finish!: () => void;
  const sending = sendDraft("c3", "look", draftOf("c3").pending, [], () => new Promise<void>((resolve) => (finish = resolve)), why);
  // The person has left the chat; the draft still holds the picture, marked as going up.
  expect(draftOf("c3")).toMatchObject({ busy: true, text: "look" });
  expect(draftOf("c3").pending).toHaveLength(1);
  finish();
  expect(await sending).toBe(true);
  expect(draftOf("c3")).toEqual({ text: "", pending: [], busy: false, problem: null });
});

test("a failed send keeps the picture and says why", async () => {
  changeDraft("c4", (draft) => ({ ...draft, pending: [picture("p1")] }));
  const voice = picture("v1");
  const ok = await sendDraft("c4", "", [...draftOf("c4").pending, voice], [voice], () => Promise.reject(new Error("upload failed")), why);
  expect(ok).toBe(false);
  expect(draftOf("c4")).toMatchObject({ busy: false, problem: "upload failed" });
  expect(draftOf("c4").pending.map((item) => item.key)).toEqual(["p1", "v1"]);
});

test("text typed while the send went up stays", async () => {
  changeDraft("c5", (draft) => ({ ...draft, text: "first", pending: [picture("p1")] }));
  await sendDraft("c5", "first", draftOf("c5").pending, [], async () => changeDraft("c5", (draft) => ({ ...draft, text: "second" })), why);
  expect(draftOf("c5")).toMatchObject({ text: "second", pending: [] });
});

test("once the hub is back no chat says that it did not answer, and what was typed stays", () => {
  changeDraft("c6", (draft) => ({ ...draft, text: "hello", problem: "the hub did not answer" }));
  changeDraft("c7", (draft) => ({ ...draft, problem: "the hub did not answer" }));
  forgetProblems();
  expect(draftOf("c6")).toMatchObject({ text: "hello", problem: null });
  expect(draftOf("c7").problem).toBeNull();
});
