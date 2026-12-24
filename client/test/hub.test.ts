import { describe, expect, it } from "vitest";
import {
  createHub,
  fetchHubTransport,
  HubError,
  taskStart,
  type TeamTask,
  type HubReply,
  type HubRequest,
  type HubTransport,
} from "../src/hub";

function recording(answer: (request: HubRequest) => HubReply = () => ({ status: 200, body: {} })) {
  const sent: HubRequest[] = [];
  const transport: HubTransport = {
    async send(request) {
      sent.push(request);
      return answer(request);
    },
  };
  return { sent, hub: createHub(transport) };
}

describe("Hub operations", () => {
  it("maps organizations, channels, invites and shared rooms to the v1 contract", async () => {
    const organization = { organization: { id: "org_1" }, me: { role: "owner" } };
    const channel = { id: "ch_1", name: "Backend" };
    const invite = { code: "secret", organization_id: "org_1" };
    const room = { id: "r_1", channel_id: "ch_1" };
    const { sent, hub } = recording((request) => {
      if (request.path === "/v1/orgs" && request.method === "GET") {
        return { status: 200, body: { items: [organization] } };
      }
      if (request.path.endsWith("/channels") && request.method === "GET") {
        return { status: 200, body: { items: [channel] } };
      }
      if (request.path.endsWith("/rooms") && request.method === "GET") {
        return { status: 200, body: { items: [room] } };
      }
      if (request.path.endsWith("/invites")) return { status: 201, body: invite };
      if (request.path.endsWith("/accept")) return { status: 200, body: organization };
      if (request.path.includes("/rooms/")) return { status: 201, body: room };
      if (request.path.endsWith("/channels")) return { status: 201, body: channel };
      return { status: 201, body: organization };
    });

    expect(await hub.organizations()).toEqual([organization]);
    await hub.createOrganization("Acme", "org-request");
    expect(await hub.channels("org/1")).toEqual([channel]);
    await hub.createChannel("org/1", { name: "Backend", description: null }, "channel-request");
    await hub.createInvite("org/1", { billingRole: "guest" }, "invite-request");
    await hub.acceptInvite("a/b", "Alia");
    expect(await hub.rooms("ch/1")).toEqual([room]);
    await hub.publishRoom("ch/1", "r/1", {
      hostMachine: "m_1",
      title: "Ship it",
      status: "running",
    });

    expect(sent).toEqual([
      { method: "GET", path: "/v1/orgs" },
      {
        method: "POST",
        path: "/v1/orgs",
        body: { name: "Acme" },
        idempotencyKey: "org-request",
      },
      { method: "GET", path: "/v1/orgs/org%2F1/channels" },
      {
        method: "POST",
        path: "/v1/orgs/org%2F1/channels",
        body: { name: "Backend", description: null },
        idempotencyKey: "channel-request",
      },
      {
        method: "POST",
        path: "/v1/orgs/org%2F1/invites",
        body: { billing_role: "guest" },
        idempotencyKey: "invite-request",
      },
      { method: "POST", path: "/v1/invites/a%2Fb/accept", body: { name: "Alia" } },
      { method: "GET", path: "/v1/channels/ch%2F1/rooms" },
      {
        method: "PUT",
        path: "/v1/channels/ch%2F1/rooms/r%2F1",
        body: { host_machine: "m_1", status: "running", title: "Ship it" },
      },
    ]);
  });

  it("maps managing an organization's people, channels and invites", async () => {
    const { sent, hub } = recording((request) =>
      request.method === "GET"
        ? { status: 200, body: { items: [] } }
        : { status: request.method === "DELETE" ? 204 : 200, body: undefined },
    );

    await hub.updateOrganization("org_1", { name: "Better", logo: null });
    await hub.members("org_1");
    await hub.updateMember("org_1", "a_1", { role: "admin", billingRole: "contributor" });
    expect(await hub.removeMember("org_1", "a_1")).toBeUndefined();
    await hub.archiveChannel("org_1", "ch_1");
    await hub.createInvite("org_1", { maxUses: 5, expiresInDays: 1 }, "invite-request");
    await hub.invites("org_1");
    await hub.revokeInvite("org_1", "inv_1");

    expect(sent).toEqual([
      { method: "PATCH", path: "/v1/orgs/org_1", body: { name: "Better", logo: null } },
      { method: "GET", path: "/v1/orgs/org_1/members" },
      {
        method: "PATCH",
        path: "/v1/orgs/org_1/members/a_1",
        body: { role: "admin", billing_role: "contributor" },
      },
      { method: "DELETE", path: "/v1/orgs/org_1/members/a_1" },
      { method: "DELETE", path: "/v1/orgs/org_1/channels/ch_1" },
      {
        method: "POST",
        path: "/v1/orgs/org_1/invites",
        body: { max_uses: 5, expires_in_days: 1 },
        idempotencyKey: "invite-request",
      },
      { method: "GET", path: "/v1/orgs/org_1/invites" },
      { method: "DELETE", path: "/v1/orgs/org_1/invites/inv_1" },
    ]);
  });

  it("changes channels and rooms with only the fields given", async () => {
    const { sent, hub } = recording(() => ({ status: 200, body: {} }));

    await hub.updateChannel("org_1", "ch_1", { description: null });
    await hub.updateRoom("ch_1", "r_1", { status: "waiting", title: null });
    await hub.updateRoom("ch_1", "r_1", { ownerAccountId: "a_2" });
    await hub.updateRoom("ch_1", "r_1", { hostMachine: "m_2", repo: "web" });
    await hub.removeRoom("ch_1", "r_1");

    const room = "/v1/channels/ch_1/rooms/r_1";
    expect(sent).toEqual([
      { method: "PATCH", path: "/v1/orgs/org_1/channels/ch_1", body: { description: null } },
      { method: "PATCH", path: room, body: { status: "waiting", title: null } },
      { method: "PATCH", path: room, body: { owner_account_id: "a_2" } },
      { method: "PATCH", path: room, body: { host_machine: "m_2", repo: "web" } },
      { method: "DELETE", path: room },
    ]);
  });

  it("asks for a room pass and says where a room is", async () => {
    const { sent, hub } = recording(() => ({ status: 200, body: {} }));
    const url = "wss://relay.test/r_1";

    await hub.roomPass("ch/1", "r/1", "device-key");
    await hub.publishRoom("ch_1", "r_1", { hostMachine: "m_1", status: "idle", url });
    await hub.updateRoom("ch_1", "r_1", { url: null });

    const room = "/v1/channels/ch_1/rooms/r_1";
    expect(sent).toEqual([
      { method: "POST", path: "/v1/channels/ch%2F1/rooms/r%2F1/pass", body: { key: "device-key" } },
      { method: "PUT", path: room, body: { host_machine: "m_1", status: "idle", url } },
      { method: "PATCH", path: room, body: { url: null } },
    ]);
  });

  it("reads every page of a collection", async () => {
    const { sent, hub } = recording((request) => ({
      status: 200,
      body: request.path.includes("cursor=")
        ? { items: [{ account_id: "a_2" }], next_cursor: null }
        : { items: [{ account_id: "a_1" }], next_cursor: "next page" },
    }));

    expect(await hub.members("org_1")).toEqual([{ account_id: "a_1" }, { account_id: "a_2" }]);
    expect(sent.map((request) => request.path)).toEqual([
      "/v1/orgs/org_1/members",
      "/v1/orgs/org_1/members?cursor=next%20page",
    ]);
    expect(await hub.profiles("org_1")).toHaveLength(2);
  });

  it("preserves structured refusals", async () => {
    const { hub } = recording(() => ({
      status: 403,
      body: { error: { code: "contributor_required", message: "A seat is required." } },
    }));
    const error = (await hub
      .publishRoom("ch_1", "r_1", { hostMachine: "m_1", status: "running" })
      .catch((caught: unknown) => caught)) as HubError;
    expect(error).toBeInstanceOf(HubError);
    expect([error.status, error.code, error.message]).toEqual([
      403,
      "contributor_required",
      "A seat is required.",
    ]);
  });
});

