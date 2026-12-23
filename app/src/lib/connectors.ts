// Ready-made MCP connectors, each checked to answer at its address. Plural's MCP client speaks
// stdio and HTTP with fixed headers, so servers that sign in with OAuth go through mcp-remote,
// which opens the browser to sign in and then relays over stdio.
import { trimChar, type Command } from "@plural/client";
import {
  siAtlassian,
  siCloudflare,
  siFigma,
  siGithub,
  siGmail,
  siGoogledrive,
  siHuggingface,
  siLinear,
  siNotion,
  siPaypal,
  siSentry,
  siStripe,
  siSupabase,
  siTelegram,
  siUpstash,
  siVercel,
  siZapier,
  type SimpleIcon,
} from "simple-icons";

export type Install =
  /** No sign-in: the session talks to the address directly. */
  | { kind: "open"; url: string }
  /** Signs in with the service's own account in the browser, through mcp-remote. */
  | { kind: "oauth"; url: string }
  /** A token the person pastes, sent as a bearer header. */
  | { kind: "token"; url: string; tokenLabel: string; where: string }
  /** A server the person runs themselves: they give its address, `url` being the usual one, and its token. */
  | { kind: "own"; url: string; tokenLabel: string; where: string };

export interface Connector {
  id: string;
  name: string;
  about: string;
  category: "Code" | "Docs & search" | "Work" | "Google" | "Media" | "Data" | "Payments";
  /** A Simple Icons mark, or a lettered tile in `colour`. */
  icon: SimpleIcon | null;
  colour: string;
  install: Install;
  note?: string;
}

export const CONNECTORS: Connector[] = [
  { id: "context7", name: "Context7", about: "Up-to-date docs and code examples for any library", category: "Docs & search", icon: siUpstash, colour: "#00E9A3", install: { kind: "open", url: "https://mcp.context7.com/mcp" } },
  { id: "higgsfield", name: "Higgsfield", about: "Generate images and video with Higgsfield models", category: "Media", icon: null, colour: "#c8ff3d", install: { kind: "oauth", url: "https://mcp.higgsfield.ai/mcp" } },
  { id: "github", name: "GitHub", about: "Issues, pull requests, code search and Actions", category: "Code", icon: siGithub, colour: "#181717", install: { kind: "token", url: "https://api.githubcopilot.com/mcp/", tokenLabel: "GitHub token", where: "github.com/settings/tokens" } },
  { id: "linear", name: "Linear", about: "Read and update issues, projects and cycles", category: "Work", icon: siLinear, colour: "#5E6AD2", install: { kind: "oauth", url: "https://mcp.linear.app/mcp" } },
  { id: "notion", name: "Notion", about: "Search and edit pages and databases", category: "Work", icon: siNotion, colour: "#000000", install: { kind: "oauth", url: "https://mcp.notion.com/mcp" } },
  { id: "atlassian", name: "Jira & Confluence", about: "Atlassian issues and pages", category: "Work", icon: siAtlassian, colour: "#0052CC", install: { kind: "oauth", url: "https://mcp.atlassian.com/v1/sse" } },
  { id: "gmail", name: "Gmail", about: "Read, search and draft email", category: "Google", icon: siGmail, colour: "#EA4335", install: { kind: "oauth", url: "https://gmailmcp.googleapis.com/mcp/v1" }, note: "Google asks for your own OAuth client from Google Cloud." },
  { id: "drive", name: "Google Drive", about: "Find and read files in Drive", category: "Google", icon: siGoogledrive, colour: "#4285F4", install: { kind: "oauth", url: "https://drivemcp.googleapis.com/mcp/v1" }, note: "Google asks for your own OAuth client from Google Cloud." },
  { id: "figma", name: "Figma", about: "Design context, variables and screenshots", category: "Media", icon: siFigma, colour: "#F24E1E", install: { kind: "oauth", url: "https://mcp.figma.com/mcp" } },
  { id: "sentry", name: "Sentry", about: "Errors, traces and releases", category: "Code", icon: siSentry, colour: "#362D59", install: { kind: "oauth", url: "https://mcp.sentry.dev/mcp" } },
  { id: "vercel", name: "Vercel", about: "Deployments, logs and projects", category: "Code", icon: siVercel, colour: "#000000", install: { kind: "oauth", url: "https://mcp.vercel.com" } },
  { id: "supabase", name: "Supabase", about: "Databases, tables, SQL and edge functions", category: "Data", icon: siSupabase, colour: "#3FCF8E", install: { kind: "oauth", url: "https://mcp.supabase.com/mcp" } },
  { id: "cloudflare", name: "Cloudflare docs", about: "Search Cloudflare's documentation", category: "Docs & search", icon: siCloudflare, colour: "#F38020", install: { kind: "open", url: "https://docs.mcp.cloudflare.com/mcp" } },
  { id: "huggingface", name: "Hugging Face", about: "Models, datasets, Spaces and papers", category: "Docs & search", icon: siHuggingface, colour: "#FFD21E", install: { kind: "open", url: "https://huggingface.co/mcp" } },
  { id: "deepwiki", name: "DeepWiki", about: "Ask questions about any public GitHub repo", category: "Docs & search", icon: null, colour: "#1d4ed8", install: { kind: "open", url: "https://mcp.deepwiki.com/mcp" } },
  { id: "exa", name: "Exa", about: "Web search built for agents", category: "Docs & search", icon: null, colour: "#1f40ed", install: { kind: "open", url: "https://mcp.exa.ai/mcp" } },
  { id: "stripe", name: "Stripe", about: "Customers, payments and the Stripe docs", category: "Payments", icon: siStripe, colour: "#635BFF", install: { kind: "oauth", url: "https://mcp.stripe.com" } },
  { id: "paypal", name: "PayPal", about: "Invoices, orders and transactions", category: "Payments", icon: siPaypal, colour: "#002991", install: { kind: "oauth", url: "https://mcp.paypal.com/mcp" } },
  { id: "telegram", name: "Telegram", about: "Read chats and send messages as your own account", category: "Work", icon: siTelegram, colour: "#26A5E4", install: { kind: "own", url: "http://127.0.0.1:8765/mcp", tokenLabel: "Server token", where: "your server's settings" }, note: "Telegram has no MCP server of its own: this connects one you run." },
  { id: "zapier", name: "Zapier", about: "Thousands of apps through your Zaps", category: "Work", icon: siZapier, colour: "#FF4F00", install: { kind: "oauth", url: "https://mcp.zapier.com/api/mcp/mcp" } },
];

