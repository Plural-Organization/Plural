// A problem a person reports themselves: what they wrote, the details the dialog showed them, and an address when
// they want an answer. It goes out only when they press Send, whatever they chose about usage data, and it is not
// tied to that data: each report has an id of its own.
// Kept free of imports so its test runs on plain Node.

export interface BugReport {
  text: string;
  details: string;
  contact: string | null;
}

export type ReportAnswer = { ok: true } | { ok: false; message: string };

export const TEXT_MAX = 5_000;
export const DETAILS_MAX = 12_000;
export const NOT_SENT = "The report could not be sent. Copy it and try again later.";

const short = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

/** The event a report is sent as, or null when it is not one. */
export function reportEvent(report: unknown, by: { id: string; at: string; version: string; platform: "desktop" | "browser" }): Record<string, unknown> | null {
  if (typeof report !== "object" || report === null) return null;
  const { text, details, contact } = report as Record<string, unknown>;
  if (!short(text, TEXT_MAX) || !short(details, DETAILS_MAX) || (text.trim() === "" && details.trim() === "")) return null;
  if (contact !== null && !(short(contact, 254) && /^\S+@\S+$/.test(contact))) return null;
  return {
    event: "bug_report",
    distinct_id: by.id,
    // No profile is made for it, and nothing links it to the person's usage data. No place is worked out from the
    // address it came from: the dialog shows all that is sent.
    properties: { text, details, ...(contact === null ? {} : { contact }), version: by.version, platform: by.platform, $process_person_profile: false, $geoip_disable: true },
    timestamp: by.at,
  };
}

/** Sends it; the answer says whether it arrived. */
export async function postReport(url: string, key: string, event: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<ReportAnswer> {
  try {
    const answer = await fetcher(`${url.replace(/\/+$/, "")}/batch/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: key, batch: [event] }),
      signal: AbortSignal.timeout(15_000),
    });
    return answer.ok ? { ok: true } : { ok: false, message: NOT_SENT };
  } catch {
    return { ok: false, message: NOT_SENT };
  }
}
