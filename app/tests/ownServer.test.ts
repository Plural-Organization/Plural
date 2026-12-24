// A provider whose address and model the person types: "Custom endpoint", Azure.
import type { AgentCatalog, AgentChoice, AgentProvider } from "@plural/client";
import { beforeEach, expect, test, vi } from "vitest";
import { draftOf, isAddress, isComplete, keyIsElsewhere, keyIsOptional, serverAddress } from "../src/lib/ownServer.ts";

const daemon = { testAgent: vi.fn(async (_choice: AgentChoice, _key: string) => ({ message: "answers" })), saveAgent: vi.fn(async (_choice: AgentChoice) => undefined) };
vi.mock("~/platform", () => ({ shell: () => ({ agentConfigured: () => undefined }), daemon: () => daemon, reason: String }));
vi.mock("~/i18n", async () => ({ ...(await import("./i18nMock.ts")), lang: () => "en" }));
const { agent } = await import("../src/state/agent.ts");

const provider = (over: Partial<AgentProvider> = {}): AgentProvider => ({
  id: "custom", label: "Custom endpoint", provider: "openai", baseUrl: "", needsKey: false, editableUrl: true, contextWindow: true, models: [], hint: "", connection: "api_key", keyEnv: [], extra: null, tool: null,
  readiness: { state: "ready", detail: "", command: null }, key: { set: false, source: null, last4: null }, saved: null, ...over,
});
const saved: AgentChoice = { preset: "custom", model: "qwen", baseUrl: "https://mine.example/v1", contextWindow: "8192", fastModel: "" };
const demo = { current: { preset: "demo", model: "", baseUrl: "", contextWindow: "", fastModel: "" } } as unknown as AgentCatalog;

beforeEach(() => vi.clearAllMocks());

test("what is typed for a server of one's own is what the daemon is asked to try and to keep", async () => {
  const typed = { model: " my-model ", baseUrl: " http://10.0.0.5:8000/v1/chat/completions ", contextWindow: "32768" };
  const wanted = { preset: "custom", model: "my-model", baseUrl: "http://10.0.0.5:8000/v1", contextWindow: "32768", fastModel: "" };
  await agent.test(demo, provider(), typed, "sk");
  expect(daemon.testAgent).toHaveBeenCalledWith(wanted, "sk");
  await agent.use(demo, provider({ saved }), typed);
  expect(daemon.saveAgent).toHaveBeenCalledWith(wanted);
});

test("an emptied window is saved empty, and a provider with a fixed address keeps it", async () => {
  await agent.use(demo, provider({ saved }), { ...draftOf(provider({ saved })), contextWindow: "" });
  expect(daemon.saveAgent.mock.calls[0]![0]).toMatchObject({ model: "qwen", contextWindow: "" });
  const fixed = provider({ id: "groq", editableUrl: false, contextWindow: false, baseUrl: "https://api.groq.com/v1", models: ["a"] });
  await agent.use(demo, fixed, { model: "a", baseUrl: "https://elsewhere.example", contextWindow: "1" });
  expect(daemon.saveAgent.mock.calls[1]![0]).toMatchObject({ baseUrl: "https://api.groq.com/v1", contextWindow: "" });
});

test("it is complete with an address and a model, and an agent app needs neither", () => {
  expect(isComplete(provider(), draftOf(provider()))).toBe(false);
  expect(isComplete(provider(), { model: "m", baseUrl: "", contextWindow: "" })).toBe(false);
  expect(isComplete(provider(), { model: " ", baseUrl: saved.baseUrl, contextWindow: "" })).toBe(false);
  expect(isComplete(provider(), { model: "m", baseUrl: "localhost:8000/v1", contextWindow: "" })).toBe(false);
  expect(isComplete(provider({ saved }), draftOf(provider({ saved })))).toBe(true);
  // An empty address is the provider's own, when it has one.
  expect(isComplete(provider({ baseUrl: "http://127.0.0.1:11434/v1" }), { model: "m", baseUrl: "", contextWindow: "" })).toBe(true);
  const app = provider({ provider: "gemini_cli", connection: "oauth", editableUrl: false });
  expect(isComplete(app, draftOf(app))).toBe(true);
});

test("an address starts with http:// or https:// and names a host", () => {
  expect(["http://127.0.0.1:8000/v1", "https://llm.example.com"].every(isAddress)).toBe(true);
  expect(["", "localhost:8000", "http:host", "https://", "http:///v1", "ftp://x/v1"].some(isAddress)).toBe(false);
  expect(serverAddress("https://x.example/v1/")).toBe("https://x.example/v1/");
});

test("a kept key is asked for again once the address is another one", () => {
  const kept = provider({ saved, key: { set: true, source: "saved", last4: null } });
  expect(keyIsElsewhere(kept, draftOf(kept))).toBe(false);
  expect(keyIsElsewhere(kept, { ...draftOf(kept), baseUrl: "https://other.example/v1" })).toBe(true);
  expect(keyIsElsewhere(provider({ saved }), { ...draftOf(kept), baseUrl: "https://other.example/v1" })).toBe(false);
});

test("only a server of one's own takes a key without needing it", () => {
  expect(keyIsOptional(provider())).toBe(true);
  expect(keyIsOptional(provider({ needsKey: true }))).toBe(false);
  expect(keyIsOptional(provider({ connection: "local" }))).toBe(false);
});
