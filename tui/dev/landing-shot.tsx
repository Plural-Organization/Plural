// Landing page captures of the terminal client: the same story the web captures tell, drawn off-screen.
// bun dev/landing-shot.tsx <scene> <out.html> [width] [height] [keys]
// Scenes: room (the shared room after the fix), ask (a briefing from a teammate's agent), approval (a write waits for the host).
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/App";
import { DEFAULT_SETTINGS } from "@plural/engine/settings";
import { FakeSession } from "../test/support/fake-session";

const [scene = "room", out = "shot.html", width = "150", height = "44", keys = ""] = process.argv.slice(2);
const ROOM = "r_01M7JS7DE3KDK913X948X32995";
const fake = new FakeSession();
const person = (id: string, name: string, role: "host" | "participant" | "viewer") => ({ id, name, role, connected: true }) as const;
const alia = person("p_host", "Alia", "host");
const bek = person("p_bek", "Bek", "participant");
const cleo = person("p_cleo", "Cleo", "participant");
const direct = (p: typeof alia | typeof bek) => ({ initiator_id: p.id, initiator_role: p.role, origin: "direct" }) as const;
const usage = { input_tokens: 9200, output_tokens: 180, cache_read_tokens: 0, cache_write_tokens: 0 };
const DIFF = [
  "--- a/src/auth/session.ts",
  "+++ b/src/auth/session.ts",
  "@@ -19,7 +19,7 @@",
  " // and sends the browser on to the page the user asked for.",
  " export function sessionCookie(session: Session): string {",
  "   const value = btoa(JSON.stringify(session));",
  "-  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;",
  "+  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`;",
  " }",
  " ",
  " export function clearCookie(): string {",
  "",
].join("\n");
const FOUND =
  "Found it. `sessionCookie` in `src/auth/session.ts` sets the cookie with `SameSite=Strict`.\n\nThe identity provider sends the browser back to `/auth/callback` from another site, and a `Strict` cookie set on that response is dropped on the redirect that follows. The next page sees no session and sends the person to `/login` again.\n\n`SameSite=Lax` keeps it on top-level navigations. One line to change, say the word.";
const DONE =
  "Done. `sessionCookie` now sends `SameSite=Lax`, so the cookie survives the redirect from the identity provider. `tests/auth.test.ts` only checks `HttpOnly` and `Secure`, so it still passes.";
const BRIEFING = `Briefing from Bek's session, as of event 31.

Goal. Move the checkout client to the new session cookie and keep people signed in for a week.

Done. Read src/checkout/client.ts: it gets the session through readSession, so the client itself needs no change.

In progress. One edit is waiting for Bek: MAX_AGE in src/auth/session.ts from one day to seven.

Watch out. That is the file your agent changed on fix/login-redirect. The two edits touch different lines, so they merge cleanly if yours lands first.`;

