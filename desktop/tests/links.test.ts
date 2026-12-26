// The sign-in page the engine prints opens in the browser only when it is the accounts service's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSignInUrl, openedLink, opensOnRequest } from "../electron/links.ts";

test("only the accounts service's own pages open for sign-in", () => {
  const accounts = "https://accounts.plrl.host";
  assert.equal(isSignInUrl("https://accounts.plrl.host/device?code=ABCD", accounts), true);
  for (const url of ["http://accounts.plrl.host/device", "https://accounts.plrl.host.evil.com/", "https://evil.com/?https://accounts.plrl.host", "file:///etc/passwd", "javascript:alert(1)", "https://user@evil.com", "smb://accounts.plrl.host/x", "", null, 7]) {
    assert.equal(isSignInUrl(url, accounts), false, String(url));
  }
  assert.equal(isSignInUrl("http://localhost:8000/device", "http://localhost:8000"), true);
  assert.equal(isSignInUrl("https://accounts.plrl.host/device", "http://localhost:8000"), false);
});

test("the sign-in page opens again when the app's page asks for it", () => {
  // "Open the page again" did nothing: the accounts service was not among the addresses a page may ask for.
  assert.equal(opensOnRequest("https://accounts.plrl.host/link?code=KRBQ-M2BG"), true);
  assert.equal(opensOnRequest("http://localhost:8890/link?code=X", "http://localhost:8890"), true);
});

test("a page may ask for Plural's sites and the few others its screens link to, and nothing else", () => {
  for (const url of ["https://plrl.host/app", "https://docs.plrl.host/x", "https://github.com/Plural-Organization/Plural", "https://t.me/plural", "https://skills.sh/a", "https://buy.polar.sh/polar_c_x", "https://polar.sh/plural/portal?customer_session_token=x", "https://sandbox.polar.sh/checkout/x"]) {
    assert.equal(opensOnRequest(url), true, url);
  }
  for (const url of ["https://accounts.plrl.host.evil.test/link", "https://evil.test/?https://plrl.host/", "http://plrl.host/", "file:///etc/passwd", "javascript:alert(1)", "https://github.com.evil.test/", "https://polar.sh.evil.test/", "https://evil.polar.sh/", "", null, 42]) {
    assert.equal(opensOnRequest(url), false, String(url));
  }
});

test("the page the accounts service really sends people to opens for sign-in", () => {
  // What `plural login --json` prints today. The browser never opened for it, on any system.
  const printed = "https://www.plrl.host/app?device=9684-HHNW";
  assert.equal(isSignInUrl(printed), true);
  assert.equal(opensOnRequest(printed), true);
  assert.equal(isSignInUrl("https://plrl.host/app?device=9684-HHNW"), true);
});

test("a page that only looks like Plural's site does not open for sign-in", () => {
  for (const url of ["http://www.plrl.host/app?device=X", "https://www.plrl.host.evil.test/app", "https://evil.test/app?device=X&u=https://www.plrl.host", "https://wwwxplrl.host/app", "https://app.plrl.host.attacker.io/"]) {
    assert.equal(isSignInUrl(url), false, url);
  }
});

test("a plural:// link opens a session, an organization or another agent's session, and nothing else", () => {
  const room = "wss://relay.plrl.host/r_1?invite=abc&key=k";
  assert.equal(openedLink(`plural://open#join=${encodeURIComponent(room)}`), `join=${encodeURIComponent(room)}`);
  assert.equal(openedLink("plural://open#org=inv_code-1"), "org=inv_code-1");
  assert.equal(openedLink("plural://open#continue=codex:c-1"), "continue=codex%3Ac-1");
  for (const arg of ["plural://open", "plural://open#other=1", "https://plrl.host/app#join=x", "plurals://open#join=x", `plural://open#join=${"x".repeat(5000)}`, "", null, 7, "--hidden"]) {
    assert.equal(openedLink(arg), null, String(arg).slice(0, 40));
  }
});
