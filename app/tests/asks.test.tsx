// The cards that wait for an answer above the composer: nothing the person must read is cut off,
// and going ahead is the last answer offered.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { SessionState } from "@plural/client";
import { Requests, waitingRequests } from "../src/components/chat/Requests.tsx";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));
vi.mock("~/i18n", () => ({
  t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? ""),
  tx: (text: string, values: Record<string, unknown>) => text.split(/(\{\w+\})/g).map((part) => (/^\{\w+\}$/.test(part) ? values[part.slice(1, -1)] : part)),
}));

const long = "Take PLRL-142 and rework the sign-in screen so a new person sees what to do next and does not get lost between the setup steps";

const base = {
  participants: { p_me: { id: "p_me", name: "Me", role: "host" } },
  approvers: [],
  approvals: {},
  questions: {},
  join_requests: {},
  access_requests: {},
  briefing_requests: {},
  proposals: {},
};

const render = (state: object) =>
  renderToStaticMarkup(<Requests state={state as SessionState} requests={waitingRequests(state as SessionState, true, false, "p_me")} meId="p_me" asks={[]} send={() => undefined} answer={() => undefined} />);

test("a long option and its description are shown whole, as radio rows", () => {
  const html = render({
    ...base,
    questions: { q1: { id: "q1", asked_of: "p_me", items: [{ header: "", question: "Which task?", multi_select: false, options: [{ label: long, description: "Onboarding, high priority, this cycle" }, { label: "PLRL-139", description: "" }] }] } },
  });
  expect(html).toContain(long);
  expect(html.match(/role="radio"/g)).toHaveLength(2);
  expect(html).not.toMatch(/class="[^"]*\b(truncate|line-clamp-\d)\b[^"]*">Take PLRL-142/);
  expect(html).not.toMatch(/line-clamp-\d[^"]*">Onboarding/);
});

test("an approval offers going ahead last, with a lasting no set apart first", () => {
  const html = render({
    ...base,
    approvals: { a1: { id: "a1", call: { name: "bash", subject: "npm test", args: {}, risk: "exec" }, folder: null, suggested_patterns: ["npm test*"], warnings: [], timeout_at: new Date(Date.now() + 60_000).toISOString(), provenance: { initiator_id: "p_me", initiator_role: "host" } } },
  });
  const order = ["Block", "For the session", "Reject", "Allow once"].map((label) => html.indexOf(`>${label}<`));
  expect(order.every((at) => at > 0)).toBe(true);
  expect(order[0]).toBeLessThan(order[3]!);
  expect(Math.max(...order)).toBe(order[3]);
  expect(html).toContain("npm test");
  expect(html).toContain("Commands wait for the host");
  expect(html).not.toContain("exec actions");
});
