// The remarks on pull requests this person gave to an agent, kept on this computer: after a restart of the app the
// Changes tab still says so, and nobody gives one twice.
const KEY = "plural.desktop.tasks.remarks";
const KEPT = 200;

export function givenRemarks(): ReadonlySet<string> {
  try {
    const urls: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(urls) ? urls.filter((url) => typeof url === "string") : []);
  } catch {
    return new Set();
  }
}

/** Notes the remark by its link, which a new answer in its thread changes; gives all that are noted. */
export function giveRemark(url: string): ReadonlySet<string> {
  const given = new Set(givenRemarks()).add(url);
  try {
    localStorage.setItem(KEY, JSON.stringify([...given].slice(-KEPT)));
  } catch {
    // Still said until the tab is opened again.
  }
  return given;
}
