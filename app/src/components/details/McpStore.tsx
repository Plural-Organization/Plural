// The MCP store: ready-made connectors with their marks, and every server in the official MCP
// registry. Adding one gives this session's agent its tools; OAuth ones sign in in the browser.
import { SearchField, Tabs, type Key } from "@heroui/react";
import type { Command, McpServerView } from "@plural/client";
import { CheckIcon, ExternalLinkIcon, KeyRoundIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { addCommand, CONNECTORS, fromRegistry, serverName, type Connector, type Install, type RegistryServer } from "~/lib/connectors";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Mark } from "./Mark";

const HOW: Record<Install["kind"], string> = {
  open: "No sign-in",
  oauth: "Signs in with your account",
  token: "Needs a token",
  own: "Your own server and its token",
};
const ADDRESS = /^https?:\/\/\S+$/;
const FIELD = "h-8 min-w-0 flex-1 rounded-lg bg-background px-2.5 font-mono text-xs outline-none ring-1 ring-foreground/10 focus-visible:ring-2 focus-visible:ring-primary";

function needsToken(install: Install): install is Extract<Install, { kind: "token" | "own" }> {
  return install.kind === "token" || install.kind === "own";
}

const CATEGORIES = ["All", "Code", "Docs & search", "Work", "Google", "Media", "Data", "Payments"] as const;

