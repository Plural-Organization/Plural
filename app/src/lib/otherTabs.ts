/**
 * Calls `changed` when another tab of the page wrote one of `keys`. A store kept in memory is written whole, so without
 * this a tab would write back the list it read when it opened, over what the other one has added since.
 */
export function onOtherTab(keys: readonly string[], changed: () => void): void {
  // No key: the other tab cleared everything.
  globalThis.addEventListener?.("storage", (event) => {
    if (event.key === null || keys.includes(event.key)) changed();
  });
}
