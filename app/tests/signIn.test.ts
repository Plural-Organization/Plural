// Which command line agents the app offers to sign in, and with what command.
import { expect, test, vi } from "vitest";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));
vi.mock("~/platform", () => ({ daemon: () => ({}), reason: (error: unknown) => String(error), shell: () => ({}) }));
import { signInCommand } from "../src/state/agent";

test("a daemon that names the command signs any agent in", () => {
  expect(signInCommand({ id: "gemini", login: "run gemini once and sign in with Google", signIn: "gemini" })).toBe("gemini");
  expect(signInCommand({ id: "claude", login: "claude auth login", signIn: "claude auth login" })).toBe("claude auth login");
});

test("an older daemon signs in only the two whose words are a command", () => {
  expect(signInCommand({ id: "codex", login: "codex login" })).toBe("codex login");
  expect(signInCommand({ id: "gemini", login: "run gemini once and sign in with Google" })).toBeNull();
});
