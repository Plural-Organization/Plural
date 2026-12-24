// The session's details open on the room: its people, then, for the host, the link and what is decided about the others.
import { emptyState, Projection, type SessionState } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { DetailsPage } from "../src/components/details/DetailsPanel.tsx";

vi.mock("~/platform", () => ({ reason: String, shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string) => text, lang: () => "en" }));

function render(isHost: boolean, guests: string[] = []) {
  const projection = new Projection();
  projection.meId = "p_me";
  const people = { p_me: { id: "p_me", name: "Me", role: isHost ? "host" : "participant", connected: true, sealed: true }, ...Object.fromEntries(guests.map((id) => [id, { id, name: id, role: "participant", connected: true, sealed: true }])) };
  projection.state = { ...emptyState(), chat_mode: "mention", participants: people } as unknown as SessionState;
  return renderToStaticMarkup(<DetailsPage tab="people" onTab={() => undefined} projection={projection} isHost={isHost} send={() => undefined} skillHits={[]} trace={null as never} onTrace={() => undefined} items={[]} changes={null} onOpenDiff={() => undefined} onSessionEnded={() => undefined} onInvite={isHost ? () => undefined : null} inviting={false} />);
}

test("a host with guests sees what is decided about them, the picked choice marked and the rest folded", () => {
  const html = render(true, ["p_guest"]);
  expect(html).toContain("Room settings");
  expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>@/);
  expect(html).toContain("Only {tag}, the rest is team chat");
  expect(html.match(/role="radiogroup"/g)).toHaveLength(2);
  expect(html).toContain("More settings");
});

test("a host alone sees the link to send, what it lets do, and no settings about others", () => {
  const html = render(true);
  expect(html).toContain("You are alone here.");
  expect(html).toContain("Copy link");
  expect(html).toContain("Anyone with the link can watch for 24 hours and ask to write");
  expect(html).not.toContain('role="radiogroup"');
});

test("a guest is told the host decides, and sees neither settings nor a link to give", () => {
  const html = render(false);
  expect(html).not.toContain("Room settings");
  expect(html).not.toContain("Copy link");
  expect(html).toContain("The host sets who the agent answers and who gets in.");
});
