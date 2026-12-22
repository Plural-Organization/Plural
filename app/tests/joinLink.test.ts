// Reading what was pasted, or carried by the page's address, to join a session without the engine.
import { describe, expect, test } from "vitest";
import { appLink, blockedByMixedContent, readLink, shareLink, sharedOnLoad, unwrap, webLink, withoutShared } from "../src/lib/joinLink.ts";

const INVITE = "ws://127.0.0.1:7777/r_1?invite=abc";
const TEAM = "https://plural.example/?team=join-code&relay=wss%3A%2F%2Frelay.example";

describe("unwrap", () => {
  test("keeps a plain invite and strips the command and quotes", () => {
    expect(unwrap(`  ${INVITE} `)).toBe(INVITE);
    expect(unwrap(`plural join "${INVITE}"`)).toBe(INVITE);
  });

  test("reads the room out of the page's address", () => {
    expect(unwrap(`https://plural.example/?join=${encodeURIComponent(INVITE)}`)).toBe(INVITE);
  });

  test("rejoins a link copied out of a terminal box", () => {
    expect(unwrap("wss://relay.example/r_1\n│ ?invite=abc │")).toBe("wss://relay.example/r_1?invite=abc");
  });
});

describe("readLink", () => {
  test("says how the person gets in", () => {
    expect(readLink("wss://relay.plrl.host/r_1?invite=abc").access).toBe("invite");
    expect(readLink("wss://relay.plrl.host/r_1").access).toBe("room");
    expect(readLink("wss://relay.plrl.host/r_1?token=t").access).toBe("pass");
  });

  test("refuses a plain ws link on an https page and allows it elsewhere", () => {
    expect(() => readLink(INVITE, "https:")).toThrow(/blocks plain ws/);
    expect(readLink(INVITE, "http:").reach).toBe("here");
    expect(readLink("wss://relay.plrl.host/r_1?invite=a", "https:").reach).toBe("relay");
  });

  test("says a room through another relay is not joined", () => {
    expect(() => readLink("wss://relay.example/r_1?invite=a")).toThrow(/another relay: relay.example/);
  });

  test("tells a team invite from a room link", () => {
    expect(() => readLink(TEAM)).toThrow(/Teams are now organizations/);
    expect(() => readLink("plural team join tm-abcde-fghj2 --relay wss://relay.example")).toThrow(/Teams are now organizations/);
  });

  test("keeps the old messages for an empty or foreign paste", () => {
    expect(() => readLink("  ")).toThrow(/Paste the link/);
    expect(() => readLink("hello")).toThrow(/not a Plural link/);
  });
});

test("a https page cannot open a plain ws link", () => {
  expect(blockedByMixedContent(INVITE, "https:")).toBe(true);
  expect(blockedByMixedContent(INVITE, "http:")).toBe(false);
  expect(blockedByMixedContent("wss://relay.example.com/r_1", "https:")).toBe(false);
});

describe("sharedOnLoad", () => {
  test("sees a room carried by ?join=", () => {
    const href = `https://plural.example/?join=${encodeURIComponent(INVITE)}`;
    expect(sharedOnLoad(new URL(href))).toBe(INVITE);
  });

  test("sees one carried by #join=, which the web server is never told", () => {
    const href = new URL(webLink({ origin: "https://plural.example", pathname: "/app" }, INVITE));
    expect(href.search).toBe("");
    expect(sharedOnLoad(href)).toBe(INVITE);
    expect(unwrap(href.toString())).toBe(INVITE);
    expect(withoutShared(href)).toBe("/app");
  });

  test("a link copied in the desktop app opens on the hosted web app, one copied in a browser on that page", () => {
    expect(shareLink(INVITE, null)).toBe(`https://plrl.host/app/#join=${encodeURIComponent(INVITE)}`);
    expect(shareLink(INVITE, { origin: "http://localhost:5960", pathname: "/" })).toBe(`http://localhost:5960/#join=${encodeURIComponent(INVITE)}`);
    expect(unwrap(shareLink(INVITE, null))).toBe(INVITE);
  });

  test("the desktop app gets the same link through plural://", () => {
    expect(appLink(shareLink(INVITE, null))).toBe(`plural://open#join=${encodeURIComponent(INVITE)}`);
    expect(sharedOnLoad(new URL(appLink(INVITE)))).toBe(INVITE);
  });

  test("offers nothing for a team invite or a plain page", () => {
    expect(sharedOnLoad(new URL(TEAM))).toBe("");
    expect(sharedOnLoad({ search: "", hash: "" })).toBe("");
  });
});

test("the address loses the shared room and keeps the rest", () => {
  expect(withoutShared({ pathname: "/", search: "?join=x", hash: "" })).toBe("/");
  expect(withoutShared({ pathname: "/app", search: "?join=x&lang=ru", hash: "#a" })).toBe("/app?lang=ru#a");
});

