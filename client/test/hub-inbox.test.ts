import { describe, expect, it } from "vitest";
import { createHub, type HubReply, type HubRequest, type HubTransport } from "../src/hub";

function recording(answer: (request: HubRequest) => HubReply) {
  const sent: HubRequest[] = [];
  const transport: HubTransport = {
    async send(request) {
      sent.push(request);
      return answer(request);
    },
  };
  return { sent, hub: createHub(transport) };
}

describe("Hub inbox operations", () => {
  it("sends to a colleague without naming the sender", async () => {
    const item = { id: "itm_1", state: "new" };
    const { sent, hub } = recording(() => ({ status: 201, body: item }));

    expect(
      await hub.sendToInbox(
        {
          organization: "org_1",
          toAccount: "acc_2",
          kind: "ask",
          text: "how does the account handler work?",
          fromRoom: "r_9",
          attachments: [{ type: "quote", text: "def handler(): ...", source: null }],
        },
        "send-request",
      ),
    ).toEqual(item);

    expect(sent).toEqual([
      {
        method: "POST",
        path: "/v1/inbox/items",
        body: {
          organization_id: "org_1",
          to_account: "acc_2",
          kind: "ask",
          text: "how does the account handler work?",
          from_room: "r_9",
          attachments: [{ type: "quote", text: "def handler(): ...", source: null }],
        },
        idempotencyKey: "send-request",
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain("from_account");
  });

  it("reads every page of the inbox, narrowed by state", async () => {
    const { sent, hub } = recording((request) =>
      request.path.includes("cursor=")
        ? { status: 200, body: { items: [{ id: "itm_2" }] } }
        : { status: 200, body: { items: [{ id: "itm_1" }], next_cursor: "c/1" } },
    );

    expect(await hub.inbox("snoozed")).toEqual([{ id: "itm_1" }, { id: "itm_2" }]);
    expect(sent.map((request) => request.path)).toEqual([
      "/v1/inbox?state=snoozed",
      "/v1/inbox?state=snoozed&cursor=c%2F1",
    ]);
  });

  it("acts on an item with only the fields the verb uses", async () => {
    const { sent, hub } = recording(() => ({ status: 200, body: { id: "itm/1" } }));

    await hub.actOnInboxItem("itm/1", { verb: "snooze", snoozeUntil: "2026-12-07T00:00:00Z" }, "a-1");
    await hub.actOnInboxItem("itm/1", { verb: "pass_on", passToAccount: "acc_3" }, "a-2");
    await hub.actOnInboxItem("itm/1", { verb: "accept" }, "a-3");

    expect(sent.map((request) => [request.path, request.body])).toEqual([
      ["/v1/inbox/items/itm%2F1/actions", { verb: "snooze", snooze_until: "2026-12-07T00:00:00Z" }],
      ["/v1/inbox/items/itm%2F1/actions", { verb: "pass_on", pass_to_account: "acc_3" }],
      ["/v1/inbox/items/itm%2F1/actions", { verb: "accept" }],
    ]);
  });

  it("turns a refusal into a HubError with the hub's code", async () => {
    const { hub } = recording(() => ({
      status: 429,
      body: { error: { code: "open_limit", message: "too many open" } },
    }));
    await expect(
      hub.sendToInbox({ organization: "org_1", toAccount: "acc_2", kind: "message", text: "hi" }, "k"),
    ).rejects.toMatchObject({ status: 429, code: "open_limit" });
  });
});