fake.emit({ type: "session.welcome", room: ROOM, token: "t", participant: alia, base_policy: [], agent: "openai · gpt-5" });
for (const p of [alia, bek, cleo]) {
  fake.emit({ type: "participant.joined", participant: p });
}
fake.emit({ type: "session.chat_mode_changed", mode: "mention", changed_by: alia.id } as never);
fake.emit({ type: "prompt.accepted", prompt_id: "pm1", author_id: alia.id, text: "@plrl people land back on the login page right after SSO. why?", delivery: "now", provenance: direct(alia), attachments: [] });
fake.emit({ type: "run.started", run_id: "r1", prompt_id: "pm1", provenance: direct(alia) });
fake.emit({ type: "tool.started", run_id: "r1", call: { id: "t1", name: "grep", risk: "read", subject: "SameSite", args: {} } });
fake.emit({ type: "tool.ended", run_id: "r1", call_id: "t1", ok: true, output: "src/auth/session.ts:22:  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;", diff: null });
fake.emit({ type: "tool.started", run_id: "r1", call: { id: "t2", name: "read", risk: "read", subject: "src/auth/callback.ts", args: {} } });
fake.emit({ type: "tool.ended", run_id: "r1", call_id: "t2", ok: true, output: Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"), diff: null });
fake.emit({ type: "message.started", run_id: "r1", message_id: "m1" });
fake.emit({ type: "message.delta", message_id: "m1", text: FOUND, thinking: false });
fake.emit({ type: "message.ended", run_id: "r1", message_id: "m1", text: FOUND, thinking: "" });
fake.emit({ type: "run.ended", run_id: "r1", reason: "stop", usage, error: null });
fake.emit({ type: "chat.posted", message_id: "c1", author_id: cleo.id, text: "that matches the network tab: the callback sets the cookie and the browser drops it on the next hop", to: null, mentions: [], agent_sees: true });
fake.emit({ type: "prompt.accepted", prompt_id: "pm2", author_id: bek.id, text: "@plrl apply that fix", delivery: "now", provenance: direct(bek), attachments: [] });
fake.emit({ type: "run.started", run_id: "r2", prompt_id: "pm2", provenance: direct(bek) });
const edit = { id: "t3", name: "edit", risk: "write", subject: "src/auth/session.ts", args: {} } as const;
fake.emit({ type: "tool.started", run_id: "r2", call: edit });
if (scene === "approval") {
  fake.emit({ type: "approval.requested", approval: { id: "ap1", call: edit, provenance: direct(bek), timeout_at: new Date(Date.now() + 115_000).toISOString(), suggested_patterns: ["src/auth/session.ts"] } });
} else {
  fake.emit({ type: "tool.ended", run_id: "r2", call_id: "t3", ok: true, output: "edited src/auth/session.ts", diff: DIFF });
  fake.emit({ type: "message.started", run_id: "r2", message_id: "m2" });
  fake.emit({ type: "message.delta", message_id: "m2", text: DONE, thinking: false });
  fake.emit({ type: "message.ended", run_id: "r2", message_id: "m2", text: DONE, thinking: "" });
  fake.emit({ type: "run.ended", run_id: "r2", reason: "stop", usage, error: null });
}
if (scene === "ask") {
  fake.emit({ type: "briefing.delivered", request_id: "b_1", to: alia.id, text: BRIEFING, as_of_seq: 31, update: false, error: null });
}

const spaces = [
  { id: "own", title: "Alia", detail: "shop · fix/login-redirect", status: scene === "approval" ? "waiting" : "idle", viewers: 2, mine: true, active: true, offline: false, clash: false, warning: null },
  { id: "r_bek", title: "Bek", detail: "shop · feat/checkout-v2", status: "waiting", viewers: 0, mine: false, active: false, offline: false, clash: true, warning: "Bek also changed src/auth/session.ts" },
  { id: "r_cleo", title: "Cleo", detail: "shop · test/sso-regression", status: "running", viewers: 1, mine: false, active: false, offline: false, clash: false, warning: null },
] as const;
const settings = { ...DEFAULT_SETTINGS, setupSeen: true };
const setup = await testRender(
  <App client={fake} room={ROOM} version="0.2.29" guestLink={`wss://relay.plrl.host/${ROOM}?join=UhwQjxKDabVDGxMU`} settings={settings} spaces={[...spaces]} teamName="Backend" sharing onQuit={() => undefined} />,
  { width: Number(width), height: Number(height) },
);
const pause = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
await pause();
for (const key of keys.split(",").filter(Boolean)) {
  await setup.renderOnce();
  if (key === "esc") {
    setup.mockInput.pressEscape();
  } else if (key === "tab") {
    setup.mockInput.pressTab();
  } else if (key === "enter") {
    setup.mockInput.pressEnter();
  } else if (key === "ctrl+o") {
    setup.mockInput.pressKey("o", { ctrl: true });
  } else {
    await setup.mockInput.typeText(key);
  }
  await pause();
}
await setup.renderOnce();
const css = (color: { toInts: () => number[] }): string => {
  const [r, g, b, a] = color.toInts();
  return a === 0 ? "transparent" : `rgb(${r},${g},${b})`;
};
const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
// Every span gets the exact number of cells the terminal gave it, so a glyph the browser draws wider or narrower than a
// cell (an emoji, a warning sign, a box corner from a fallback font) cannot push the rest of its row off the grid.
// A span with such glyphs is laid out cell by cell.
const style = (span: { fg: { toInts: () => number[] }; bg: { toInts: () => number[] }; attributes: number }): string =>
  `color:${css(span.fg)};background:${css(span.bg)};${span.attributes & 1 ? "font-weight:700;" : ""}${span.attributes & 4 ? "font-style:italic;" : ""}`;
const cells = (text: string, width: number): string => {
  const glyphs = [...text].reduce<string[]>((all, char) => {
    // A variation selector or a joiner belongs to the glyph before it.
    if (/[\u200d\ufe0e\ufe0f]/.test(char) && all.length > 0) {
      all[all.length - 1] += char;
    } else {
      all.push(char);
    }
    return all;
  }, []);
  let spare = width - glyphs.length;
  return glyphs
    .map((glyph) => {
      const wide = spare > 0 && (glyph.codePointAt(0) ?? 0) > 0x2fff;
      if (wide) {
        spare -= 1;
      }
      const emoji = (glyph.codePointAt(0) ?? 0) > 0x1efff;
      return `<b style="width:${wide ? 2 : 1}ch;${emoji ? "overflow:visible;font-size:10px;" : ""}">${escape(glyph)}</b>`;
    })
    .join("");
};
const lines = setup.captureSpans().lines.map((line) =>
  line.spans
    .map((span) => `<span style="width:${span.width}ch;${style(span)}">${/^[\x20-\x7e]*$/.test(span.text) ? escape(span.text) : cells(span.text, span.width)}</span>`)
    .join(""),
);
await Bun.write(out, `<meta charset="utf-8"><style>span{display:inline-block;height:17.5px;vertical-align:top;overflow:hidden;white-space:pre}b{display:inline-block;height:17.5px;overflow:hidden;font-weight:inherit;text-align:center;vertical-align:top}</style><body style="margin:0;background:#000"><pre id="term" style="margin:0;font:14px/17.5px Menlo,monospace;display:inline-block">${lines.join("\n")}</pre>`);
setup.renderer.destroy();
process.exit(0);
