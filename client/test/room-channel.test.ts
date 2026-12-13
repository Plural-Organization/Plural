import { describe, expect, test } from "vitest";
import { base64url, follows, fromBase64url, Greeting, HostNotProven, joinMessage, proveDevice, UnexpectedHost, verify } from "../src";
import vectors from "./fixtures/room-vectors.json";

// The DER around a raw 32-byte private key, as Web Crypto imports it.
const x25519 = (raw: string) => new Uint8Array([...Buffer.from("302e020100300506032b656e04220420", "hex"), ...fromBase64url(raw)]);

async function greeting(room = vectors.room, expected = vectors.host_key): Promise<Greeting> {
  const privateKey = await crypto.subtle.importKey("pkcs8", x25519(vectors.guest_ephemeral_private), { name: "X25519" }, false, ["deriveBits"]);
  return Greeting.start(room, expected, { privateKey, publicKey: vectors.hello.ephemeral });
}

describe("the sealed channel to a room matches the host", () => {
  test("what each side seals, the other opens, once and in order", async () => {
    const start = await greeting();
    expect(start.hello).toEqual(vectors.hello);
    const { channel } = await start.finish(vectors.welcome);
    for (const message of vectors.to_host) expect(await channel.seal(message.plain)).toBe(message.sealed);
    const [first, second] = vectors.to_guest;
    await expect(channel.open(second!.sealed)).rejects.toThrow();
    expect(await channel.open(first!.sealed)).toBe(first!.plain);
    await expect(channel.open(first!.sealed)).rejects.toThrow();
    expect(await channel.open(second!.sealed)).toBe(second!.plain);
  });

  test("a client that knew the host before a handover follows it, and knows the room by the new key", async () => {
    const { channel, hostKey } = await (await greeting(vectors.room, vectors.earlier_host_key)).finish(vectors.welcome);
    expect(hostKey).toBe(vectors.host_key);
    expect(await follows(hostKey, vectors.earlier_host_key, vectors.room, vectors.welcome.successions)).toBe(false);
    expect(await channel.open(vectors.to_guest[0]!.sealed)).toBe(vectors.to_guest[0]!.plain);
  });

  test("every connection starts with a key of its own, and says nothing else", async () => {
    const [one, two] = [await Greeting.start(vectors.room, vectors.host_key), await Greeting.start(vectors.room, vectors.host_key)];
    expect(one.hello.ephemeral).not.toBe(two.hello.ephemeral);
    expect(Object.keys(one.hello).sort()).toEqual(["ephemeral", "type", "v"]);
  });
});

describe("a host that is not the room's", () => {
  const stranger = vectors.trust.find((item) => item.name === "another key")!.key;

  test("is named when it proves a key the room is not known by", async () => {
    const refused = (await greeting(vectors.room, stranger)).finish(vectors.welcome);
    await expect(refused).rejects.toMatchObject({ key: vectors.host_key });
    await expect(refused).rejects.toBeInstanceOf(UnexpectedHost);
  });

  test.each([
    ["shows a key without its signature", { host_key: stranger }],
    ["changes the key of the connection", { ephemeral: vectors.hello.ephemeral }],
    ["signs something else", { signature: vectors.welcome.signature.replace(/^./, (first) => (first === "A" ? "B" : "A")) }],
    ["sends no signature", { signature: undefined }],
    ["sends a key that is not one", { ephemeral: "short" }],
    ["sends another message", { type: "session.welcome" }],
    ["sends too many handovers", { successions: Array(33).fill(vectors.welcome.successions[0]) }],
  ])("is refused when it %s", async (_name, change) => {
    await expect((await greeting()).finish({ ...vectors.welcome, ...change })).rejects.toBeInstanceOf(HostNotProven);
  });

  test("is refused when it answers for another room, or not at all", async () => {
    await expect((await greeting("r_01M9AN0THER")).finish(vectors.welcome)).rejects.toBeInstanceOf(HostNotProven);
    await expect((await greeting()).finish(null)).rejects.toBeInstanceOf(HostNotProven);
  });
});

test.each(vectors.trust)("which host a client follows: $name", async (item) => {
  expect(await follows(item.expected, item.key, vectors.room, item.successions)).toBe(item.follows);
});

describe("a paired device's proof (ADR 0039)", () => {
  // The DER around a raw 32-byte Ed25519 private key, as Web Crypto imports it.
  const ed25519 = (raw: string) => new Uint8Array([...Buffer.from("302e020100300506032b657004220420", "hex"), ...fromBase64url(raw)]);

  test("signs this connection's handshake as the host checks it", async () => {
    const met = await (await greeting()).finish(vectors.welcome);
    expect(base64url(met.transcript)).toBe(vectors.device.transcript);
    const privateKey = await crypto.subtle.importKey("pkcs8", ed25519(vectors.device.private), { name: "Ed25519" }, false, ["sign"]);
    expect(await proveDevice({ key: vectors.device.key, privateKey }, met.transcript)).toEqual({ key: vectors.device.key, signature: vectors.device.signature });
    expect(await verify(vectors.device.key, joinMessage(met.transcript), vectors.device.signature)).toBe(true);
  });
});
