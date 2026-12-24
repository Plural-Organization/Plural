// Sending a task for review (ADR 0058): what is pushed is on screen before it goes, and a conflict goes to the agent.
import type { OrgMember, OutgoingTask } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { conflictPrompt, likelyReviewer, ReviewForm, reviewText, type Failure } from "../src/components/details/SendForReview";

vi.mock("~/platform", () => ({ daemon: () => ({}), reason: String }));
vi.mock("~/i18n", () => ({ t: (text: string) => text }));
vi.mock("../src/components/ui/dialog", () => {
  const Plain = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { Dialog: Plain, DialogDescription: Plain, DialogFooter: Plain, DialogHeader: Plain, DialogPanel: Plain, DialogPopup: Plain, DialogTitle: Plain };
});

const nothing = () => undefined;
const form = (given: Partial<OutgoingTask> = {}, failure: Failure | null = null, colleagues: OrgMember[] = []) => {
  const outgoing = { task: { title: "Refund button", pull_request: null }, branch: "plural/t1", base: "main", upstream: "origin/main", commits: ["Add refunds"], uncommitted: ["src/refund.ts"], files: "f0", opens: true, ...given } as OutgoingTask;
  return renderToStaticMarkup(<ReviewForm outgoing={outgoing} said="I added refunds." story={null} colleagues={colleagues} busy={false} failure={failure} onSend={nothing} onAsk={nothing} onClose={nothing} />);
};

test("the files that are not committed are shown before they go", () => {
  expect(form()).toContain("src/refund.ts");
  expect(form()).toContain("Send for review");
  expect(reviewText(["One", "Two"], "Said", null)).toBe("- One\n- Two");
});

test("with no commits the words are the agent's last answer", () => {
  expect(form({ commits: [] })).toContain("I added refunds.");
  expect(reviewText([], "I added refunds.\n\nWhy two buttons? They differ.\n\nShall I commit it?\n", null)).toBe("I added refunds.\n\nWhy two buttons? They differ.");
  expect(reviewText([], "Shall I go on?", null)).toBe("Shall I go on?");
});

test("later changes go to the pull request there is, without new words for it", () => {
  const html = form({ task: { title: "Refund button", pull_request: "https://github.com/acme/shop/pull/7" } as OutgoingTask["task"] });
  expect(html).toContain("Send the changes");
  expect(html).not.toContain("<textarea");
  expect(html).toContain("Add refunds");
});

test("a colleague may be asked to look: who was asked, or who looked before, unless they left", () => {
  const asked = { title: "Refund button", pull_request: null, reviewer: "a_bob" } as OutgoingTask["task"];
  const bob = { account_id: "a_bob", name: "Bob" } as OrgMember;
  expect(form({ task: asked }, null, [bob])).toContain("Who should look at it: Bob");
  expect(form({ task: asked }, null, [{ ...bob, account_id: "a_eve", name: "Eve" }])).toContain("Who should look at it: Nobody in particular");
  expect(form({ task: asked })).not.toContain("Who should look at it");
  expect(likelyReviewer({ ...asked, reviewer: null, last_verb: "reviewed", last_by: "a_eve" })).toBe("a_eve");
  expect(likelyReviewer({ ...asked, reviewer: null, last_verb: "review", last_by: "a_me" })).toBe("");
});

test("a conflict is the agent's to resolve, and it does not push", () => {
  expect(form({}, { text: "it conflicts", conflicts: true })).toContain("Let the agent resolve it");
  expect(form({}, { text: "no network", conflicts: false })).not.toContain("Let the agent");
  expect(conflictPrompt("origin/main")).toMatch(/^Merge origin\/main .*Do not push\.$/s);
});

test("a change that was told in chapters goes with that text", () => {
  const story = { title: "Refunds", text: "", before: [], after: [], chapters: [{ title: "Stripe", line: "Once.", text: "", pieces: ["k"] }] };
  expect(reviewText(["One"], "Said", story)).toBe("Refunds\n\n1. **Stripe.** Once.");
});