export function McpStore({ open, onOpenChange, servers, send }: { open: boolean; onOpenChange: (open: boolean) => void; servers: McpServerView[]; send: (command: Command) => void }) {
  const [tab, setTab] = useState<"featured" | "registry">("featured");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("All");
  const [asking, setAsking] = useState<Connector | null>(null);
  const [token, setToken] = useState("");
  const [address, setAddress] = useState("");
  const installed = new Set(servers.map((server) => server.name));

  const add = (command: Command) => {
    send(command);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="flex h-[min(44rem,calc(100dvh-4rem))] max-w-3xl flex-col">
        <DialogHeader>
          <DialogTitle>{t("MCP store")}</DialogTitle>
          <DialogDescription>{t("Give the agent tools from the apps you use. They run on this computer, in the sessions of this project.")}</DialogDescription>
        </DialogHeader>
        <div className="hero flex min-h-0 flex-1 flex-col gap-4 px-6 pb-6">
          <Tabs selectedKey={tab} onSelectionChange={(key: Key) => setTab(String(key) as typeof tab)}>
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("What to show")} className="w-full">
                <Tabs.Tab id="featured" className="flex-1">
                  {t("Connectors")}
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="registry" className="flex-1">
                  {t("All servers")}
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>

          {tab === "featured" ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {CATEGORIES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setCategory(item)}
                    className={cn("rounded-full px-3 py-1 text-xs transition", category === item ? "bg-foreground text-background" : "bg-foreground/[0.06] text-muted-foreground hover:text-foreground")}
                  >
                    {t(item)}
                  </button>
                ))}
              </div>
              <div className="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2 overflow-y-auto pe-1">
                {CONNECTORS.filter((item) => category === "All" || item.category === category).map((connector) => {
                  const done = installed.has(serverName(connector.name));
                  return (
                    <div key={connector.id} className="flex min-w-0 items-start gap-3 rounded-xl bg-foreground/[0.03] p-3 ring-1 ring-foreground/8">
                      <Mark connector={connector} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{connector.name}</p>
                        <p className="line-clamp-2 text-2xs text-muted-foreground">{t(connector.about)}</p>
                        <p className="mt-1 text-3xs text-muted-foreground">
                          {t(HOW[connector.install.kind])}
                          {connector.note ? ` · ${t(connector.note)}` : ""}
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant={done ? "outline" : "default"}
                        disabled={done}
                        onClick={() => (needsToken(connector.install) ? (setAsking(connector), setToken(""), setAddress(connector.install.url)) : add(addCommand(connector.name, connector.install)))}
                      >
                        {done ? <CheckIcon /> : <PlusIcon />} {done ? t("Already added") : t("Add")}
                      </Button>
                    </div>
                  );
                })}
              </div>
              {asking !== null && needsToken(asking.install) ? (
                <form
                  className="flex flex-wrap items-center gap-2 rounded-xl bg-foreground/[0.04] p-2.5 ring-1 ring-foreground/8"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const own = asking.install.kind === "own";
                    if (!token.trim() || (own && !ADDRESS.test(address.trim()))) return;
                    add(addCommand(asking.name, asking.install, token.trim(), own ? address.trim() : undefined));
                    setAsking(null);
                  }}
                >
                  <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" />
                  {asking.install.kind === "own" ? (
                    <input aria-label={t("Server address")} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://example.com/mcp" className={cn(FIELD, "basis-56")} />
                  ) : null}
                  <input autoFocus type="password" aria-label={t(asking.install.tokenLabel)} value={token} onChange={(event) => setToken(event.target.value)} placeholder={t("{token} from {place}", { token: t(asking.install.tokenLabel), place: t(asking.install.where) })} className={cn(FIELD, "basis-56")} />
                  <Button size="sm" type="submit">
                    {t("Add {name}", { name: asking.name })}
                  </Button>
                  <p className="basis-full text-2xs text-muted-foreground">{t("The key is kept on this computer and not in the project, so every session here gets this server.")}</p>
                </form>
              ) : null}
            </>
          ) : (
            <Registry installed={installed} add={add} />
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function Registry({ installed, add }: { installed: Set<string>; add: (command: Command) => void }) {
  const [query, setQuery] = useState("");
  const [list, setList] = useState<RegistryServer[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The search the list is about: an answer to an earlier one comes too late to be shown.
  const asked = useRef("");
  const load = async (search: string, after: string | null) => {
    setLoading(true);
    setProblem(null);
    try {
      const page = await shell().mcpRegistry(search, after);
      if (asked.current !== search) return;
      const servers = (page.servers as Parameters<typeof fromRegistry>[0][]).map(fromRegistry);
      setList((current) => {
        const merged = after ? [...current, ...servers] : servers;
        return merged.filter((item, index) => merged.findIndex((other) => other.name === item.name) === index);
      });
      setCursor(page.metadata?.nextCursor ?? null);
    } catch (error) {
      if (asked.current === search) setProblem(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error));
    } finally {
      if (asked.current === search) setLoading(false);
    }
  };

  useEffect(() => {
    asked.current = query;
    const timer = setTimeout(() => void load(query, null), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const shown = useMemo(() => list, [list]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SearchField aria-label={t("Search the official MCP registry")} value={query} onChange={setQuery}>
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder={t("Search the official MCP registry")} />
          <SearchField.ClearButton aria-label={t("Clear search")} />
        </SearchField.Group>
      </SearchField>
      {problem ? <p className="text-xs text-destructive-foreground">{problem}</p> : null}
      <div className="min-h-0 flex-1 overflow-y-auto pe-1">
        {shown.map((server) => {
          const done = server.command?.type === "mcp.add" && installed.has(server.command.name);
          return (
            <div key={server.name} className="flex items-start gap-3 border-b border-foreground/6 py-2.5 last:border-0">
              {server.icon ? (
                <img src={server.icon} alt="" className="size-9 shrink-0 rounded-[26%] bg-white object-contain p-1 ring-1 ring-black/5" />
              ) : (
                <span className="flex size-9 shrink-0 items-center justify-center rounded-[26%] bg-foreground/[0.07] font-display text-sm font-bold">{server.title.slice(0, 1).toUpperCase()}</span>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                  {server.title}
                  {server.website ? (
                    <button type="button" onClick={() => void shell().openUrl(server.website!)} className="text-muted-foreground hover:text-foreground" title={server.website}>
                      <ExternalLinkIcon className="size-3" />
                    </button>
                  ) : null}
                </p>
                <p className="line-clamp-2 text-2xs text-muted-foreground">{server.description}</p>
                <p className="mt-0.5 truncate font-mono text-3xs text-muted-foreground">{t(server.how)}</p>
              </div>
              <Button size="xs" variant={done ? "outline" : "default"} disabled={server.command === null || done} onClick={() => server.command && add(server.command)}>
                {done ? <CheckIcon /> : <PlusIcon />} {done ? t("Already added") : t("Add")}
              </Button>
            </div>
          );
        })}
        {loading ? (
          <div className="flex justify-center py-4">
            <Spinner size="sm" tone="muted" />
          </div>
        ) : cursor ? (
          <Button size="sm" variant="ghost-muted" className="mx-auto my-3 flex" onClick={() => void load(query, cursor)}>
            {t("Show more")}
          </Button>
        ) : null}
        {!loading && shown.length === 0 && !problem ? <p className="py-6 text-center text-sm text-muted-foreground">{t("Nothing found.")}</p> : null}
      </div>
    </div>
  );
}
