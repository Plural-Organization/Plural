import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { HandoverView } from "@plural/client";
import { TakeOverCard } from "./TakeOverDialog";

const offer: HandoverView = { participant_id: "p_alia", name: "Alia", accepted: false };

function render(over: { command?: string | null; email?: string | null; offer?: HandoverView; phase?: "ready" | "absent" | "unlinked" | "checking"; problem?: string | null; step?: "asking" | "folder" | "moving" } = {}) {
  const email = over.email === undefined ? "alia@example.com" : over.email;
  const phase = over.phase ?? "ready";
  const current = over.offer ?? offer;
  return renderToStaticMarkup(
    <TakeOverCard command={over.command === undefined ? "plural-host host --takeover 'wss://r/x?token=t'" : over.command} who="Bob" email={email} phase={phase} stuck={false} offer={current} step={over.step ?? "asking"} problem={over.problem ?? null} ready={phase === "ready" && !current.accepted} onDecline={() => undefined} onTake={() => undefined} />,
  );
}

test("the person is told plainly who offers what, with a yes and a no", () => {
  const html = render();
  expect(html).toContain("Bob wants to hand you the host");
  expect(html).toContain("Yes, take over the host");
  expect(html).toContain("No, thanks");
  // What moves and what does not is said before they answer.
  expect(html).toContain("conversation");
  expect(html).toContain("what it");
});

test("a page without an account is shown the same setup as anyone, and can say yes once Plural runs", () => {
  expect(render({ email: null, phase: "absent" })).toContain("Plural is not running on this computer yet");
  expect(render({ email: null })).not.toContain("Sign in on this page first");
});

test("someone already taking it over from another window cannot start it twice", () => {
  const html = render({ offer: { ...offer, accepted: true } });
  expect(html).toContain("already taking this over");
});

test("without Plural on this computer the person is shown how to set it up, and cannot say yes yet", () => {
  const html = render({ phase: "absent" });
  expect(html).toContain("Plural is not running on this computer yet");
  expect(html).toMatch(/disabled[^>]*>[^<]*(<[^>]+>)*[^<]*Yes, take over the host/);
});

test("while the session moves the person is told it may take a moment", () => {
  expect(render({ step: "moving" })).toContain("finishes what it is doing first");
});

test("a problem is said where the answer is", () => {
  expect(render({ problem: "The folder of this session is gone." })).toContain("The folder of this session is gone.");
});

test("without Plural on this computer the person can still take it from a terminal", () => {
  const html = render({ phase: "absent" });
  expect(html).toContain("take it from a terminal");
  expect(html).toContain("plural-host host --takeover");
  expect(html).toContain("do not share it");
});

test("with Plural running there the terminal command is not in the way", () => {
  expect(render({ phase: "ready" })).not.toContain("plural-host host --takeover");
});
