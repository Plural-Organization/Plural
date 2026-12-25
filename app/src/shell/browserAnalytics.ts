// Browser-side usage data. It shares the app's allowlist and consent UI with desktop, but sends
// directly because a browser has no trusted main process. Nothing is sent outside the production
// site, before consent, or when the browser asks not to be tracked.
import { covered, HEARD_FROM, TERMS, validate, type EventName, type HeardFrom } from "~/lib/analytics-schema";
import { NOT_SENT, postReport, reportEvent, type ReportAnswer } from "~/lib/report-schema";
import type { AnalyticsStatus } from "~/platform";
import type { AccountInfo } from "./accounts";

const KEY = "phc_nVCUUk3yBXYqwPnZDFCYxu69hrnnoqqyw42UMxXmdFXC";
const HOST = "https://eu.i.posthog.com";
const SITE = "plrl.host";
const STORAGE_KEY = "plural.analytics";
const HELD_MAX = 100;

type Consent = AnalyticsStatus["consent"];

interface Saved {
  installId: string;
  consent: Consent;
  terms: number;
  firstRunSent: boolean;
  heardFrom: HeardFrom | null;
}

interface Held {
  name: EventName;
  properties: Record<string, string | number | boolean>;
  at: string;
}

export interface BrowserAnalyticsOptions {
  location: Pick<Location, "hostname" | "href" | "search">;
  navigator: Pick<Navigator, "doNotTrack"> & { globalPrivacyControl?: boolean };
  storage: Pick<Storage, "getItem" | "setItem">;
  account: () => Promise<AccountInfo | null>;
  /** The page was opened with an organization's invite, which has left the address by now (`takeInvite`). */
  invited?: boolean;
  fetcher?: typeof fetch;
  uuid?: () => string;
  now?: () => Date;
  endpoint?: string;
  version?: string;
}

export type BrowserEntry = "direct" | "room_link" | "team_invite" | "device_link";

export type Campaign = Partial<Record<"utm_source" | "utm_medium" | "utm_campaign", string>>;

/** The landing link's utm_ tags, read before the app drops the query; anything but a short plain tag is left out. */
export function campaignOf(location: Pick<Location, "search">): Campaign {
  const query = new URLSearchParams(location.search);
  const campaign: Campaign = {};
  for (const name of ["utm_source", "utm_medium", "utm_campaign"] as const) {
    const value = query.get(name);
    if (value !== null && /^[\w.-]{1,64}$/.test(value)) campaign[name] = value;
  }
  return campaign;
}

/** How the page was opened, without retaining anything from its address. */
export function browserEntry(location: Pick<Location, "href" | "search">, invited = false): BrowserEntry {
  const query = new URLSearchParams(location.search);
  if (query.get("device")) return "device_link";
  if (query.get("join")) return "room_link";
  try {
    const url = new URL(location.href);
    if (new URLSearchParams(url.hash.slice(1)).get("join")) return "room_link";
    return invited || url.searchParams.has("team") ? "team_invite" : "direct";
  } catch {
    return "direct";
  }
}

export function browserAnalyticsAllowed(hostname: string, navigator: BrowserAnalyticsOptions["navigator"]): boolean {
  return hostname === SITE && navigator.doNotTrack !== "1" && navigator.globalPrivacyControl !== true;
}

export class BrowserAnalytics {
  private saved: Saved;
  private held: Held[] = [];
  private firstRunReady = false;
  private sending = Promise.resolve();
  private readonly active: boolean;
  private readonly fetcher: typeof fetch;
  private readonly uuid: () => string;
  private readonly now: () => Date;
  private readonly endpoint: string;
  private readonly version: string;

