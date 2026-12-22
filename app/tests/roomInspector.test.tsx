// The session's details open on the room: its people, then, for the host, its settings side by side.
import { emptyState, Projection, type SessionState } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { DetailsPanel } from "../src/components/details/DetailsPanel.tsx";

vi.mock("~/platform", () => ({ reason: String, shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string) => text, lang: () => "en" }));

function render(isHost: boolean) {
  const projection = new Projection();
  projection.meId = "p_me";
  projection.state = { ...emptyState(), chat_mode: "mention", participants: { p_me: { id: "p_me", name: "Me", role: isHost ? "host" : "participant", connected: true, sealed: true } } } as SessionState;
  return renderToStaticMarkup(<DetailsPanel tab="people" onTab={() => undefined} projection={projection} isHost={isHost} send={() => undefined} skillHits={[]} trace={null as never} onTrace={() => undefined} onClose={() => undefined} items={[]} width={320} onWidth={() => undefined} changes={null} onOpenDiff={() => undefined} />);
}

test("the host sees the room's settings, each choice in sight and the picked one marked", () => {
  const html = render(true);
  expect(html).toContain("Room settings");
  expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>@/);
  expect(html).toContain("Only {tag}, the rest is team chat");
  expect(html.match(/role="radiogroup"/g)).toHaveLength(5);
});

test("a guest is told the host decides, and sees no settings", () => {
  const html = render(false);
  expect(html).not.toContain("Room settings");
  expect(html).toContain("The host sets who the agent answers and who gets in.");
});
