import type { SharedRoom } from "@plural/client";
import { describe, expect, it } from "vitest";
import { orderRooms } from "../src/lib/roomOrder";

const room = (id: string, status: SharedRoom["status"]) => ({ id, status }) as SharedRoom;

describe("orderRooms", () => {
  const rooms = [room("gone", "offline"), room("free", "idle"), room("busy", "running"), room("mine", "waiting"), room("theirs", "waiting"), room("open", "offline"), room("asked", "offline")];
  const found = orderRooms(rooms, { needsMe: (item) => item.id === "mine" || item.id === "asked", away: (item) => item.status === "offline", keep: "open" });
  const ids = (list: SharedRoom[]) => list.map((item) => item.id);

  it("puts what waits for me first, then work, then the free", () => {
    expect(ids(found.shown)).toEqual(["mine", "asked", "busy", "theirs", "free", "open"]);
  });

  it("folds the ones out of reach, but not the one on screen or one that waits", () => {
    expect(ids(found.offline)).toEqual(["gone"]);
  });
});
