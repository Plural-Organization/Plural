// The sign-in page the engine prints opens in the browser only when it is the accounts service's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSignInUrl } from "../electron/links.ts";

test("only the accounts service's own pages open for sign-in", () => {
  const accounts = "https://accounts.plrl.host";
  assert.equal(isSignInUrl("https://accounts.plrl.host/device?code=ABCD", accounts), true);
  for (const url of ["http://accounts.plrl.host/device", "https://accounts.plrl.host.evil.com/", "https://evil.com/?https://accounts.plrl.host", "file:///etc/passwd", "javascript:alert(1)", "https://user@evil.com", "smb://accounts.plrl.host/x", "", null, 7]) {
    assert.equal(isSignInUrl(url, accounts), false, String(url));
  }
  assert.equal(isSignInUrl("http://localhost:8000/device", "http://localhost:8000"), true);
  assert.equal(isSignInUrl("https://accounts.plrl.host/device", "http://localhost:8000"), false);
});
