import { expect, test } from "vitest";
import { ForeignRelay, isSkillCommand, parseLink, parseSlash, SlashError } from "../src";

test("an invite link is split into url, room and invite", () => {
  expect(parseLink("ws://127.0.0.1:7777/r_1?invite=abc")).toEqual({
    url: "ws://127.0.0.1:7777/r_1",
    room: "r_1",
    invite: "abc",
    token: null,
    join: null,
    key: null,
  });
});

test("a room link keeps its join code", () => {
  expect(parseLink("wss://relay.plrl.host/r_1?join=CODE-1")).toEqual({
    url: "wss://relay.plrl.host/r_1",
    room: "r_1",
    invite: null,
    token: null,
    join: "CODE-1",
    key: null,
  });
});

test("a token link keeps the token", () => {
  expect(parseLink("wss://relay.plrl.host/r_9/?token=t1")).toEqual({
    url: "wss://relay.plrl.host/r_9/",
    room: "r_9",
    invite: null,
    token: "t1",
    join: null,
    key: null,
  });
});

test("a link carries its host's key, and a damaged one is refused rather than joined without it", () => {
  const key = "k".repeat(43);
  expect(parseLink(`wss://relay.plrl.host/r_9?invite=a&key=${key}`)).toMatchObject({ url: "wss://relay.plrl.host/r_9", invite: "a", key });
  expect(() => parseLink("wss://relay.plrl.host/r_9?invite=a&key=short")).toThrow("damaged key");
  expect(() => parseLink("wss://relay.plrl.host/r_9?invite=a&key=")).toThrow("damaged key");
});

test.each(["wss://abc.ngrok-free.app/r_1", "wss://relay.example.com/r_1", "ws://192.168.1.5:7777/r_1", "ws://relay.plrl.host/r_1"])("a room through another relay, %s, is refused", (raw) => {
  expect(() => parseLink(raw)).toThrow(ForeignRelay);
});

test.each(["http://example.com/r_1", "not a link", "ws://host/"])("%s is refused", (raw) => {
  expect(() => parseLink(raw)).toThrow();
});

test("a skill command is a prompt for the host, not a slash command", () => {
  expect(isSkillCommand("/skill:grill my plan")).toBe(true);
  expect(isSkillCommand("/skill:")).toBe(false);
  expect(isSkillCommand("/skills")).toBe(false);
});

test("slash commands become protocol commands", () => {
  expect(parseSlash("just a prompt")).toBeNull();
  expect(parseSlash("/abort")).toEqual({ type: "run.abort" });
  expect(parseSlash("/compact")).toEqual({ type: "context.compact" });
  expect(parseSlash("/policy")).toEqual({ type: "show.policy" });
  expect(parseSlash("/policy allow bash make *")).toEqual({
    type: "policy.add",
    tool: "bash",
    pattern: "make *",
    action: "allow",
  });
  expect(parseSlash("/policy rm pl_1")).toEqual({ type: "policy.remove", rule_id: "pl_1" });
  expect(parseSlash("/mode review")).toEqual({ type: "session.set_prompt_mode", mode: "review" });
});

test.each([
  "/nope",
  "/policy allow",
  "/policy allow bash",
  "/policy permit bash x",
  "/policy rm",
  "/mode",
  "/mode closed",
])("%s is a slash error", (text) => {
  expect(() => parseSlash(text)).toThrow(SlashError);
});

test("plugin commands go to the host and /plugins manages them", () => {
  const plugins = new Set(["deploy"]);
  expect(parseSlash("/deploy prod now", plugins)).toEqual({ type: "command.run", name: "deploy", args: "prod now" });
  expect(() => parseSlash("/deploy")).toThrow(SlashError);
  expect(parseSlash("/plugins")).toEqual({ type: "show.plugins" });
  expect(parseSlash("/plugins reload")).toEqual({ type: "plugins.reload" });
  expect(parseSlash("/plugins new git-tools")).toEqual({ type: "plugins.create", name: "git-tools" });
  expect(parseSlash("/plugins rm git-tools")).toEqual({ type: "plugins.remove", name: "git-tools" });
  expect(() => parseSlash("/plugins new Bad Name")).toThrow(SlashError);
});
