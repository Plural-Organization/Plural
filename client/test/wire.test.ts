import { afterEach, expect, test, vi } from "vitest";
import { base64url, Channel, ChannelUnsupported, ephemeral, HostSilent, parseLink, SessionClient, sign, UnexpectedHost, type HubProof } from "../src";
import { Wire } from "../src/wire";

// A link that is open but carries nothing back, as a socket left over from another network.
class SilentSocket extends EventTarget {
  closed = false;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(): void {}
  close(): void {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a request with no answer drops the link, so the session connects again", async () => {
  vi.stubGlobal("WebSocket", SilentSocket);
  const wire = await Wire.open("ws://relay.localhost/r_1", "r_1", null);
  vi.useFakeTimers();
  const sent = wire.request({ type: "chat.send", text: "hi", to: null, mentions: [] }, null);
  const failed = expect(sent).rejects.toThrow("request timed out");
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  expect((await wire.envelopes().next()).done).toBe(true);
});

/** A room's host at the other end of the socket, which also lets a test say things in its place. */
class HostSocket extends EventTarget {
  static pair: CryptoKeyPair;
  static key: string;
  static last: HostSocket;
  readonly raw: string[] = [];
  readonly opened: { type: string; id: string }[] = [];
  closed = false;
  protected channel: Channel | null = null;
  protected reading: Promise<void> = Promise.resolve();

  static async keys(): Promise<void> {
    HostSocket.pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    HostSocket.key = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", HostSocket.pair.publicKey)));
  }

