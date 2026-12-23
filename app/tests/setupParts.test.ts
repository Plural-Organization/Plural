// Small decisions of the setup screens.
import { expect, test, vi } from "vitest";

vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: () => undefined });
const saved: unknown[][] = [];
vi.mock("~/platform", () => ({ reason: String, shell: () => ({ can: {} }), daemon: () => ({ testAgent: async (...asked: unknown[]) => (saved.push(asked), { message: "answers" }) }) }));
vi.mock("~/i18n", async () => ({ lang: () => "en", ...(await import("./i18nMock.ts")) }));
const { appeared } = await import("../src/components/setup/AccountCard.tsx");
const { anyPage } = await import("../src/components/setup/TeamSteps.tsx");
const { offered } = await import("../src/components/setup/FirstRun.tsx");
const { agent } = await import("../src/state/agent.ts");

test("a linked computer is seen even after another one was removed", () => {
  const machine = (id: string) => ({ id }) as Parameters<typeof appeared>[0][number];
  expect(appeared([machine("a"), machine("b")], [machine("b"), machine("c")])).toBe(true);
  expect(appeared([machine("a"), machine("b")], [machine("b")])).toBe(false);
});

test("the first page found answers for the whole organization", async () => {
  const asked: string[] = [];
  const pages = (of: Record<string, number>) => async (scope: string) => {
    asked.push(scope);
    if (of[scope] === undefined) throw new Error("away");
    return Array(of[scope]);
  };
  expect(await anyPage(["org", "c1", "c2"], pages({ c1: 2, c2: 1 }))).toBe(true);
  expect(asked).toEqual(["org", "c1"]);
  expect(await anyPage(["org", "c1"], pages({ org: 0, c1: 0 }))).toBe(false);
  expect(await anyPage(["org", "c1"], pages({ org: 0 }))).toBeNull();
});

test("a typed key is tried without being saved", async () => {
  const provider = { id: "openai", choices: [], models: [] } as unknown as Parameters<typeof agent.test>[1];
  const catalog = { current: {}, providers: [provider] } as unknown as Parameters<typeof agent.test>[0];
  const outcome = await agent.test(catalog, provider, null, " sk-typed ");
  expect(outcome.ok).toBe(true);
  expect(saved[0]?.[1]).toBe("sk-typed");
});

test("an agent known to be signed in is offered before one that is only installed", () => {
  const preset = (id: string, state: string, detail = "") => ({ id, connection: "oauth", readiness: { state, detail, command: null } });
  const list = [preset("claude", "needs_install"), preset("gemini", "ready", "If it answers with a sign-in error: gemini"), preset("codex", "ready"), preset("other", "needs_install")];
  expect(offered(list as unknown as Parameters<typeof offered>[0]).map((item) => item.id)).toEqual(["codex", "gemini"]);
});