  constructor(private readonly options: BrowserAnalyticsOptions) {
    // Bound: called as this.fetcher(), the browser's own fetch throws "Illegal invocation".
    this.fetcher = options.fetcher ?? fetch.bind(globalThis);
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => new Date());
    this.endpoint = (options.endpoint ?? HOST).replace(/\/+$/, "");
    this.version = options.version ?? __PLURAL_APP_VERSION__;
    this.active = browserAnalyticsAllowed(options.location.hostname, options.navigator);
    this.saved = this.load();
    this.track("app_opened", { version: this.version, entry: browserEntry(options.location, options.invited), ...campaignOf(options.location) });
  }

  status(): AnalyticsStatus {
    return { consent: this.saved.consent, outdated: this.saved.consent === "granted" && this.saved.terms < TERMS, active: this.active, heardFrom: this.saved.heardFrom };
  }

  setConsent(on: boolean): AnalyticsStatus {
    if (on) {
      this.saved.consent = "granted";
      this.saved.terms = TERMS;
      this.save();
      const held = this.held;
      this.held = [];
      for (const item of held) this.enqueue(item);
      if (this.firstRunReady) this.sendFirstRun();
    } else {
      this.saved = { ...this.saved, installId: this.uuid(), consent: "denied" };
      this.held = [];
      this.save();
    }
    return this.status();
  }

  setHeardFrom(answer: unknown): void {
    this.saved.heardFrom = typeof answer === "string" && (HEARD_FROM as readonly string[]).includes(answer) ? (answer as HeardFrom) : null;
    this.save();
  }

  firstRun(): void {
    if (this.saved.firstRunSent) return;
    this.firstRunReady = true;
    if (this.saved.consent === "granted") this.sendFirstRun();
  }

  track(name: unknown, properties?: unknown): boolean {
    const checked = validate(name, properties ?? {});
    if (checked === null) return false;
    const item = { name: checked.name, properties: checked.properties, at: this.now().toISOString() };
    if (this.saved.consent === "unknown") {
      if (this.held.length < HELD_MAX) this.held.push(item);
      return true;
    }
    this.enqueue(item);
    return true;
  }

  /** What the person reports themselves goes out whatever they chose about usage data, from the production site only. */
  async sendReport(report: unknown): Promise<ReportAnswer> {
    const event = reportEvent(report, { id: this.uuid(), at: this.now().toISOString(), version: this.version, platform: "browser" });
    if (event === null || this.options.location.hostname !== SITE) return { ok: false, message: NOT_SENT };
    return postReport(this.endpoint, KEY, event, this.fetcher);
  }

  private sendFirstRun(): void {
    if (this.saved.firstRunSent) return;
    this.track("app_first_run", {
      version: this.version,
      platform: "browser",
      ...(this.saved.heardFrom ? { heard_from: this.saved.heardFrom } : {}),
    });
    this.saved.firstRunSent = true;
    this.save();
  }

  private enqueue(item: Held): void {
    if (!this.active || this.saved.consent !== "granted" || !covered(item.name, this.saved.terms)) return;
    this.sending = this.sending.then(async () => {
      let account: AccountInfo | null = null;
      try {
        account = await this.options.account();
      } catch {
        // An accounts outage does not block anonymous usage data.
      }
      try {
        await this.fetcher(`${this.endpoint}/batch/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: KEY,
            batch: [
              {
                event: item.name,
                distinct_id: account?.id ?? this.saved.installId,
                properties: { ...item.properties, platform: "browser", $lib: "plural-browser", $lib_version: this.version },
                timestamp: item.at,
              },
            ],
          }),
        });
      } catch {
        // Usage data never gets in the way; a failed event is dropped.
      }
    });
  }

  private load(): Saved {
    const fresh: Saved = { installId: this.uuid(), consent: "unknown", terms: 1, firstRunSent: false, heardFrom: null };
    try {
      const data = JSON.parse(this.options.storage.getItem(STORAGE_KEY) ?? "null") as Partial<Saved> | null;
      if (data === null) return fresh;
      return {
        installId: typeof data.installId === "string" && data.installId !== "" ? data.installId : fresh.installId,
        consent: data.consent === "granted" || data.consent === "denied" ? data.consent : "unknown",
        terms: typeof data.terms === "number" ? data.terms : 1,
        firstRunSent: data.firstRunSent === true,
        heardFrom: typeof data.heardFrom === "string" && (HEARD_FROM as readonly string[]).includes(data.heardFrom) ? data.heardFrom : null,
      };
    } catch {
      return fresh;
    }
  }

  private save(): void {
    try {
      this.options.storage.setItem(STORAGE_KEY, JSON.stringify(this.saved));
    } catch {
      // The choice still applies until the tab closes.
    }
  }
}
