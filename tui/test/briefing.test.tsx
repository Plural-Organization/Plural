import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/App";
import { DEFAULT_SETTINGS } from "@plural/engine/settings";
import { ALIA, FakeSession, HOST } from "./support/fake-session";

type Setup = Awaited<ReturnType<typeof testRender>>;
const CLEO = { id: "p_cleo", name: "Cleo", role: "viewer", connected: true, sealed: false } as const;
const NOW = "2026-10-29T12:00:00Z";
const BRIEFING = "Briefing from alia's session, as of event 42.\n\nGoal: fix login. Done: added a retry in login.py.";

const open: Setup[] = [];
afterEach(() => {
  while (open.length > 0) {
    open.pop()?.renderer.destroy();
  }
});

async function frame(setup: Setup, includes: string, timeout = 3000): Promise<string> {
  const deadline = Date.now() + timeout;
  for (;;) {
    await setup.renderOnce();
    const text = setup.captureCharFrame();
    if (text.includes(includes)) {
      return text;
    }
    if (Date.now() > deadline) {
      throw new Error(`"${includes}" never appeared in:\n${text}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function say(setup: Setup, text: string): Promise<void> {
  await setup.mockInput.typeText(text);
  await setup.mockInput.pressEnter();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

function room(me: typeof HOST | typeof CLEO | typeof ALIA, peers: Record<string, unknown> = {}): FakeSession {
  const fake = new FakeSession();
  fake.emit({ type: "session.welcome", room: "r_1", token: "t", participant: me, base_policy: [], agent: "x" });
  fake.emit({ type: "session.snapshot", state: { ...fake.projection.state, participants: { [HOST.id]: HOST, [ALIA.id]: ALIA, [CLEO.id]: CLEO, ...peers } }, streaming: {}, typing: [] } as never);
  return fake;
}

async function mount(fake: FakeSession): Promise<Setup> {
  const setup = await testRender(
    <App client={fake} room="r_1" version="0.2.5" guestLink={null} settings={{ ...DEFAULT_SETTINGS, setupSeen: true }} onQuit={() => undefined} />,
    { width: 120, height: 40 },
  );
  open.push(setup);
  await setup.renderOnce();
  return setup;
}

test("a viewer asks for a briefing, optionally about something, and for an update", async () => {
  const fake = room(CLEO);
  const setup = await mount(fake);
  await say(setup, "/brief how was the login fixed?");
  await say(setup, "/brief update");
  await say(setup, "/brief update what is left?");
  expect(fake.commands).toEqual([
    { type: "briefing.request", focus: "how was the login fixed?", update: false },
    { type: "briefing.request", focus: null, update: true },
    { type: "briefing.request", focus: "what is left?", update: true },
  ]);
});

test("the briefing arrives as a card with where it is from and how fresh, and says how to use it", async () => {
  const fake = room(CLEO);
  const setup = await mount(fake);
  fake.emit({ type: "briefing.requested", request: { id: "b_1", participant_id: CLEO.id, name: "Cleo", focus: null, update: false, requested_at: NOW } });
  await frame(setup, "waiting for the host");
  fake.emit({ type: "briefing.resolved", request_id: "b_1", participant_id: CLEO.id, decision: "granted", decided_by: "p_host" });
  await frame(setup, "being written");
  fake.emit({ type: "briefing.delivered", request_id: "b_1", to: CLEO.id, text: BRIEFING, as_of_seq: 42, update: false, error: null });
  const card = await frame(setup, "answer from vlad");
  expect(card).toContain("as of event 42");
  expect(card).toContain("Goal: fix login. Done: added a retry in login.py.");
  expect(card).toContain("give to my agent");
});

test("a refusal and a failure are told plainly", async () => {
  const fake = room(CLEO);
  const setup = await mount(fake);
  fake.emit({ type: "briefing.resolved", request_id: "b_1", participant_id: CLEO.id, decision: "denied", decided_by: "p_host" });
  await frame(setup, "the host said no to the briefing");
  fake.emit({ type: "briefing.delivered", request_id: "b_2", to: CLEO.id, text: "", as_of_seq: 5, update: false, error: "the model could not write it" });
  await frame(setup, "the briefing could not be written: the model could not write it");
});

test("the host gets a card for the request and answers with y", async () => {
  const fake = room(HOST);
  const setup = await mount(fake);
  fake.emit({ type: "briefing.requested", request: { id: "b_1", participant_id: CLEO.id, name: "Cleo", focus: "what is left?", update: true, requested_at: NOW } });
  const card = await frame(setup, "wants a briefing");
  expect(card).toContain("Cleo");
  expect(card).toContain("what is left?");
  expect(card).toContain("an update");
  await setup.mockInput.pressTab();
  await frame(setup, "write it");
  await new Promise((resolve) => setTimeout(resolve, 450));
  await setup.mockInput.pressKey("y");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(fake.commands).toEqual([{ type: "briefing.decide", request_id: "b_1", decision: "allow" }]);
});

test("the host sets who may ask and sees the setting", async () => {
  const fake = room(HOST);
  const setup = await mount(fake);
  await say(setup, "/brief share team");
  expect(fake.commands).toEqual([{ type: "session.set_briefing_sharing", mode: "team" }]);
  await say(setup, "/brief");
  await frame(setup, "this session shares briefings: ask");
  fake.emit({ type: "briefing.sharing_changed", mode: "off" });
  await frame(setup, "this session shares no briefings");
});

test("giving a briefing outside a visit explains where it goes", async () => {
  const fake = room(CLEO);
  const setup = await mount(fake);
  fake.emit({ type: "briefing.delivered", request_id: "b_1", to: CLEO.id, text: BRIEFING, as_of_seq: 42, update: false, error: null });
  await frame(setup, "answer from vlad");
  await say(setup, "/brief give");
  await frame(setup, "goes to your own agent");
  await say(setup, "/brief give");
});
