// A report carries what helps find a bug and nothing private: links, addresses, keys, session ids and paths are
// taken out of the errors, and only a well-formed report is sent.
import { expect, test } from "vitest";
import { DETAILS_MAX, NOT_SENT, postReport, reportEvent, TEXT_MAX } from "../src/lib/report-schema.ts";
import { details, scrub } from "../src/state/bugReport.ts";
import { pastProblems, remember, report, snapshot } from "../src/state/problems.ts";

const from = { about: "", version: "0.4.15", kind: "desktop", system: "MacIntel", lang: "en", size: "1280×800", online: true, engine: { installed: true, command: "/Users/ada/bin/plural", problem: null }, account: { linked: true, email: "ada@example.com", expiresAt: null } };

test("what may be private is taken out of an error, what tells where it broke stays", () => {
  const cases: [string, string][] = [
    ["ENOENT: no such file, open '/Users/ada/My Project/secret.ts'", "ENOENT: no such file, open '<path>'"],
    ["cannot read /Users/ada/work/acme/app.ts: denied", "cannot read <path>: denied"],
    ["cannot read C:\\Users\\ada\\acme\\app.ts", "cannot read <path>"],
    ["in ~/work/acme", "in <path>"],
    ["wss://relay.plrl.host/r_01MACJF3DKNP2TDZWZ3TZJS3H7?token=abc failed", "<link> failed"],
    ["plural://open#join=abc is not a link", "<link> is not a link"],
    ["no room r_01MACJF3DKNP2TDZWZ3TZJS3H7", "no room <session>"],
    ["POST /v1/rooms answered 500", "POST /v1/rooms answered 500"],
    ["ada.l@example.com is not a member", "<email> is not a member"],
    ["bad key sk-ant-REDACTED", "bad key <secret>"],
    ["token 0123456789abcdef0123456789abcdef refused", "token <secret> refused"],
    ["x is undefined and/or null", "x is undefined and/or null"],
    ["    at open (file:///Applications/Plural.app/Contents/Resources/app.asar/dist/assets/index-Ba9qe0RV.js:12:3456)", "    at open (index-Ba9qe0RV.js:12:3456)"],
    ["    at https://plrl.host/app/assets/index-Ba9qe0RV.js:1:2", "    at index-Ba9qe0RV.js:1:2"],
  ];
  for (const [given, expected] of cases) expect(scrub(given)).toBe(expected);
});

test("the details hold what went wrong since the start, closed or not, newest first", () => {
  report("first");
  report("again");
  remember("This broke in /Users/ada/acme", new Error("boom"));
  report("again");
  expect(pastProblems().map((item) => item.text)).toEqual(["first", "This broke in /Users/ada/acme", "again"]);
  // Kept for a report, not shown.
  expect(snapshot().map((item) => item.text)).toEqual(["first", "again"]);
  const text = details(from);
  expect(text.indexOf("again")).toBeLessThan(text.indexOf("This broke in <path>"));
  // The test's own file stands for the app's here: its place stays, its folder does not.
  expect(text).toMatch(/<path>:\d+:\d+/);
  expect(text).not.toMatch(/ada|Users/);
  expect(details(from, Array.from({ length: 15 }, (_, at) => ({ at: new Date(at), text: "x y ".repeat(1000), detail: null }))).length).toBe(DETAILS_MAX);
});

test("only a report that is one is sent, and the answer says whether it arrived", async () => {
  const by = { id: "i", at: "2026-01-01T00:00:00Z", version: "0.4.15", platform: "desktop" as const };
  const good = { text: "It broke", details: "", contact: null };
  expect(reportEvent(good, by)).toMatchObject({ event: "bug_report", distinct_id: "i", properties: { text: "It broke", $process_person_profile: false } });
  expect(reportEvent(good, by)!.properties).not.toHaveProperty("contact");
  for (const bad of [null, "x", { ...good, text: " " }, { ...good, text: "x".repeat(TEXT_MAX + 1) }, { ...good, contact: "someone" }, { ...good, details: 1 }]) expect(reportEvent(bad, by)).toBeNull();
  const asked: string[] = [];
  const answering = (status: number) => (async (url: string, init: RequestInit) => (asked.push(`${url} ${String(init.body)}`), new Response("", { status }))) as unknown as typeof fetch;
  expect(await postReport("https://eu.example/", "k", reportEvent(good, by)!, answering(200))).toEqual({ ok: true });
  expect(asked[0]).toContain("https://eu.example/batch/");
  expect(await postReport("https://eu.example", "k", {}, answering(500))).toEqual({ ok: false, message: NOT_SENT });
  expect(await postReport("https://eu.example", "k", {}, (async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch)).toEqual({ ok: false, message: NOT_SENT });
});
