import { describe, expect, test, vi } from "vitest";
import { allowDevelopmentRelay, Channel, connectComputer, ForeignRelay, fromBase64url, machineId, pairingFragment, pairMac, parsePairing, PLURAL_RELAY, sign, toSign, verify, type Transcript } from "../src/remote";
import vectors from "./fixtures/remote-vectors.json";

// The DER around a raw 32-byte private key, as Web Crypto imports it.
const pkcs8 = (oid: string, raw: string) => new Uint8Array([...Buffer.from(`302e020100300506032b65${oid}04220420`, "hex"), ...fromBase64url(raw)]);

const transcript: Transcript = {
  machine: vectors.machine,
  device: vectors.device_key,
  computer: vectors.computer_key,
  deviceEphemeral: vectors.device_ephemeral,
  computerEphemeral: vectors.computer_ephemeral,
};

describe("the channel to a computer matches the daemon", () => {
  test("ids, signatures and the pairing proof", async () => {
    expect(await machineId(vectors.computer_key)).toBe(vectors.machine);
    const key = await crypto.subtle.importKey("pkcs8", pkcs8("70", vectors.device_seed), { name: "Ed25519" }, false, ["sign"]);
    expect(await sign(key, toSign(transcript, "device"))).toBe(vectors.device_signature);
    expect(await verify(vectors.computer_key, toSign(transcript, "daemon"), vectors.daemon_signature)).toBe(true);
    expect(await verify(vectors.computer_key, toSign(transcript, "device"), vectors.daemon_signature)).toBe(false);
    expect(await pairMac(vectors.pair.secret, transcript, vectors.pair.name)).toBe(vectors.pair.mac);
  });

  test("what each side seals, the other opens, once and in order", async () => {
    const mine = await crypto.subtle.importKey("pkcs8", pkcs8("6e", vectors.device_ephemeral_private), { name: "X25519" }, false, ["deriveBits"]);
    const channel = await Channel.derive(mine, vectors.computer_ephemeral, transcript);
    for (const message of vectors.to_daemon) expect(await channel.seal(message.plain)).toBe(message.sealed);
    const [first, second] = vectors.to_device;
    await expect(channel.open(second!.sealed)).rejects.toThrow();
    expect(await channel.open(first!.sealed)).toBe(first!.plain);
    await expect(channel.open(first!.sealed)).rejects.toThrow();
    expect(await channel.open(second!.sealed)).toBe(second!.plain);
  });
});

describe("the pairing link", () => {
  const pairing = { machine: vectors.machine, key: vectors.computer_key, secret: vectors.pair.secret, relay: "wss://relay.example", name: "Ноутбук" };

  test("comes back as it was written, here or by the computer's terminal", async () => {
    const ours = { ...pairing, relay: PLURAL_RELAY };
    expect(await parsePairing(pairingFragment(ours))).toEqual(ours);
    expect(pairingFragment({ ...pairing, name: vectors.pair.name })).toBe(vectors.pairing_fragment);
  });

  test("is refused when its id is not its key's, or its relay is not a socket", async () => {
    expect(await parsePairing(pairingFragment({ ...pairing, relay: PLURAL_RELAY, machine: "m_0000000000000000" }))).toBeNull();
    expect(await parsePairing(pairingFragment({ ...pairing, relay: "https://relay.example" }))).toBeNull();
    // A relay on this machine, for development, plain ws included.
    expect(await parsePairing(pairingFragment({ ...pairing, relay: "ws://localhost:8787" }))).not.toBeNull();
    expect(await parsePairing(pairingFragment({ ...pairing, relay: "wss://127.0.0.1:8787" }))).not.toBeNull();
    expect(await parsePairing("#pair=not-a-link")).toBeNull();
    expect(await parsePairing("#join=x")).toBeNull();
  });
});

describe("another relay", () => {
  const pairing = { machine: vectors.machine, key: vectors.computer_key, secret: vectors.pair.secret, relay: "wss://relay.example", name: "Ноутбук" };

  test("a pairing link through it is refused by name", async () => {
    for (const relay of ["wss://relay.example", "ws://relay.example", "wss://relay.plrl.host.example", "wss://relay.plrl.host:444", "wss://x@relay.example"]) {
      await expect(parsePairing(pairingFragment({ ...pairing, relay }))).rejects.toBeInstanceOf(ForeignRelay);
    }
    await expect(parsePairing(pairingFragment(pairing))).rejects.toMatchObject({ host: "relay.example" });
  });

  test("a computer remembered with it never gets a ticket", async () => {
    const ticket = vi.fn(async () => "t");
    const device = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    await expect(connectComputer({ computer: pairing, device, ticket, open: () => { throw new Error("opened"); } })).rejects.toBeInstanceOf(ForeignRelay);
    expect(ticket).not.toHaveBeenCalled();
  });

  test("a development build's own relay is the only other one let through", async () => {
    const local = { ...pairing, relay: "ws://relay.localtest.me:8797" };
    await expect(parsePairing(pairingFragment(local))).rejects.toBeInstanceOf(ForeignRelay);
    allowDevelopmentRelay("ws://relay.localtest.me:8797");
    expect(await parsePairing(pairingFragment(local))).not.toBeNull();
    await expect(parsePairing(pairingFragment({ ...pairing, relay: "ws://relay.localtest.me:9999" }))).rejects.toBeInstanceOf(ForeignRelay);
    await expect(parsePairing(pairingFragment(pairing))).rejects.toBeInstanceOf(ForeignRelay);
  });
});
