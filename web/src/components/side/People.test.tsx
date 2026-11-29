import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Projection } from "@plural/client";
import { People } from "./People";

function room(meId: string): Projection {
  const projection = new Projection();
  projection.meId = meId;
  projection.state = {
    ...projection.state,
    participants: {
      p_host: { id: "p_host", name: "Bob", role: "host", connected: true },
      p_alia: { id: "p_alia", name: "Alia", role: "participant", connected: true },
    },
  };
  return projection;
}

const render = (projection: Projection, isHost: boolean) => renderToStaticMarkup(<People projection={projection} isHost={isHost} send={() => undefined} onInvite={() => undefined} onHandover={() => undefined} />);

test("the host can open a menu from a person's picture and from the dots beside them", () => {
  const html = render(room("p_host"), true);
  expect(html).toContain("Manage Alia");
  expect(html).toContain("Alia: hand over the host, change the role, remove");
});

test("the host has no menu for themselves, and nobody else has one for anyone", () => {
  const host = render(room("p_host"), true);
  expect(host).not.toContain("Manage Bob");
  const guest = render(room("p_alia"), false);
  expect(guest).not.toContain("Manage");
  expect(guest).not.toContain("hand over the host");
});
