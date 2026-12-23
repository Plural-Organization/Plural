import { beforeEach, expect, test } from "vitest";
import { forgetInvite, inviteCode, invitedBy, orgLink, pendingInvite, takeInvite } from "../src/lib/orgInvite.ts";

beforeEach(() => forgetInvite());

test("an invite link carries its code after #, on the hosted app or on this page", () => {
  expect(orgLink("inv code", null)).toBe("https://plrl.host/app/#org=inv%20code");
  expect(orgLink("abc", { origin: "http://localhost:5960", pathname: "/" })).toBe("http://localhost:5960/#org=abc");
  expect(invitedBy(new URL(orgLink("abc", null)).hash)).toBe("abc");
  expect(invitedBy("#join=x")).toBe("");
});

test("a pasted link or a bare code both give the code", () => {
  expect(inviteCode(" https://plrl.host/app/#org=abc ")).toBe("abc");
  expect(inviteCode("abc")).toBe("abc");
  expect(inviteCode("https://plrl.host/app/")).toBe("https://plrl.host/app/");
});

test("the invite a page opens with is kept for the tab and leaves the address", () => {
  let address = "";
  takeInvite({ hash: "#org=abc", pathname: "/app/", search: "?lang=ru" }, { replaceState: (_data, _unused, url) => void (address = String(url)) });
  expect(address).toBe("/app/?lang=ru");
  expect(pendingInvite()).toBe("abc");
  forgetInvite();
  expect(pendingInvite()).toBeNull();
  takeInvite({ hash: "#join=x", pathname: "/", search: "" }, { replaceState: () => expect.unreachable() });
  expect(pendingInvite()).toBeNull();
});
