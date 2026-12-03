import { describe, expect, it } from "vitest";
import {
  createHub,
  fetchHubTransport,
  HubError,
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
});
