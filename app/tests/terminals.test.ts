import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalEvent, TerminalOpened } from "~/platform";

let say: (event: TerminalEvent) => void = () => undefined;
const closed: string[] = [];
let answer: () => Promise<TerminalOpened>;
vi.mock("~/platform", () => ({
  reason: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  shell: () => ({
    onTerminal: (listener: typeof say) => ((say = listener), () => undefined),
    terminalOpen: () => answer(),
    terminalClose: (id: string) => closed.push(id),
  }),
}));

const { closeTerminal, onTerminalEvent, openTerminal, pickTerminal, showTerminals, stateOf } = await import("~/session/terminals");

const SIZE = { cols: 80, rows: 24 };
let next = 0;
const opens = () => (answer = async () => ({ ok: true, terminal: { id: `t${++next}`, title: "zsh", busy: false, exit: null } }));
const add = async (room: string, instead?: string) => {
  let id = "";
  await openTerminal(room, SIZE, (made) => (id = made), instead);
  return id;
};

describe("the terminals of a session", () => {
  beforeEach(() => {
    closed.length = 0;
    opens();
    onTerminalEvent(() => undefined);
  });

  it("names a new one before the state does, so two are never drawn for it", async () => {
    const seen: (string | null)[] = [];
    await openTerminal("a", SIZE, () => seen.push(stateOf("a").active));
    expect(seen).toEqual([null]);
    expect(stateOf("a").active).toBe(`t${next}`);
  });

  it("opens one at a time, whatever is pressed", async () => {
    const both = await Promise.all([openTerminal("b", SIZE, () => undefined), openTerminal("b", SIZE, () => undefined)]);
    expect(both).toEqual([true, false]);
    expect(stateOf("b").list).toHaveLength(1);
  });

  it("keeps the others and says why, when one does not open", async () => {
    const id = await add("c");
    answer = async () => ({ ok: false, problem: "folder", detail: "/gone" });
    await openTerminal("c", SIZE, () => undefined);
    expect(stateOf("c")).toMatchObject({ active: id, opening: false, problem: { problem: "folder", detail: "/gone" } });
    answer = async () => Promise.reject(new Error("no bridge"));
    await openTerminal("c", SIZE, () => undefined);
    expect(stateOf("c").problem).toMatchObject({ problem: "failed", detail: "no bridge" });
    pickTerminal("c", id);
    expect(stateOf("c").problem).toBeNull();
  });

  it("starts again in the same tab", async () => {
    const [one, two] = [await add("d"), await add("d")];
    const again = await add("d", one);
    expect(stateOf("d").list.map((item) => item.id)).toEqual([again, two]);
    expect(closed).toEqual([one]);
  });

  it("goes to the neighbour when a tab closes, and closes the card with the last one", async () => {
    const [one, two, three] = [await add("e"), await add("e"), await add("e")];
    showTerminals("e", true);
    pickTerminal("e", two);
    closeTerminal("e", two);
    expect(stateOf("e").active).toBe(three);
    closeTerminal("e", three);
    expect(stateOf("e")).toMatchObject({ active: one, shown: true });
    // The session ended: the app closes it, not the person.
    say({ type: "closed", id: one });
    expect(stateOf("e")).toMatchObject({ active: null, shown: false, list: [] });
  });

  it("follows what runs in each, and only there", async () => {
    const [one, two] = [await add("f"), await add("g")];
    say({ type: "title", id: one, title: "node", busy: true });
    say({ type: "exit", id: two, code: 2 });
    expect(stateOf("f").list[0]).toMatchObject({ title: "node", busy: true, exit: null });
    expect(stateOf("g").list[0]).toMatchObject({ busy: false, exit: 2 });
  });
});
