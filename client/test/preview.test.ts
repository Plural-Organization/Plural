import { describe, expect, test } from "vitest";
import { externalPreview, hostAddress, normalizePreview, parsePreviewInput, previewLabel, reduce, emptyState, safeFrameAddress, type EventRecord, type PreviewView } from "../src";

describe("the preview address field", () => {
  test("a port, a localhost address and a site", () => {
    expect(parsePreviewInput("5173")).toEqual({ ok: true, command: { type: "preview.set", port: 5173, title: "localhost:5173" }, external: false, label: "localhost:5173" });
    const local = parsePreviewInput("localhost:3000/docs?x=1");
    expect(local).toMatchObject({ ok: true, external: false, label: "localhost:3000/docs?x=1", command: { url: "http://localhost:3000/docs?x=1" } });
    expect(parsePreviewInput("http://127.0.0.1:8080")).toMatchObject({ ok: true, external: false, label: "localhost:8080" });
    const site = parsePreviewInput("example.com/pricing");
    expect(site).toMatchObject({ ok: true, external: true, label: "example.com", command: { url: "https://example.com/pricing", title: "example.com" } });
    expect(parsePreviewInput("http://example.com")).toMatchObject({ ok: true, external: true });
  });

  test("what the host would refuse is refused here first", () => {
    expect(parsePreviewInput("")).toEqual({ ok: false, reason: "empty" });
    expect(parsePreviewInput("70000")).toEqual({ ok: false, reason: "port" });
    expect(parsePreviewInput("javascript:alert(1)")).toEqual({ ok: false, reason: "scheme" });
    expect(parsePreviewInput("data:text/html,hi")).toEqual({ ok: false, reason: "scheme" });
    expect(parsePreviewInput("file:///etc/passwd")).toEqual({ ok: false, reason: "scheme" });
    expect(parsePreviewInput("ftp://example.com")).toEqual({ ok: false, reason: "scheme" });
    expect(parsePreviewInput("https://localhost:3000")).toEqual({ ok: false, reason: "scheme" });
    expect(parsePreviewInput("https://user:pw@example.com")).toEqual({ ok: false, reason: "credentials" });
    expect(parsePreviewInput("https://user@example.com")).toEqual({ ok: false, reason: "credentials" });
    expect(parsePreviewInput(`https://example.com/${"a".repeat(2048)}`)).toEqual({ ok: false, reason: "long" });
    expect(parsePreviewInput("exa mple.com")).toEqual({ ok: false, reason: "host" });
  });
});

describe("a shared preview", () => {
  const site: PreviewView = { id: "pv_2", port: null, path: "/", url: "https://example.com/a?b=1", title: "Example", by_agent: true };
  const local: PreviewView = { id: "pv_1", port: 3000, path: "/docs", url: null, title: "Docs", by_agent: false };

  test("shows its origin and opens from its address", () => {
    expect(previewLabel(site)).toBe("example.com/a?b=1");
    expect(hostAddress(site)).toBe("https://example.com/a?b=1");
    expect(previewLabel(local)).toBe("localhost:3000/docs");
    expect(hostAddress(local)).toBe("http://localhost:3000/docs");
  });

  test("one from an older host, with a port alone, gets the defaults", () => {
    const old = { id: "pv_0", port: 4000, title: "Old" } as unknown as PreviewView;
    expect(normalizePreview(old)).toEqual({ id: "pv_0", port: 4000, title: "Old", path: "/", url: null, by_agent: false });
    const record = { seq: 1, id: "e_1", ts: "2026-01-01T00:00:00Z", actor_id: null, event: { type: "preview.changed", preview: old } } as unknown as EventRecord;
    expect(reduce(emptyState(), record).preview).toMatchObject({ port: 4000, path: "/", url: null });
  });

  test("a frame takes http(s) on another origin only", () => {
    expect(safeFrameAddress("https://example.com/", "file://")).toBe("https://example.com/");
    expect(safeFrameAddress("javascript:alert(1)", "file://")).toBe("about:blank");
    expect(safeFrameAddress("http://localhost:5173/x", "http://localhost:5173")).toBe("about:blank");
    expect(safeFrameAddress("https://a:b@example.com/", "file://")).toBe("about:blank");
    expect(safeFrameAddress(null, "file://")).toBe("about:blank");
  });
});

describe("a site the host sends", () => {
  const view = (url: string | null): PreviewView => ({ id: "p", port: url === null ? 5173 : null, path: "/", title: "x", url, by_agent: false });

  test("loads on each viewer's computer only when it is on the internet", () => {
    expect(externalPreview(view("https://example.com/docs"))).toBe(true);
    expect(externalPreview(view(null))).toBe(false);
    // A guest's own computer is never framed as the host's site.
    for (const url of ["http://localhost:8080/", "http://app.localhost/", "http://127.0.0.1:3000", "http://127.9.9.9", "http://2130706433/", "http://[::1]:5000/", "http://[::ffff:127.0.0.1]:3000/", "http://0.0.0.0/", "not a url"]) {
      expect(externalPreview(view(url))).toBe(false);
    }
  });
});
