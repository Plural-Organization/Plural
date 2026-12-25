// Product analytics for the desktop app, sent from this process so the page loads no remote script
// and cannot send anything itself. Events are linked to the person's Plural account when this
// computer is signed in: the account's id, and its email as a person property, never inside an
// event. Nothing leaves before the person answers the first-run notice; "Turn off" there or in
// Settings stops it at once and forgets who this computer was. Which events exist and what they
// may carry is fixed in analytics-schema.ts.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { NOT_SENT, postReport, reportEvent, type ReportAnswer } from "../../app/src/lib/report-schema";
import { covered, HEARD_FROM, TERMS, validate, type EventName, type HeardFrom } from "../../app/src/lib/analytics-schema";

// A PostHog project key is public by design: it can only send events. The web client uses the same one.
const KEY = "phc_nVCUUk3yBXYqwPnZDFCYxu69hrnnoqqyw42UMxXmdFXC";
const HOST = "https://eu.i.posthog.com";
// Events wait this long to go out together; quitting sends what is left.
const BATCH_MS = 2_000;
// What waits for the notice's answer is kept in memory only, and only this much of it.
const HELD_MAX = 100;

export type Consent = "unknown" | "granted" | "denied";

interface Saved {
  /** A random id for this install, replaced whenever the identity is reset. */
  installId: string;
  consent: Consent;
  /** What the yes was given to (`TERMS`); one kept before it was written down is the first. */
  terms: number;
  /** The account id PostHog was last told this install belongs to. */
  identified: string | null;
  firstRunSent: boolean;
  heardFrom: HeardFrom | null;
}

export interface AnalyticsStatus {
  consent: Consent;
  /** The yes was given before the notice asked about more: it is asked again, and until then only what it covers goes. */
  outdated: boolean;
  /** False when this build or the environment turns sending off, whatever the person chose. */
  active: boolean;
  heardFrom: HeardFrom | null;
}

interface Captured {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
  timestamp: string;
}

