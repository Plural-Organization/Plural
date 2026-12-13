// The browser's Plural sign-in: the accounts service calls, what the page does with its answers, and what a
// call to this computer says when the person is not signed in.
import { afterEach, expect, test, vi } from "vitest";
import { accountsClient, AccountError, deviceCode, loginErrorMessage, signInUrl, takeLoginError } from "../src/shell/accounts.ts";

vi.mock("~/i18n", () => ({ t: (text: string) => text }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("the sign-in address sends the person back to the page they came from", () => {
  expect(signInUrl("https://accounts.example", "https://app.example/#/room?x=1")).toBe("https://accounts.example/auth/google/start?return=https%3A%2F%2Fapp.example%2F%23%2Froom%3Fx%3D1");
});

test("a sign-in error is read from the address and taken out of it", () => {
  expect(takeLoginError("https://app.example/?login_error=denied&a=1")).toEqual({ clean: "https://app.example/?a=1", code: "denied" });
  expect(takeLoginError("https://app.example/?a=1")).toEqual({ clean: "https://app.example/?a=1", code: null });
  expect(loginErrorMessage("denied")).toBe("Google sign-in was cancelled.");
  expect(loginErrorMessage("anything else")).toBe("Sign-in did not finish. Try again.");
});

test("the account is read with the session cookie, and a page that is signed out gets null", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => json({ id: "u1", email: "a@b.c", name: "A", machines: [] }));
  const client = accountsClient("https://accounts.example", fetcher);
  expect((await client.me())?.email).toBe("a@b.c");
  expect(fetcher).toHaveBeenCalledWith("https://accounts.example/me", { credentials: "include" });
  const out = accountsClient("https://accounts.example", async () => json({ error: { code: "unauthorized", message: "no" } }, 401));
  expect(await out.me()).toBeNull();
});

test("a failed call says what the service said, an unreachable service says so", async () => {
  const rejecting = accountsClient("https://accounts.example", async () => json({ error: { code: "forbidden", message: "not yours" } }, 403));
  await expect(rejecting.revokeMachine("m 1")).rejects.toMatchObject({ status: 403, code: "forbidden", message: "not yours" });
  const down = accountsClient("https://accounts.example", async () => {
    throw new TypeError("network");
  });
  await expect(down.signOut()).rejects.toBeInstanceOf(AccountError);
  await expect(down.signOut()).rejects.toMatchObject({ code: "unreachable" });
});

test("a machine is removed by its encoded id", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  await accountsClient("https://accounts.example", fetcher).revokeMachine("m/1");
  expect(fetcher).toHaveBeenCalledWith("https://accounts.example/machines/m%2F1", { method: "DELETE", credentials: "include" });
});

test("a call to this computer from a page that is signed out answers with a clear sign-in message", async () => {
  vi.stubEnv("VITE_ACCOUNTS_URL", "https://accounts.example");
  vi.stubGlobal("fetch", vi.fn(async () => json({ error: { code: "unauthorized", message: "no" } }, 401)));
  const { browserShell } = await import("../src/shell/browser.ts");
  const reply = await browserShell().daemon({ method: "GET", path: "/v1/rooms" });
  expect(reply.status).toBe(401);
  expect(reply.body).toEqual({ error: { code: "signin", message: "Sign in to Plural to use this computer." } });
});

test("a build without accounts sends the call with no ticket and reports the computer's own link", async () => {
  const seen: Array<Record<string, string> | undefined> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string> | undefined);
      return json({ linked: true });
    }),
  );
  const { browserShell } = await import("../src/shell/browser.ts");
  const shell = browserShell();
  await shell.daemon({ method: "GET", path: "/v1/rooms" });
  expect(seen[0]?.authorization).toBeUndefined();
  expect(shell.can.computers).toBe(false);
  await expect(shell.login()).rejects.toThrow("no Plural sign-in");
});

test("the code `plural login` opens the page with is read from the address", () => {
  expect(deviceCode("?device=abc123")).toBe("abc123");
  expect(deviceCode("?device=%20x1%20&a=1")).toBe("x1");
  expect(deviceCode("?device=")).toBeNull();
  expect(deviceCode("?a=1")).toBeNull();
  expect(deviceCode("")).toBeNull();
});

test("a link request is read and answered by its encoded code", async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).endsWith("/device/a%2Fb") ? json({ name: "Work Mac", machine: "m1", expires_at: "x", decided: false }) : new Response(null, { status: 204 })));
  const client = accountsClient("https://accounts.example", fetcher);
  expect((await client.linkRequest("a/b")).name).toBe("Work Mac");
  await client.answerLinkRequest("a/b", true);
  await client.answerLinkRequest("a/b", false);
  expect(fetcher).toHaveBeenNthCalledWith(2, "https://accounts.example/device/a%2Fb/approve", { method: "POST", credentials: "include" });
  expect(fetcher).toHaveBeenNthCalledWith(3, "https://accounts.example/device/a%2Fb/deny", { method: "POST", credentials: "include" });
});

test("only a picture is opened in a tab, typed as what its bytes say", async () => {
  const blobs: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => (blobs.push(blob as Blob), "blob:x"));
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const click = vi.fn();
  vi.stubGlobal("document", { createElement: () => ({ click }) });
  const { browserShell } = await import("../src/shell/browser.ts");
  const page = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  expect(await browserShell().openImage("x.png", page)).not.toBe("");
  expect(click).not.toHaveBeenCalled();
  expect(await browserShell().openImage("x.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("");
  expect(blobs.map((blob) => blob.type)).toEqual(["image/png"]);
  expect(click).toHaveBeenCalledOnce();
});