  constructor() {
    super();
    HostSocket.last = this;
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  say(...texts: string[]): void {
    for (const data of texts) this.dispatchEvent(new MessageEvent("message", { data }));
  }

  async seal(type: string): Promise<string> {
    const envelope = { v: 1, id: `e_${type}`, kind: "evt", type, room: "r_1", ts: "2026-01-01T00:00:00Z", payload: {} };
    return JSON.stringify({ type: "seal.data", data: await this.channel!.seal(JSON.stringify(envelope)) });
  }

  send(text: string): void {
    this.raw.push(text);
    this.reading = this.reading.then(() => this.read(JSON.parse(text)));
  }

  private async read(message: { type: string; ephemeral: string; data: string }): Promise<void> {
    if (message.type === "seal.data") {
      this.opened.push(JSON.parse(await this.channel!.open(message.data)));
      return;
    }
    const mine = await ephemeral();
    const bytes = (value: string) => new TextEncoder().encode(value);
    const transcript = ["plural-room:1", "r_1", HostSocket.key, message.ephemeral, mine.publicKey].join("\n");
    const signature = await sign(HostSocket.pair.privateKey, bytes(`plural-room:1:host\n${transcript}`));
    this.channel = await Channel.agree(mine.privateKey, message.ephemeral, bytes(transcript), { prefix: "plural-room:1", sends: "to-guest", receives: "to-host" });
    this.say(JSON.stringify({ type: "seal.welcome", ephemeral: mine.publicKey, host_key: HostSocket.key, signature, successions: [] }));
  }

  close(): void {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
}

async function sealedWire(): Promise<{ wire: Wire; host: HostSocket }> {
  await HostSocket.keys();
  vi.stubGlobal("WebSocket", HostSocket);
  const wire = await Wire.open("ws://relay.localhost/r_1", "r_1", HostSocket.key);
  return { wire, host: HostSocket.last };
}

const typesOf = async (wire: Wire): Promise<string[]> => {
  const types: string[] = [];
  for await (const envelope of wire.envelopes()) types.push(String(envelope.type));
  return types;
};

test("a text cut inside an emoji is sent as text the host can read", async () => {
  const { wire, host } = await sealedWire();
  const cut = `👍 ${"a".repeat(9)}👍`.slice(0, -1);
  wire.request({ type: "chat.send", text: cut, to: null, mentions: [] }, null).catch(() => undefined);
  await vi.waitFor(() => expect(host.opened).toHaveLength(1));
  expect((host.opened[0] as unknown as { payload: { text: string } }).payload.text).toBe("👍 aaaaaaaaa\ufffd");
  wire.close();
});

test("messages that arrive together, and just before the end, are all read in order", async () => {
  const { wire, host } = await sealedWire();
  expect(wire.hostKey).toBe(HostSocket.key);
  const names = ["one", "two", "three", "session.refused"];
  const frames: string[] = [];
  for (const name of names) frames.push(await host.seal(name));
  host.say(...frames);
  host.close();
  expect(await typesOf(wire)).toEqual(names);
});

test("requests made together are sealed and sent in order, and none of them in plain text", async () => {
  const { wire, host } = await sealedWire();
  const asked = ["one", "two", "three"].map((text) => wire.request({ type: "chat.send", text, to: null, mentions: [] }, "the-token"));
  await vi.waitFor(() => expect(host.opened).toHaveLength(3));
  expect(host.opened.map((item) => (item as unknown as { payload: { text: string } }).payload.text)).toEqual(["one", "two", "three"]);
  expect(host.raw.join()).not.toMatch(/the-token|chat\.send|three/);
  wire.close();
  for (const request of asked) await expect(request).rejects.toThrow("connection closed");
});

test("another host gets a greeting and nothing else", async () => {
  await HostSocket.keys();
  vi.stubGlobal("WebSocket", HostSocket);
  await expect(Wire.open("ws://relay.localhost/r_1", "r_1", "k".repeat(43))).rejects.toBeInstanceOf(UnexpectedHost);
  expect(HostSocket.last.raw.map((text) => Object.keys(JSON.parse(text)).sort())).toEqual([["ephemeral", "type", "v"]]);
  expect(HostSocket.last.closed).toBe(true);
});

test.each(["plain", "repeated"])("a %s message on a sealed connection ends it", async (kind) => {
  const { wire, host } = await sealedWire();
  const good = await host.seal("one");
  const plain = JSON.stringify({ v: 1, id: "e_x", kind: "evt", type: "forged", room: "r_1", ts: "2026-01-01T00:00:00Z", payload: {} });
  host.say(good, kind === "plain" ? plain : good);
  expect(await typesOf(wire)).toEqual(["one"]);
  expect(host.closed).toBe(true);
});

test("a message too large for the relay is refused and the connection goes on", async () => {
  const { wire, host } = await sealedWire();
  await expect(wire.request({ type: "chat.send", text: "я".repeat(1_600_000), to: null, mentions: [] }, null)).rejects.toThrow("too large");
  void wire.request({ type: "chat.send", text: "small", to: null, mentions: [] }, null).catch(() => undefined);
  await vi.waitFor(() => expect(host.opened).toHaveLength(1));
});

test("a host that does not answer the greeting is said to be silent, and the session goes on trying", async () => {
  vi.stubGlobal("WebSocket", SilentSocket);
  await HostSocket.keys();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const opening = expect(Wire.open("ws://relay.localhost/r_1", "r_1", HostSocket.key)).rejects.toBeInstanceOf(HostSilent);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  await vi.advanceTimersByTimeAsync(15_000);
  await opening;

  const client = new SessionClient(parseLink(`ws://relay.localhost/r_1?invite=i&key=${HostSocket.key}`), { name: "Alia", client: { kind: "test", version: "0" } });
  const seen: (string | null)[] = [];
  client.onStatus((status) => seen.push(status, client.refusal));
  void client.events().next();
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(() => expect(seen).toEqual(["offline", new HostSilent().message]));
  client.close();
});

test("a browser without the ciphers says so, and tells the relay nothing", async () => {
  await HostSocket.keys();
  vi.stubGlobal("WebSocket", HostSocket);
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  await expect(Wire.open("ws://relay.localhost/r_1", "r_1", HostSocket.key)).rejects.toBeInstanceOf(ChannelUnsupported);
  expect(HostSocket.last.raw).toEqual([]);
});

// A host that only says it is asking its computer about this device, and then nothing for a while.
class PairingSocket extends SilentSocket {
  override send(): void {
    const pending = { v: 1, id: "e_1", kind: "evt", type: "session.pending", room: "r_1", ts: "2026-01-01T00:00:00Z", payload: { waiting: 1, device: true } };
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(pending) })));
  }
}

test("a hello waits for the person at the host's computer while it asks about this device", async () => {
  vi.stubGlobal("WebSocket", PairingSocket);
  const wire = await Wire.open("ws://relay.localhost/r_1", "r_1", null);
  vi.useFakeTimers();
  const sent = wire.request({ type: "session.hello", client: { kind: "test", version: "0" }, name: "Me" } as never, null);
  const failed = expect(sent).rejects.toThrow("request timed out");
  await vi.advanceTimersByTimeAsync(60_000);
  expect((wire as unknown as { pending: Map<string, unknown> }).pending.size).toBe(1);
  await vi.advanceTimersByTimeAsync(100_000);
  await failed;
});

