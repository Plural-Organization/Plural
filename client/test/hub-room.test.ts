// A member of an organization joins a shared room end to end (ADR 0025): the pass from the (fake)
// hub, this client's own signature, a real relay and a real Python host.
import { afterAll, beforeAll, expect, test } from "vitest";
import { createHub, fetchHubTransport, hubProof, parseLink, SessionClient, type SessionOptions } from "../src";
import { startRelay, startSharedRoom, type RunningRelay, type SharedHubRoom } from "./support/host";

const CLIENT = { kind: "test", version: "0" };
let relay: RunningRelay;
let shared: SharedHubRoom;

beforeAll(async () => {
  relay = await startRelay();
  shared = await startSharedRoom(relay.url);
}, 90_000);

afterAll(async () => {
  await shared?.stop();
  await relay?.stop();
});

const until = async (predicate: () => boolean, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

function open(link: string, options: Partial<SessionOptions> = {}) {
  const client = new SessionClient(parseLink(link), { name: "ignored", client: CLIENT, ...options });
  const pump = (async () => {
    for await (const _event of client.events()) continue;
  })();
  return { client, pump };
}

test("a member comes in with a pass as a viewer, and back with the token", async () => {
  const device = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const key = Buffer.from(await crypto.subtle.exportKey("raw", device.publicKey)).toString("base64url");
  const sign = async (message: string) => Buffer.from(await crypto.subtle.sign("Ed25519", device.privateKey, new TextEncoder().encode(message))).toString("base64url");
  const hub = createHub(fetchHubTransport({ base: shared.hub, headers: async () => ({ "x-plural-fake-account": "a_mem" }) }));
  const url = `${relay.url}/${shared.room}`;

  let passes = 0;
  let token = "";
  const first = open(url, {
    onWelcome: (welcome) => (token = welcome.token),
    hub: async (room, address) => {
      passes += 1;
      return hubProof((await hub.roomPass(shared.channel, room, key)).room_pass, sign, address, room);
    },
  });
  await Promise.race([until(() => first.client.projection.me !== undefined), first.pump]);
  expect(first.client.projection.me).toMatchObject({ id: "p_hub_a_mem", name: "Mem", role: "viewer" });
  await until(() => first.client.status === "online");
  await expect(first.client.send({ type: "chat.send", text: "hello" })).rejects.toThrow(/forbidden/);
  first.client.close();

  const asked = passes;
  const again = open(`${url}?token=${token}`, { hub: () => Promise.reject(new Error("a pass was asked for")) });
  await Promise.race([until(() => again.client.projection.me !== undefined), again.pump]);
  expect(again.client.projection.me?.id).toBe("p_hub_a_mem");
  expect(passes).toBe(asked);
  again.client.close();
}, 60_000);
