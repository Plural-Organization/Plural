// When a page in a browser reaches for the engine on this computer: the browser asks the person before it may.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const HUB = "https://accounts.example";
const machine = (revoked: boolean) => ({ id: "m_1", created_at: "", last_seen_at: null, revoked });
vi.mock("~/i18n", () => ({ t: (text: string) => text }));

let machines: ReturnType<typeof machine>[] = [];
let engine: () => Promise<Response>;
let asked: string[] = [];

async function page() {
  const { browserShell } = await import("../src/shell/browser.ts");
  return browserShell();
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VITE_ACCOUNTS_URL", HUB);
  machines = [];
  asked = [];
  engine = async () => Response.json({ daemon: true, version: "1", linked: true });
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh) Chrome/140", maxTouchPoints: 0 });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${HUB}/me`) return Response.json({ id: "a_1", email: "anna@example.com", name: "Anna", machines });
    if (url === `${HUB}/tickets`) return Response.json({ ticket: "t" });
    asked.push(url);
    return engine();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("someone with no computer in Plural is signed in without this computer being asked", async () => {
  machines = [machine(true)];
  const shell = await page();
  const found = await shell.engine();
  expect(found.account).toMatchObject({ linked: true, email: "anna@example.com" });
  expect(found.engine).toMatchObject({ installed: false, problem: null });
  expect(await shell.daemon({ method: "GET", path: "/v1/rooms" })).toMatchObject({ status: 0 });
  expect(asked).toEqual([]);
});

test("asking for the engine reaches for it", async () => {
  const shell = await page();
  await shell.engine();
  shell.lookForEngine();
  expect((await shell.engine()).engine).toMatchObject({ installed: true, problem: null });
  expect(asked).toHaveLength(1);
});

test("someone with a computer in Plural has its sessions from the first call", async () => {
  machines = [machine(false)];
  const shell = await page();
  await shell.daemon({ method: "GET", path: "/v1/rooms" });
  expect(asked).toHaveLength(1);
});

test("a question the browser holds does not hold the page, and is asked once", async () => {
  vi.useFakeTimers();
  machines = [machine(false)];
  engine = () => new Promise(() => undefined);
  const shell = await page();
  for (let time = 0; time < 2; time++) {
    const answer = shell.engine();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await answer).toMatchObject({ engine: { installed: false }, account: { linked: true } });
  }
  expect(asked).toHaveLength(1);
});