// A host that refuses every hello: this device no longer has host rights there.
class RefusingHost extends HostSocket {
  override send(text: string): void {
    super.send(text);
    this.reading = this.reading.then(() => this.answerHellos());
  }

  private async answerHellos(): Promise<void> {
    const asked = this.opened.splice(0) as unknown as { id: string; type: string; payload: { device?: unknown } }[];
    for (const request of asked) {
      if (request.type !== "session.hello") continue;
      const message = request.payload.device ? "this device has no host rights on this computer: pair it again" : "no invite";
      const ack = { v: 1, id: `a_${request.id}`, kind: "ack", room: "r_1", ts: "2026-01-01T00:00:00Z", re: request.id, ok: false, error: { code: "unauthorized", message }, payload: {} };
      this.say(JSON.stringify({ type: "seal.data", data: await this.channel!.seal(JSON.stringify(ack)) }));
    }
  }
}

test("a revoked device with nothing else to come in with ends in the host's words", async () => {
  await HostSocket.keys();
  vi.stubGlobal("WebSocket", RefusingHost);
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const client = new SessionClient(parseLink(`ws://relay.localhost/r_1?key=${HostSocket.key}`), {
    name: "Phone",
    client: { kind: "test", version: "0" },
    device: async () => ({ key: "phone", privateKey: pair.privateKey }),
  });
  await expect(client.events().next()).rejects.toThrow("pair it again");
});

test.each([
  ["There is no room, says the relay.", "There is no room, says the relay."],
  // A relay from before 0.4.15 gives no reason.
  ["", "There is no room in this session right now. You get in as soon as there is."],
])("a relay with no place for one more: the person reads why and the client waits (%j)", async (reason, read) => {
  let opened = 0;
  class FullSocket extends SilentSocket {
    constructor() {
      super();
      opened += 1;
      setTimeout(() => this.dispatchEvent(Object.assign(new Event("close"), { code: 4429, reason })), 1);
    }
    close(): void {}
  }
  vi.stubGlobal("WebSocket", FullSocket);
  const hub = () => new Promise<HubProof>((resolve) => setTimeout(() => resolve({} as HubProof), 50));
  for (const [key, options] of [[null, {}], ["A".repeat(43), {}], [null, { hub }]] as const) {
    opened = 0;
    const client = new SessionClient({ ...parseLink("ws://localhost/r_1?invite=a"), key }, { name: "Me", client: { kind: "test", version: "0" }, ...options });
    void client.events().next();
    await vi.waitFor(() => expect(client.refusal).toBe(read));
    // A connection that only broke is tried again after a quarter of a second.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(opened).toBe(1);
    client.close();
  }
});

test("a room whose computer is away is asked for rarely, and one that only broke off soon", async () => {
  vi.useFakeTimers();
  let opened = 0;
  let code = 4404;
  class AwaySocket extends SilentSocket {
    constructor() {
      super();
      opened += 1;
      setTimeout(() => this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" })), 1);
    }
    close(): void {}
  }
  vi.stubGlobal("WebSocket", AwaySocket);
  const knocks = async (closing: number) => {
    [opened, code] = [0, closing];
    const client = new SessionClient(parseLink("ws://localhost/r_1?token=a"), { name: "Me", client: { kind: "test", version: "0" } });
    void client.events().next();
    await vi.advanceTimersByTimeAsync(300_000);
    client.close();
    return opened;
  };
  expect(await knocks(4404)).toBeLessThan(30);
  expect(await knocks(1006)).toBeGreaterThan(100);
  vi.useRealTimers();
});

test("a request on a slow link waits while its data still goes out, and gives up when nothing moves", async () => {
  vi.useFakeTimers();
  class SlowSocket extends SilentSocket {
    bufferedAmount = 0;
    send(text?: string): void {
      this.bufferedAmount += text?.length ?? 0;
    }
  }
  let socket!: SlowSocket;
  vi.stubGlobal("WebSocket", class extends SlowSocket {
    constructor() {
      super();
      socket = this;
    }
  });
  const wire = await Wire.open("ws://localhost", "r_1", null);
  const outcome = expect(wire.request({ type: "prompt.submit", text: "x".repeat(4000) }, null)).rejects.toThrow("request timed out");
  for (let second = 0; second < 40; second += 1) {
    await vi.advanceTimersByTimeAsync(1000);
    socket.bufferedAmount -= 100;
  }
  expect(socket.closed).toBe(false);
  await vi.advanceTimersByTimeAsync(17_000);
  expect(socket.closed).toBe(true);
  await outcome;
  expect(vi.getTimerCount()).toBe(0);
});
