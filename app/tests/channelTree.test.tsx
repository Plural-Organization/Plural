// Others' sessions under their channel: a person with several is one folding line, and a shut one
// still shows the session this person is in, so it is never out of reach.
import type { HubChannel, SharedRoom } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { ChannelBlock } from "../src/components/hub/ChannelBlock.tsx";

vi.mock("~/platform", () => ({ reason: String, shell: () => ({ kind: "web", can: {} }), hub: () => ({}) }));
vi.mock("~/i18n", () => ({ t: (text: string) => text, lang: () => "en" }));

const channel = { id: "ch_1", name: "general", organization_id: "org_1" } as HubChannel;
const room = (id: string, owner: string, title: string) =>
  ({ id, owner_account_id: owner, title, channel_id: "ch_1", created_at: `2026-12-19T12:0${id.slice(1)}:00Z`, updated_at: "2026-12-19T12:00:00Z", visibility: "open", entry: "member", status: "idle", url: null }) as unknown as SharedRoom;

function render(opened: string[], joined: string[]) {
  const rooms = [room("r1", "a_bob", "Bob first"), room("r2", "a_bob", "Bob second"), room("r3", "a_bob", "Bob third"), room("r4", "a_me", "Mine")];
  return renderToStaticMarkup(
    <ChannelBlock
      channel={channel} topics={[]} rooms={rooms} me="a_me" manages={false} chatAt={null} unread={{}}
      folded={(key) => opened.includes(key)} onFold={() => undefined} stateOf={() => "idle"}
      onChannel={() => undefined} onTopic={() => undefined} entries={[]} onNew={() => undefined} onShare={() => undefined} onAsk={() => undefined} onContext={() => undefined}
      tree={{ members: [], joined: new Set(joined), active: null, nameOf: (account) => (account === "a_bob" ? "Bob" : ""), wayIn: () => ({ kind: "away" }), onOpen: () => undefined, onLeave: () => undefined, onRemoveRoom: () => undefined, refresh: () => undefined }}
    />,
  );
}

test("a person's several sessions fold into one line, shut until opened; one's own are not in the tree", () => {
  const shut = render([], []);
  expect(shut).toContain("Bob");
  expect(shut).not.toContain("Bob first");
  expect(shut).not.toContain("Mine");
  expect(render(["open:ch_1:a_bob"], [])).toContain("Bob third");
});

test("a shut line still shows the session this person is in, and only that one", () => {
  const html = render([], ["r2"]);
  expect(html).toContain("Bob second");
  expect(html).toContain("you&#x27;re in");
  expect(html).not.toContain("Bob first");
});
