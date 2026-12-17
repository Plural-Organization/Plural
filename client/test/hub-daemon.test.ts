import { expect, test } from "vitest";
import { createHub, daemonHubTransport, forwardTransport, HubError, type DaemonRequest } from "../src";

test("the hub's calls go through the daemon, and a refusal keeps its code", async () => {
  const sent: DaemonRequest[] = [];
  const hub = createHub(
    daemonHubTransport(
      forwardTransport(async (request) => {
        sent.push(request);
        if (request.method === "DELETE") return { status: 204, body: undefined };
        if (request.method === "POST") return { status: 502, body: { error: { code: "hub_unreachable", message: "the hub did not answer" } } };
        return { status: 200, body: { items: [], next_cursor: sent.length === 1 ? "a=b" : null } };
      }),
    ),
  );

  expect(await hub.channels("org_1")).toEqual([]);
  await hub.removeRoom("ch_1", "r_1");
  const refused = (await hub.createOrganization("Acme", "create-once").catch((error: unknown) => error)) as HubError;
  expect([refused.status, refused.code]).toEqual([502, "hub_unreachable"]);
  expect(sent).toEqual([
    { method: "GET", path: "/v1/hub/orgs/org_1/channels" },
    { method: "GET", path: "/v1/hub/orgs/org_1/channels?cursor=a%3Db" },
    { method: "DELETE", path: "/v1/hub/channels/ch_1/rooms/r_1" },
    { method: "POST", path: "/v1/hub/orgs", body: { name: "Acme" }, idempotencyKey: "create-once" },
  ]);
});

test("paying is asked of the organization's own pages", async () => {
  const sent: DaemonRequest[] = [];
  const url = "https://polar.test/page";
  const hub = createHub(daemonHubTransport(forwardTransport(async (request) => (sent.push(request), { status: 200, body: { url } }))));
  expect(await hub.startCheckout("org_1", "year")).toEqual({ url });
  expect(await hub.billingPortal("org_1")).toEqual({ url });
  await hub.billing("org_1");
  expect(sent.map((request) => [request.method, request.path, request.body])).toEqual([
    ["POST", "/v1/hub/orgs/org_1/billing/checkout", { interval: "year" }],
    ["POST", "/v1/hub/orgs/org_1/billing/portal", undefined],
    ["GET", "/v1/hub/orgs/org_1/billing", undefined],
  ]);
});
