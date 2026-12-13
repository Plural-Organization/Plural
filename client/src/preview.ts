import type { CommandOf, PreviewView } from "./protocol";

export type PreviewSet = CommandOf<"preview.set">;

// The same limits the host checks: an absolute http(s) address, no user name or password.
export const PREVIEW_URL_CHARS = 2048;
export const PREVIEW_TITLE_CHARS = 80;

export type PreviewInput =
  | { ok: true; command: PreviewSet; external: boolean; label: string }
  | { ok: false; reason: "empty" | "long" | "scheme" | "credentials" | "host" | "port" };

// `[::ffff:7f00:1]` is how a URL writes 127.0.0.1 mapped into IPv6.
const LOOPBACK = /^(localhost|.*\.localhost|127(\.\d{1,3}){3}|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|0\.0\.0\.0)$/i;

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.test(hostname.replace(/\.$/, ""));
}

/** What someone typed in the address field: a port (`5173`), `localhost:3000/docs`, or a site
 * (`example.com` reads as https). The host checks it again; this only says why it would refuse. */
export function parsePreviewInput(text: string): PreviewInput {
  const value = text.trim();
  if (value === "") return { ok: false, reason: "empty" };
  if (value.length > PREVIEW_URL_CHARS) return { ok: false, reason: "long" };
  if (/^\d+$/.test(value)) {
    const port = Number(value);
    if (port < 1 || port > 65535) return { ok: false, reason: "port" };
    return { ok: true, command: { type: "preview.set", port, title: `localhost:${port}` }, external: false, label: `localhost:${port}` };
  }
  if (/\s|[\u0000-\u001f\u007f\\]/.test(value)) return { ok: false, reason: "host" };
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  // `javascript:`, `data:` and the like have no `//`; `localhost:3000` is a host and a port.
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value)) return { ok: false, reason: "scheme" };
  const guess = hasScheme ? value : `${/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(value) ? "http" : "https"}://${value}`;
  let url: URL;
  try {
    url = new URL(guess);
  } catch {
    return { ok: false, reason: "host" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "scheme" };
  if (url.username !== "" || url.password !== "" || /^[a-z]+:\/\/[^/?#]*@/i.test(guess)) return { ok: false, reason: "credentials" };
  if (url.hostname === "") return { ok: false, reason: "host" };
  const address = url.toString();
  if (address.length > PREVIEW_URL_CHARS) return { ok: false, reason: "long" };
  if (isLoopbackHost(url.hostname)) {
    if (url.protocol !== "http:") return { ok: false, reason: "scheme" };
    const port = url.port === "" ? 80 : Number(url.port);
    const path = url.pathname + url.search;
    const label = `localhost:${port}${path === "/" ? "" : path}`;
    return { ok: true, command: { type: "preview.set", url: address, title: label.slice(0, PREVIEW_TITLE_CHARS) }, external: false, label };
  }
  return { ok: true, command: { type: "preview.set", url: address, title: url.host.slice(0, PREVIEW_TITLE_CHARS) }, external: true, label: url.host };
}

/** A preview from an older host has a port alone. */
export function normalizePreview(preview: PreviewView | null | undefined): PreviewView | null {
  if (!preview) return null;
  return { ...preview, path: preview.path ?? "/", url: preview.url ?? null, by_agent: preview.by_agent ?? false };
}

/** A site on the internet, which each viewer's browser loads itself. A host names its own server by port,
 * so a `url` on loopback (or one that does not parse) is never loaded as a site on a guest's computer. */
export function externalPreview(preview: PreviewView): boolean {
  if (preview.url === null) return false;
  try {
    return !isLoopbackHost(new URL(preview.url).hostname);
  } catch {
    return false;
  }
}

/** A site loads from its own address for everyone; the host's own server from this computer. */
/** The address as the host's window opens it, or a site's address for anyone. */
export function hostAddress(preview: PreviewView): string {
  return preview.url ?? `http://localhost:${preview.port}${preview.path}`;
}

/** What the address field shows: the site's origin and path, or `localhost:<port>/<path>`. */
export function previewLabel(preview: PreviewView): string {
  if (preview.url !== null) {
    try {
      const url = new URL(preview.url);
      return url.host + (url.pathname === "/" && url.search === "" ? "" : url.pathname + url.search);
    } catch {
      return preview.url;
    }
  }
  return `localhost:${preview.port}${preview.path === "/" ? "" : preview.path}`;
}

/** The input a preview fills the field with when someone edits it. */
export function previewInput(preview: PreviewView | null): string {
  if (preview === null) return "";
  return preview.url ?? (preview.path === "/" ? String(preview.port) : `localhost:${preview.port}${preview.path}`);
}

/** Only http(s) on another origin than the page's own may fill a preview frame. */
export function safeFrameAddress(address: string | null, ownOrigin: string): string {
  if (address === null || address.length > PREVIEW_URL_CHARS) return "about:blank";
  try {
    const url = new URL(address);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "" && url.origin !== ownOrigin) return url.toString();
  } catch {
    // Not an address.
  }
  return "about:blank";
}