/** The id an account is known by: the engine has no account id, so a hash of the address. */
export function accountId(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export class Analytics {
  private saved: Saved;
  private held: { name: EventName; properties: Record<string, string | number | boolean>; at: string }[] = [];
  private queue: Captured[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private account: { id: string; email: string } | null | undefined = undefined;
  private firstRunReady = false;
  private readonly host: string;

  constructor(
    private readonly file: string,
    private readonly version: string,
    private readonly allowed: boolean,
    private readonly platform: { os: string; arch: string },
  ) {
    this.saved = this.load();
    this.host = (process.env["PLURAL_ANALYTICS_HOST"] || HOST).replace(/\/+$/, "");
    this.track("app_opened", { version, entry: "desktop" });
  }

  status(): AnalyticsStatus {
    return { consent: this.saved.consent, outdated: this.saved.consent === "granted" && this.saved.terms < TERMS, active: this.allowed, heardFrom: this.saved.heardFrom };
  }

  /** The notice's answer, or the switch in Settings. */
  setConsent(on: boolean): AnalyticsStatus {
    if (on) {
      this.saved.consent = "granted";
      this.saved.terms = TERMS;
      this.save();
      const held = this.held;
      this.held = [];
      for (const item of held) this.enqueue(item.name, item.properties, item.at);
      if (this.firstRunReady) this.sendFirstRun();
    } else {
      // Stops at once: what waits is dropped, and the next "on" starts as a new, unlinked install.
      this.saved = { ...this.saved, consent: "denied", installId: randomUUID(), identified: null };
      this.save();
      this.held = [];
      this.queue = [];
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    }
    return this.status();
  }

  /** The onboarding's "How did you hear about Plural?" answer, kept for the first-run event only. */
  setHeardFrom(answer: unknown): void {
    this.saved.heardFrom = typeof answer === "string" && (HEARD_FROM as readonly string[]).includes(answer) ? (answer as HeardFrom) : null;
    this.save();
  }

  /** The page says the first run is over (onboarding done, or the notice answered after it). */
  firstRun(): void {
    if (this.saved.firstRunSent) return;
    this.firstRunReady = true;
    if (this.saved.consent === "granted") this.sendFirstRun();
  }

  /** What the person reports themselves goes out whatever they chose about usage data, unless this build sends nothing. */
  async sendReport(report: unknown): Promise<ReportAnswer> {
    const event = reportEvent(report, { id: randomUUID(), at: new Date().toISOString(), version: this.version, platform: "desktop" });
    if (event === null || !this.allowed) return { ok: false, message: NOT_SENT };
    return postReport(this.host, KEY, event);
  }

  private sendFirstRun(): void {
    if (this.saved.firstRunSent) return;
    const { os, arch } = this.platform;
    this.track("app_first_run", { version: this.version, platform: "desktop", os, arch, ...(this.saved.heardFrom ? { heard_from: this.saved.heardFrom } : {}) });
    this.saved.firstRunSent = true;
    this.save();
  }

  /** Whom this computer is signed in as, each time the engine says. */
  setAccount(account: { linked: boolean; email: string | null }): void {
    const next = account.linked && account.email ? { id: accountId(account.email), email: account.email.trim() } : null;
    const before = this.account;
    this.account = next;
    // Signed out (or into another account): the next events start a new, unlinked install.
    if (this.saved.identified !== null && (next === null || next.id !== this.saved.identified)) {
      this.saved = { ...this.saved, installId: randomUUID(), identified: null };
      this.save();
    }
    if (next !== null && (before === undefined || before?.id !== next.id)) this.identify();
  }

  /** An event, checked against the schema; one that does not fit is dropped without a word. */
  track(name: unknown, properties?: unknown): boolean {
    const checked = validate(name, properties ?? {});
    if (checked === null) return false;
    const at = new Date().toISOString();
    if (this.saved.consent === "unknown") {
      if (this.held.length < HELD_MAX) this.held.push({ name: checked.name, properties: checked.properties, at });
      return true;
    }
    this.enqueue(checked.name, checked.properties, at);
    return true;
  }

  private sending(): boolean {
    return this.allowed && this.saved.consent === "granted";
  }

  private distinctId(): string {
    return this.saved.identified ?? this.saved.installId;
  }

  private identify(): void {
    if (!this.sending() || this.account == null || this.saved.identified === this.account.id) return;
    // Links what this install sent before sign-in to the account ($identify with the install's id
    // is PostHog's alias), and keeps the email on the person, never on an event.
    this.queue.push({
      event: "$identify",
      distinct_id: this.account.id,
      properties: { $anon_distinct_id: this.saved.installId, $set: { email: this.account.email }, ...this.common() },
      timestamp: new Date().toISOString(),
    });
    this.saved.identified = this.account.id;
    this.save();
    this.schedule();
  }

  private enqueue(name: EventName, properties: Record<string, string | number | boolean>, at: string): void {
    if (!this.sending() || !covered(name, this.saved.terms)) return;
    this.identify();
    this.queue.push({ event: name, distinct_id: this.distinctId(), properties: { ...properties, ...this.common() }, timestamp: at });
    this.schedule();
  }

  private common(): Record<string, unknown> {
    return { platform: "desktop", $lib: "plural-desktop", $lib_version: this.version, $os: this.platform.os };
  }

  private schedule(): void {
    if (this.timer === null) this.timer = setTimeout(() => void this.flush(), BATCH_MS);
  }

  /** Sends what waits now; quitting calls it so the last events are not lost. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.sending() || this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    try {
      await fetch(`${this.host}/batch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: KEY, batch }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Analytics never gets in the way: a batch that could not go is dropped.
    }
  }

  private load(): Saved {
    const fresh: Saved = { installId: randomUUID(), consent: "unknown", terms: 1, identified: null, firstRunSent: false, heardFrom: null };
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Saved>;
      return {
        installId: typeof data.installId === "string" && data.installId !== "" ? data.installId : fresh.installId,
        consent: data.consent === "granted" || data.consent === "denied" ? data.consent : "unknown",
        terms: typeof data.terms === "number" ? data.terms : 1,
        identified: typeof data.identified === "string" ? data.identified : null,
        firstRunSent: data.firstRunSent === true,
        heardFrom: typeof data.heardFrom === "string" && (HEARD_FROM as readonly string[]).includes(data.heardFrom) ? data.heardFrom : null,
      };
    } catch {
      return fresh;
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved, null, 2));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // The choice still applies until the app quits.
    }
  }
}

/** Whether this build may send at all: never with PLURAL_NO_ANALYTICS=1, and in development only with PLURAL_ANALYTICS_DEV=1. */
export function analyticsAllowed(packaged: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env["PLURAL_NO_ANALYTICS"] === "1") return false;
  return packaged || env["PLURAL_ANALYTICS_DEV"] === "1";
}