/** The host of a web address; null for one no browser can read. */
export function hostOf(address: string): string | null {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) ? url.host : null;
  } catch {
    return null;
  }
}

/** MCP names allow letters, digits, dash and underscore, up to 32 characters. */
export function serverName(raw: string): string {
  return trimChar(raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"), "-").slice(0, 32) || "server";
}

/** `url` is the address the person gave for a server of their own. */
export function addCommand(name: string, install: Install, token?: string, url?: string): Command {
  switch (install.kind) {
    case "open":
      return { type: "mcp.add", name: serverName(name), url: install.url, scope: "project" };
    case "oauth":
      return { type: "mcp.add", name: serverName(name), command: "npx", args: ["-y", "mcp-remote", install.url], scope: "project" };
    // A token is not written into the project, whose files are committed and sent to others: these serve every session.
    case "token":
      return { type: "mcp.add", name: serverName(name), url: install.url, headers: { Authorization: `Bearer ${token ?? ""}` }, scope: "global" };
    case "own":
      return { type: "mcp.add", name: serverName(name), url: url || install.url, headers: { Authorization: `Bearer ${token ?? ""}` }, scope: "global" };
  }
}

/** A server from the official MCP registry, reduced to what the store shows and installs. */
export interface RegistryServer {
  name: string;
  title: string;
  description: string;
  website: string | null;
  icon: string | null;
  command: Command | null;
  how: string;
}

interface RawServer {
  server: {
    name: string;
    title?: string;
    description?: string;
    websiteUrl?: string;
    icons?: { src: string }[];
    remotes?: { type: string; url: string; headers?: { name: string; isRequired?: boolean }[] }[];
    packages?: { registryType: string; identifier: string; environmentVariables?: { name: string; isRequired?: boolean }[] }[];
  };
}

export function fromRegistry(raw: RawServer): RegistryServer {
  const server = raw.server;
  const short = server.title ?? server.name.split("/").pop() ?? server.name;
  const name = serverName(short);
  const remote = server.remotes?.find((item) => item.type === "streamable-http" || item.type === "sse");
  const npm = server.packages?.find((item) => item.registryType === "npm");
  const pypi = server.packages?.find((item) => item.registryType === "pypi");
  let command: Command | null = null;
  let how = "Needs setting up by hand";
  if (remote && !(remote.headers ?? []).some((header) => header.isRequired)) {
    command = { type: "mcp.add", name, command: "npx", args: ["-y", "mcp-remote", remote.url], scope: "project" };
    how = "Remote · signs in if it needs to";
  } else if (npm && !(npm.environmentVariables ?? []).some((variable) => variable.isRequired)) {
    command = { type: "mcp.add", name, command: "npx", args: ["-y", npm.identifier], scope: "project" };
    how = `npm · ${npm.identifier}`;
  } else if (pypi && !(pypi.environmentVariables ?? []).some((variable) => variable.isRequired)) {
    command = { type: "mcp.add", name, command: "uvx", args: [pypi.identifier], scope: "project" };
    how = `PyPI · ${pypi.identifier}`;
  } else if (remote || npm || pypi) {
    how = "Needs a key: add it by hand under MCP";
  }
  return { name: server.name, title: short, description: server.description ?? "", website: server.websiteUrl ?? null, icon: server.icons?.[0]?.src ?? null, command, how };
}
