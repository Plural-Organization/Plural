import { expect, test } from "vitest";
import { absorb, ATTACHED_NOTICE, emptyFeed, Projection, withNotice, type Event } from "../src";

test("the same notice again in a row is one line with a count", () => {
  let feed = emptyFeed();
  for (let n = 0; n < 3; n += 1) feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", text: "request timed out ×3" });
  feed = withNotice(feed, "danger", "something else");
  feed = withNotice(feed, "danger", "request timed out");
  expect(feed.items).toHaveLength(3);
});

test("people coming and going leave no line in the chat", () => {
  const person = { id: "p_bek", name: "bek", role: "viewer", connected: true, sealed: false } as never;
  const joined = absorb(emptyFeed(), { type: "participant.joined", participant: person } as unknown as Event, new Projection());
  const left = absorb(joined, { type: "participant.left", participant_id: "p_bek" } as unknown as Event, new Projection());
  expect(left.items).toEqual([]);
});

test("someone put out is named, not shown by their id", () => {
  const projection = new Projection();
  const person = { id: "p_hub_a_mem", name: "Member B", role: "viewer", connected: true, sealed: false } as never;
  const at = (seq: number, event: unknown) => ({ seq, id: `e${seq}`, ts: "2026-12-09T12:00:00Z", actor_id: null, event }) as never;
  projection.apply(at(1, { type: "participant.joined", participant: person }));
  const revoked = { type: "participant.revoked", participant_id: "p_hub_a_mem" } as unknown as Event;
  projection.apply(at(2, revoked));
  const feed = absorb(emptyFeed(), revoked, projection);
  expect(feed.items[0]).toMatchObject({ kind: "notice", text: "access revoked for Member B" });
});

test("a file attached is a line the screen can tell from the conversation", () => {
  const attached = { type: "attachment.added", attachment: { id: "a_1", name: "plan.pdf", owner_id: "p_alia" } } as unknown as Event;
  const feed = absorb(emptyFeed(), attached, new Projection());
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", tone: "dim", code: ATTACHED_NOTICE });
});

test("a welcome again, when the host renews the token, does not repeat the demo note", () => {
  const welcome = { type: "session.welcome", room: "r_1", token: "t", participant: { id: "p_host" }, base_policy: [], agent: "demo" } as unknown as Event;
  let feed = absorb(emptyFeed(), welcome, new Projection());
  feed = absorb(feed, { type: "chat.posted" } as unknown as Event, new Projection());
  const before = feed.items.length;
  feed = absorb(feed, welcome, new Projection());
  expect(feed.items).toHaveLength(before);
  expect(feed.items.filter((item) => item.kind === "notice" && item.text.startsWith("demo agent"))).toHaveLength(1);
});

test("a prompt sent while the agent works waits out of the conversation and joins it where the agent took it", () => {
  const projection = new Projection();
  let feed = emptyFeed();
  let seq = 0;
  const play = (event: unknown) => {
    seq += 1;
    projection.apply({ seq, id: `e${seq}`, ts: "2026-12-14T12:00:00Z", actor_id: null, event } as never);
    feed = absorb(feed, event as Event, projection);
  };
  const prompt = (id: string, text: string) => ({ type: "prompt.accepted", prompt_id: id, author_id: "p_host", text, delivery: "follow_up", provenance: { origin: "human", initiator_id: "p_host", initiator_role: "host" }, attachments: [] });
  play(prompt("pm_1", "start"));
  play({ type: "run.started", run_id: "run_1", prompt_id: "pm_1", provenance: { origin: "human", initiator_id: "p_host", initiator_role: "host" } });
  play(prompt("pm_2", "then this"));
  play(prompt("pm_3", "never mind"));
  expect(projection.state.queue.map((entry) => entry.prompt_id)).toEqual(["pm_2", "pm_3"]);
  expect(feed.items.map((item) => item.id)).toEqual(["pm_1"]);
  expect(Object.keys(feed.held)).toEqual(["pm_2", "pm_3"]);

  play({ type: "message.started", run_id: "run_1", message_id: "m_1" });
  play({ type: "message.ended", run_id: "run_1", message_id: "m_1", text: "done", thinking: false });
  play({ type: "prompt.dequeued", prompt_id: "pm_3", reason: "cancelled" });
  play({ type: "prompt.dequeued", prompt_id: "pm_2", reason: "delivered" });

  expect(feed.items.filter((item) => item.kind !== "notice").map((item) => item.id)).toEqual(["pm_1", "m_1", "pm_2"]);
  expect(feed.held).toEqual({});
  expect(projection.state.transcript.map((entry) => entry.id)).toEqual(["pm_1", "m_1", "pm_2"]);
});

test("a stop that throws a queued prompt away says so and leaves no message behind", () => {
  const projection = new Projection();
  let feed = emptyFeed();
  let seq = 0;
  const play = (event: unknown) => {
    seq += 1;
    projection.apply({ seq, id: `e${seq}`, ts: "2026-12-14T12:00:00Z", actor_id: null, event } as never);
    feed = absorb(feed, event as Event, projection);
  };
  const provenance = { origin: "human", initiator_id: "p_host", initiator_role: "host" };
  play({ type: "prompt.accepted", prompt_id: "pm_1", author_id: "p_host", text: "start", delivery: "follow_up", provenance, attachments: [] });
  play({ type: "run.started", run_id: "run_1", prompt_id: "pm_1", provenance });
  play({ type: "prompt.accepted", prompt_id: "pm_2", author_id: "p_host", text: "later", delivery: "follow_up", provenance, attachments: [] });
  play({ type: "run.ended", run_id: "run_1", reason: "aborted", usage: { prompt_tokens: 0, output_tokens: 0 }, error: null });
  play({ type: "prompt.dequeued", prompt_id: "pm_2", reason: "dropped" });
  expect(feed.items.some((item) => item.id === "pm_2")).toBe(false);
  expect(feed.items.at(-1)).toMatchObject({ kind: "notice", text: "a queued prompt was not sent: the run was stopped" });
  expect(projection.state.transcript.map((entry) => entry.id)).toEqual(["pm_1"]);
});

test("a card put aside for a message leaves no failed call behind", () => {
  const projection = new Projection();
  const at = (seq: number, event: unknown) => ({ seq, id: `e${seq}`, ts: "2026-12-09T12:00:00Z", actor_id: null, event }) as never;
  const call = { id: "c1", name: "bash", risk: "exec", subject: "echo hello", args: { command: "echo hello" } };
  let feed = emptyFeed();
  const events = [
    { type: "participant.joined", participant: { id: "p_host", name: "Dana", role: "host", connected: true, sealed: false } },
    { type: "tool.started", run_id: "r", call },
    { type: "approval.requested", approval: { id: "ap_1", call, provenance: {}, timeout_at: "2026-12-09T12:02:00Z" } },
    { type: "approval.resolved", approval_id: "ap_1", decision: "reject", resolved_by: "p_host", put_off: true },
    { type: "tool.ended", run_id: "r", call_id: "c1", ok: false, output: "Not executed", diff: null },
  ];
  events.forEach((event, index) => {
    projection.apply(at(index + 1, event));
    feed = absorb(feed, event as unknown as Event, projection);
  });
  expect(feed.items).toHaveLength(1);
  expect(feed.items[0]).toMatchObject({ kind: "notice", tone: "dim", text: "bash echo hello: put aside, Dana wrote to the agent" });
});
