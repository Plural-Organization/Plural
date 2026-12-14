import { expect, test } from "vitest";
import { fitRooms, type RoomState } from "../src/lib/roomState";

const row = (id: string, state: RoomState = "idle") => ({ id, state });

test("a full In progress keeps live and open rooms and the newest quiet ones, in their order", () => {
  const mine = ["a", "b", "c", "d", "e"].map((id) => row(id));
  mine[1] = row("b", "running");
  const others = [row("x", "waiting"), row("y")];
  const [shownMine, shownOthers] = fitRooms(mine, others, 4, "a");
  // b runs, x waits and a is open: they stay; the last slot goes to the newest quiet room of mine, e.
  expect(shownMine.map((item) => item.id)).toEqual(["a", "b", "e"]);
  expect(shownOthers.map((item) => item.id)).toEqual(["x"]);
  expect(fitRooms(mine, others, 10, null)).toEqual([mine, others]);
});
