// What the take-over dialog says to the person the host's seat is offered to.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { TakeOverCard, type CardProps } from "../src/components/TakeOverDialog.tsx";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "") }));

const COMMAND = "plural-host host --takeover 'wss://r/x?token=t'";

function render(over: Partial<CardProps> = {}) {
  const props: CardProps = { who: "Bob", phase: "ready", stuck: false, command: COMMAND, accepted: false, step: "asking", problem: null, onDecline: () => undefined, onTake: () => undefined, ...over };
  return renderToStaticMarkup(<TakeOverCard {...props} />);
}

test("the person is told plainly who offers what, with a yes and a no", () => {
  const html = render();
  expect(html).toContain("Bob wants to hand you the host");
  expect(html).toContain("Yes, take over the host");
  expect(html).toContain("No, thanks");
  // What moves and what does not is said before they answer.
  expect(html).toContain("conversation");
  expect(html).toContain("Bob stays in the room as a participant");
});

test("someone already taking it over from another window cannot start it twice", () => {
  const html = render({ accepted: true });
  expect(html).toContain("already taking this over");
  expect(html).toMatch(/<button[^>]*disabled[^>]*>(<[^>]+>)*Yes, take over the host/);
});

test("without Plural on this computer the person sees how to set it up, and cannot say yes yet", () => {
  const html = render({ phase: "absent", onSetup: () => undefined });
  expect(html).toContain("Plural is not running on this computer yet");
  expect(html).toContain("Set up Plural");
  expect(html).toMatch(/<button[^>]*disabled[^>]*>(<[^>]+>)*Yes, take over the host/);
});

test("a computer that is there but not signed in says so", () => {
  expect(render({ phase: "unlinked" })).toContain("is not signed in");
});

test("while the browser holds the question the person is told to allow the local network", () => {
  expect(render({ phase: "checking", stuck: true })).toContain("choose Allow");
  expect(render({ phase: "checking" })).toContain("Looking for Plural on this computer");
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

test("while the session moves the person is told it may take a moment", () => {
  expect(render({ step: "moving" })).toContain("finishes what it is doing first");
});

test("a problem is said where the answer is", () => {
  expect(render({ problem: "The folder of this session is gone." })).toContain("The folder of this session is gone.");
});
