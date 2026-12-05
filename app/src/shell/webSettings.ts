// What the web client before this UI kept in the browser, moved to where this UI looks, once. Rooms, the name,
// the prompt history, paired computers and the browser's keys keep their old names and need no move. The old
// keys stay, so going back to the old build loses nothing.
const DONE = "plural.desktop.adopted";

const MOVED = [
  ["plural.rail.width", "plural.desktop.sidebar"],
  ["plural.rail.tucked", "plural.desktop.sidebar.hidden"],
  ["plural.side.width", "plural.desktop.details.width"],
] as const;

export function adoptWebSettings(store: Pick<Storage, "getItem" | "setItem">): void {
  try {
    if (store.getItem(DONE) !== null) return;
    store.setItem(DONE, "1");
    for (const [from, to] of MOVED) {
      const value = store.getItem(from);
      if (value !== null && store.getItem(to) === null) store.setItem(to, value);
    }
    // Someone who has been through the old tour or setup is not new: no intro and no first-run screens.
    if (store.getItem("plural.toured") !== null || store.getItem("plural.setup") === "done") {
      store.setItem("plural.desktop.intro", "1");
      store.setItem("plural.desktop.onboarded", "1");
    }
  } catch {
    // A browser that keeps nothing has nothing to move.
  }
}
