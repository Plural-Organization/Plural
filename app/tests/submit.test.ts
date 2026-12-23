// What the box does with what is typed: send it, keep it for the person to fix, or take the files along.
import { emptyFeed, Projection, type Command, type SessionState } from "@plural/client";
import { expect, test, vi } from "vitest";
import type { Session } from "../src/session/useSession.ts";
import { useSubmit } from "../src/session/useSubmit.ts";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));

function room(role: "host" | "viewer", mcp: object[] = []) {
  const projection = new Projection();
  projection.meId = "p_me";
  projection.state = {
    ...projection.state,
    mcp,
    participants: {
      p_me: { id: "p_me", name: "Me", role, connected: true },
      p_bob: { id: "p_bob", name: "Bob", role: "participant", connected: true, sealed: false },
    },
  } as SessionState;
  const sent: Command[] = [];
  const notes: string[] = [];
  const session = { projection, feed: emptyFeed(), send: (command: Command) => sent.push(command), notify: (_tone: string, text: string) => notes.push(text) } as unknown as Session;
  const submit = useSubmit({ session, editing: null, onEdited: () => undefined, onLeave: () => undefined, flash: () => undefined, onDraw: () => undefined });
  return { submit, sent, notes };
}

test("a plain message goes to the agent and the box is emptied", () => {
  const { submit, sent } = room("host");
  expect(submit("fix the build")).toEqual({ clear: true, withFiles: false });
  expect(sent).toEqual([{ type: "prompt.submit", text: "fix the build", delivery: "steer" }]);
});

test("a person who only watches keeps what they typed", () => {
  const { submit, sent, notes } = room("viewer");
  expect(submit("hello")).toEqual({ clear: false, withFiles: false });
  expect(sent).toEqual([]);
  expect(notes[0]).toContain("only watching");
});

test("a private message with nothing after the name is refused and stays in the box", () => {
  const { submit, sent, notes } = room("host");
  expect(submit("@Bob")).toEqual({ clear: false, withFiles: false });
  expect(sent).toEqual([]);
  expect(notes).toEqual(["write something after @Bob"]);
  expect(submit("@Bob see this").clear).toBe(true);
  expect(sent[0]).toMatchObject({ type: "chat.send", to: "p_bob", text: "see this" });
});

test("/mcp on turns on the server as it was shown", () => {
  const { submit, sent } = room("host", [{ name: "docs", digest: "d1" }]);
  submit("/mcp on docs");
  expect(sent).toEqual([{ type: "mcp.toggle", name: "docs", enabled: true, digest: "d1" }]);
});

test("files go with a prompt, and only with a prompt", () => {
  const { submit, sent, notes } = room("host");
  expect(submit("look at this", ["a1"])).toEqual({ clear: true, withFiles: true });
  expect(sent.at(-1)).toEqual({ type: "prompt.submit", text: "look at this", delivery: "steer", attachments: ["a1"] });
  expect(submit("", ["a2"]).withFiles).toBe(true);
  expect(sent.at(-1)).toMatchObject({ text: "See the attached files.", attachments: ["a2"] });
  // A command cannot carry them: the command runs, the files stay in the tray.
  expect(submit("/who", ["a3"])).toEqual({ clear: true, withFiles: false });
  expect(notes.at(-2)).toBe("Files go with a prompt to the agent. Send them with a plain message.");
});