describe("Hub fetch transport", () => {
  it("sends cookies, fresh auth headers and idempotency keys", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const transport = fetchHubTransport({
      base: "https://accounts.example",
      headers: async () => ({ "x-machine-proof": "proof" }),
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    await transport.send({
      method: "POST",
      path: "/v1/orgs",
      body: { name: "Acme" },
      idempotencyKey: "request-1",
    });

    expect(seen[0]!.url).toBe("https://accounts.example/v1/orgs");
    expect(seen[0]!.init.credentials).toBe("include");
    expect(seen[0]!.init.body).toBe('{"name":"Acme"}');
    expect(seen[0]!.init.headers).toEqual({
      "content-type": "application/json",
      "idempotency-key": "request-1",
      "x-machine-proof": "proof",
    });
  });

  it("distinguishes an unreachable Hub from an HTTP refusal", async () => {
    const transport = fetchHubTransport({
      base: "https://accounts.example",
      fetch: (() => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch,
    });
    const error = (await transport
      .send({ method: "GET", path: "/v1/orgs" })
      .catch((caught: unknown) => caught)) as HubError;
    expect(error).toBeInstanceOf(HubError);
    expect([error.status, error.code]).toEqual([0, "unreachable"]);
  });

  it("lists what the caller's inbox shows of tasks, and nothing on a hub that cannot", async () => {
    const found = { offered: [{ id: "tsk_1" }], reviews: [], news: [] };
    const listing = recording(() => ({ status: 200, body: found }));
    expect(await listing.hub.taskInbox()).toEqual(found);
    expect(listing.sent).toEqual([{ method: "GET", path: "/v1/tasks/inbox" }]);
    expect(await recording(() => ({ status: 404, body: {} })).hub.taskInbox()).toBeNull();
    await expect(recording(() => ({ status: 502, body: {} })).hub.taskInbox()).rejects.toThrow();
  });

  it("maps a channel's tasks to the v1 contract", async () => {
    const { sent, hub } = recording();
    await hub.updateChannel("org_1", "ch_1", { goal: null, repos: [{ id: "github.com/acme/web", base: "main" }] });
    await hub.tasks("ch/1");
    await hub.tasks("ch_1", { list: "later", mine: true, repo: "github.com/acme/web", cursor: "41", limit: 20 });
    await hub.tasks("ch_1", { query: "refund & mail" });
    await hub.addTask("ch_1", { title: "Refunds" }, "task-request");
    await hub.addTask("ch_1", { title: "Mail", writtenBy: "agent", offerTo: "a_bob", after: ["tsk_1"] }, "mail-request");
    await hub.changeTask("tsk/1", { textVersion: 2, repo: null });
    await hub.linkTask("tsk_1", { branch: "plural/t1-refunds", roomId: null });
    await hub.actOnTask("tsk_1", { verb: "take", textVersion: 3 }, "take-request");
    await hub.actOnTask("tsk_1", { verb: "offer", toAccount: null }, "offer-request");
    await hub.actOnTask("tsk_1", { verb: "ask_review", toAccount: "a_bob" }, "ask-request");
    await hub.actOnTask("tsk_1", { verb: "move", shelf: "now" }, "move-request");
    await hub.actOnTask("tsk_1", { verb: "give_back" }, "back-request");

    const actions = { method: "POST", path: "/v1/tasks/tsk_1/actions" };
    expect(sent).toEqual([
      { method: "PATCH", path: "/v1/orgs/org_1/channels/ch_1", body: { goal: null, repos: [{ id: "github.com/acme/web", base: "main" }] } },
      { method: "GET", path: "/v1/channels/ch%2F1/tasks?list=now" },
      { method: "GET", path: "/v1/channels/ch_1/tasks?list=later&mine=1&repo=github.com%2Facme%2Fweb&cursor=41&limit=20" },
      { method: "GET", path: "/v1/channels/ch_1/tasks?q=refund+%26+mail" },
      { method: "POST", path: "/v1/channels/ch_1/tasks", body: { title: "Refunds", text: "" }, idempotencyKey: "task-request" },
      {
        method: "POST",
        path: "/v1/channels/ch_1/tasks",
        body: { title: "Mail", text: "", written_by: "agent", offer_to: "a_bob", after: ["tsk_1"] },
        idempotencyKey: "mail-request",
      },
      { method: "PATCH", path: "/v1/tasks/tsk%2F1", body: { text_version: 2, repo: null } },
      { method: "PATCH", path: "/v1/tasks/tsk_1/links", body: { branch: "plural/t1-refunds", room_id: null } },
      { ...actions, body: { verb: "take", text_version: 3 }, idempotencyKey: "take-request" },
      { ...actions, body: { verb: "offer", to_account: null }, idempotencyKey: "offer-request" },
      { ...actions, body: { verb: "ask_review", to_account: "a_bob" }, idempotencyKey: "ask-request" },
      { ...actions, body: { verb: "move", shelf: "now" }, idempotencyKey: "move-request" },
      { ...actions, body: { verb: "give_back" }, idempotencyKey: "back-request" },
    ]);
  });
});

it("starts a taken task as the person's own prompt, and says whose words it is", () => {
  const task = { id: "tsk_1", number: 12, title: "Refunds", text: "Add a button", text_version: 3, written_by: "agent" } as TeamTask;
  expect(taskStart(task, "Aigerim", "sandbox", "start-1")).toEqual({
    type: "task.start",
    task: { id: "tsk_1", number: 12, title: "Refunds", text_version: 3, author_name: "Aigerim", written_by: "agent" },
    text: "Add a button",
    mode: "sandbox",
    client_request_id: "start-1",
  });
});
