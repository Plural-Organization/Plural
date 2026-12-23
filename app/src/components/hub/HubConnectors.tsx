// Connectors (plan stage 3, ADR 0030): services the organization's agents reach through the hub.
// Keys stay on the hub; a room's agent gets tools, never keys. The organization's are added by its
// owners and admins and turned on per channel; a personal one is its owner's alone.
import { ArrowLeftIcon, CheckIcon, GlobeIcon, HashIcon, KeyRoundIcon, PlugIcon, PlusIcon, ScrollTextIcon, SearchIcon, Trash2Icon, UserIcon, XIcon } from "lucide-react";
import { ListSkeleton } from "../ui/skeleton";
import { Fragment, useCallback, useEffect, useState } from "react";
import type { ChannelConnectors, Connector, ConnectorCallRecord, ConnectorConsent, HubChannel, OrganizationView, OrgMember } from "@plural/client";
import { lang, t } from "~/i18n";
import { CONNECTORS, hostOf, serverName, type Connector as CatalogEntry } from "~/lib/connectors";
import { cn } from "~/lib/utils";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { ConfirmDelete } from "../ConfirmDelete";
import { Switch } from "../details/CrewTab";
import { Mark } from "../details/Mark";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

// Through the hub a connector signs in with a key it keeps; services that sign in with OAuth need
// the hub to hold that sign-in, which comes later. A server someone runs on their own computer is
// not reachable from the hub: its public address goes in as any MCP server.
const READY = CONNECTORS.filter((entry) => entry.install.kind === "open" || entry.install.kind === "token");

// By its host: who may not change a connector is not told the rest of its address.
function catalogOf(connector: Connector): CatalogEntry | undefined {
  const host = hostOf(connector.url);
  return CONNECTORS.find((entry) => hostOf(entry.install.url) === host);
}

function Face({ connector, size = 32 }: { connector: Connector; size?: number }) {
  const known = catalogOf(connector);
  if (known) return <Mark connector={known} size={size} />;
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-[26%] bg-muted text-muted-foreground ring-1 ring-black/5" style={{ width: size, height: size }}>
      <PlugIcon className="size-1/2" />
    </span>
  );
}

function useLoad<T>(load: () => Promise<T>): { data: T | null; problem: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, [nonce]);
  useEffect(() => {
    let live = true;
    run().then(
      (value) => live && (setData(value), setProblem(null)),
      (error: unknown) => live && setProblem(reason(error)),
    );
    return () => {
      live = false;
    };
  }, [run]);
  return { data, problem, reload: () => setNonce((n) => n + 1) };
}

/** Adds one: a ready-made service, or any MCP server at an address. */
function AddConnector({ organization, personal, taken, onAdded, onBack }: { organization: string; personal: boolean; taken: string[]; onAdded: () => void; onBack: () => void }) {
  const [picked, setPicked] = useState<CatalogEntry | "custom" | null>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (entry: CatalogEntry | "custom") => {
    setPicked(entry);
    setTitle(entry === "custom" ? "" : entry.name);
    setUrl(entry === "custom" ? "" : entry.install.url);
    setToken("");
    setProblem(null);
  };
  const tokenInstall = picked !== null && picked !== "custom" && picked.install.kind === "token" ? picked.install : null;
  const needsToken = tokenInstall !== null;
  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      let name = serverName(picked !== null && picked !== "custom" ? picked.id : title);
      for (let n = 2; taken.includes(name); n++) name = `${serverName(title).slice(0, 29)}-${n}`;
      await hub().addConnector(organization, { name, title: title.trim(), url: url.trim(), token: token.trim() || undefined, personal });
      onAdded();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  if (picked === null) {
    return (
      <div className="flex flex-col gap-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon className="size-3.5" /> {t("Back")}
        </button>
        <ul className="grid grid-cols-2 gap-1.5">
          {READY.map((entry) => (
            <li key={entry.id}>
              <button type="button" onClick={() => pick(entry)} className="flex w-full items-center gap-2.5 rounded-lg border p-2 text-start hover:bg-muted">
                <Mark connector={entry} size={28} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{entry.name}</span>
                  <span className="block truncate text-2xs text-muted-foreground">{t(entry.about)}</span>
                </span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => pick("custom")} className="flex w-full items-center gap-2.5 rounded-lg border border-dashed p-2 text-start hover:bg-muted">
              <span className="inline-flex size-7 items-center justify-center rounded-[26%] bg-muted">
                <GlobeIcon className="size-4 text-muted-foreground" />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{t("Any MCP server")}</span>
                <span className="block truncate text-2xs text-muted-foreground">{t("By its address")}</span>
              </span>
            </button>
          </li>
        </ul>
        <p className="text-2xs text-muted-foreground">{t("Services that sign in through the browser (Linear, Notion, Jira) come once the hub can hold that sign-in.")}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={() => setPicked(null)} className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-3.5" /> {t("Back")}
      </button>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t("Name")}
        <Input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} placeholder="GitHub" />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t("Address")}
        <Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/mcp" disabled={picked !== "custom"} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {tokenInstall ? tokenInstall.tokenLabel : t("Key (optional)")}
        <Input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder={tokenInstall?.where ?? ""} />
        <span className="flex items-center gap-1 font-normal text-muted-foreground">
          <KeyRoundIcon className="size-3" /> {t("Kept on the hub. Agents use it without seeing it; nobody sees it again.")}
        </span>
      </label>
      {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
      <Button className="self-end" disabled={busy || !title.trim() || !/^https?:\/\/\S+$/.test(url.trim()) || hostOf(url.trim()) === null || (needsToken && !token.trim())} onClick={() => void add()}>
        {busy ? <Spinner size="sm" /> : <PlusIcon />} {t("Add")}
      </Button>
    </div>
  );
}

function Row({ connector, extra, onRemove }: { connector: Connector; extra?: React.ReactNode; onRemove?: () => void }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <Face connector={connector} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{connector.title}</p>
        <p className="truncate text-2xs text-muted-foreground">
          {hostOf(connector.url) ?? connector.url}
          {connector.has_token ? ` · ${t("with a key")}` : ""}
        </p>
      </div>
      {extra}
      {onRemove ? (
        <Button size="icon-sm" variant="ghost" title={t("Remove")} aria-label={t("Remove")} onClick={onRemove}>
          <Trash2Icon />
        </Button>
      ) : null}
    </li>
  );
}

/** Says which of a connector's tools a search of the context asks too (ADR 0036). The hub never
 * guesses it: a tool that looks like a search may cost money or write something. */
function SearchSetting({ connector, onSaved }: { connector: Connector; onSaved: () => void }) {
  const [tool, setTool] = useState(connector.search?.tool ?? "");
  const [argument, setArgument] = useState(connector.search?.argument ?? "query");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (search: { tool: string; argument: string } | null) => {
    setBusy(true);
    setProblem(null);
    try {
      await hub().setConnectorSearch(connector.id, search);
      onSaved();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 pb-3 ps-11">
      <p className="text-2xs text-muted-foreground">{t("Name the tool of this service that finds things by a question. A search of the team's context will ask it too, in the channels that turned this connector on.")}</p>
      <div className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-2xs font-medium">
          {t("Search tool")}
          <Input value={tool} maxLength={128} onChange={(event) => setTool(event.target.value)} placeholder="search" />
        </label>
        <label className="flex w-28 flex-col gap-1 text-2xs font-medium">
          {t("Its argument for the question")}
          <Input value={argument} maxLength={64} onChange={(event) => setArgument(event.target.value)} placeholder="query" />
        </label>
        <Button size="sm" disabled={busy || !tool.trim() || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(argument.trim())} onClick={() => void save({ tool: tool.trim(), argument: argument.trim() })}>
          {busy ? <Spinner size="sm" /> : <CheckIcon />} {t("Save")}
        </Button>
        {connector.search ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>
            {t("Do not search it")}
          </Button>
        ) : null}
      </div>
      {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
    </li>
  );
}

type Tab = "organization" | "mine" | "log";

/** The organization's connectors, this person's own, and the call log for admins. */
export function ConnectorsDialog({ view, members, onClose }: { view: OrganizationView; members: OrgMember[]; onClose: () => void }) {
  const admin = view.me.role === "owner" || view.me.role === "admin";
  const organization = view.organization.id;
  const [tab, setTab] = useState<Tab>("organization");
  const [adding, setAdding] = useState(false);
  const [searching, setSearching] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Connector | null>(null);
  const list = useLoad(() => hub().connectors(organization));
  const log = useLoad<ConnectorCallRecord[]>(() => (admin ? hub().connectorCalls(organization).then((page) => [...page.items]) : Promise.resolve([])));
  const all = list.data?.items ?? [];
  const shown = all.filter((connector) => (tab === "mine" ? connector.owner_account_id === view.me.account_id : connector.owner_account_id == null));
  const name = (account: string) => members.find((member) => member.account_id === account)?.name ?? account;
  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "organization", label: t("Organization"), icon: <PlugIcon /> },
    { id: "mine", label: t("Mine"), icon: <UserIcon /> },
    ...(admin ? [{ id: "log" as const, label: t("Call log"), icon: <ScrollTextIcon /> }] : []),
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Connectors")}</DialogTitle>
          <DialogDescription>
            {tab === "mine"
              ? t("Your own accounts. An agent uses one only for what you asked it, and asks you first in each room; everyone in the room sees what it returns.")
              : tab === "log"
                ? t("Every call an agent made through a connector: which, who, from which room, when. What went in and out is not kept.")
                : t("Services every channel can turn on for its agents. Keys stay on the hub: agents get the tools, never the keys.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-72 flex-col gap-3">
          {adding ? null : (
            <div role="tablist" className="flex gap-1 rounded-lg bg-muted p-0.5">
              {tabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-xs font-medium text-muted-foreground [&_svg]:size-3.5", tab === item.id && "bg-background text-foreground shadow-sm")}
                >
                  {item.icon} {item.label}
                </button>
              ))}
            </div>
          )}
          {adding ? (
            <AddConnector
              organization={organization}
              personal={tab === "mine"}
              taken={all.filter((c) => (tab === "mine" ? c.owner_account_id === view.me.account_id : c.owner_account_id == null)).map((c) => c.name)}
              onAdded={() => {
                setAdding(false);
                list.reload();
              }}
              onBack={() => setAdding(false)}
            />
          ) : tab === "log" ? (
            <ul className="divide-y text-xs">
              {(log.data ?? []).map((record) => (
                <li key={record.id} className="flex items-center gap-2 py-1.5">
                  {record.ok ? <CheckIcon className="size-3.5 text-success-foreground" /> : <XIcon className="size-3.5 text-destructive-foreground" />}
                  <span className="font-mono">
                    {record.connector}/{record.tool}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {name(record.on_behalf ?? record.account_id)} · {record.room_id ?? t("Plural in the chat")}
                  </span>
                  <time className="shrink-0 tabular-nums text-muted-foreground">{new Date(record.at).toLocaleString(lang())}</time>
                </li>
              ))}
              {log.data !== null && log.data.length === 0 ? <li className="py-6 text-center text-muted-foreground">{t("No calls yet")}</li> : null}
            </ul>
          ) : (
            <>
              {list.data === null && list.problem === null ? <ListSkeleton rows={3} /> : null}
              <ul className="divide-y">
                {shown.map((connector) => {
                  const may = tab === "mine" || admin;
                  // A search never asks a personal connector, so only the organization's say so.
                  const searchable = tab === "organization";
                  return (
                    <Fragment key={connector.id}>
                      <Row
                        connector={connector}
                        extra={
                          searchable && (may || connector.search) ? (
                            <Button
                              size="xs"
                              variant={connector.search ? "outline" : "ghost"}
                              disabled={!may}
                              aria-expanded={searching === connector.id}
                              title={connector.search ? t("A search of the context asks it: {tool}", { tool: connector.search.tool }) : t("A search of the context does not ask it")}
                              onClick={() => setSearching(searching === connector.id ? null : connector.id)}
                            >
                              <SearchIcon /> {connector.search ? t("In search") : t("Add to search")}
                            </Button>
                          ) : undefined
                        }
                        onRemove={may ? () => setRemoving(connector) : undefined}
                      />
                      {searchable && may && searching === connector.id ? (
                        <SearchSetting
                          connector={connector}
                          onSaved={() => {
                            setSearching(null);
                            list.reload();
                          }}
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
              </ul>
              {list.data !== null && shown.length === 0 ? (
                <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">{tab === "mine" ? t("You have not connected your own accounts") : t("The organization has no connectors yet")}</p>
              ) : null}
              {tab === "mine" || admin ? (
                <Button variant="outline" className="self-start" onClick={() => setAdding(true)}>
                  <PlusIcon /> {tab === "mine" ? t("Connect my account") : t("Add a connector")}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">{t("Owners and admins add the organization's connectors.")}</p>
              )}
            </>
          )}
          {list.problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{list.problem}</p> : null}
        </DialogPanel>
        <ConfirmDelete
          open={removing !== null}
          title={t("Remove {name}?", { name: removing?.title ?? "" })}
          description={`${removing?.owner_account_id == null ? t("The channels that use it lose its tools.") : t("Agents can no longer use it for you.")}${removing?.has_token ? ` ${t("Its key is deleted from the hub.")}` : ""}`}
          action={t("Remove")}
          onConfirm={async () => {
            if (removing) await hub().removeConnector(removing.id);
            list.reload();
          }}
          onClose={() => setRemoving(null)}
        />
        <DialogFooter>
          <Button data-dialog-close variant="ghost" onClick={onClose}>
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Which of the organization's connectors this channel's rooms get. */
export function ChannelConnectorsDialog({ channel, organization, may, onManage, onClose }: { channel: HubChannel; organization: string; may: boolean; onManage: () => void; onClose: () => void }) {
  const list = useLoad(() => hub().connectors(organization));
  const [on, setOn] = useState<ChannelConnectors | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    hub().channelConnectors(channel.id).then(setOn, (error: unknown) => setProblem(reason(error)));
  }, [channel.id]);
  const theirs = (list.data?.items ?? []).filter((connector) => connector.owner_account_id == null);
  const flip = async (connector: Connector, next: boolean) => {
    setBusy(connector.id);
    setProblem(null);
    try {
      setOn(next ? await hub().turnOnConnector(channel.id, connector.id) : await hub().turnOffConnector(channel.id, connector.id));
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-1.5">
            <HashIcon className="size-4 text-muted-foreground" /> {channel.name} · {t("Connectors")}
          </DialogTitle>
          <DialogDescription>{t("Sessions in this channel get the tools of what is on here. Their agents call them through the hub, with no keys on anyone's computer.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-2">
          {list.data === null || on === null ? <ListSkeleton rows={3} /> : null}
          <ul className="divide-y">
            {theirs.map((connector) => {
              const enabled = on?.connectors.includes(connector.id) ?? false;
              return <Row key={connector.id} connector={connector} extra={busy === connector.id ? <Spinner size="sm" /> : <Switch on={enabled} disabled={!may || on === null} label={connector.title} onChange={(next) => void flip(connector, next)} />} />;
            })}
          </ul>
          {list.data !== null && theirs.length === 0 ? <p className="py-3 text-sm text-muted-foreground">{t("The organization has no connectors yet")}</p> : null}
          {!may ? <p className="text-xs text-muted-foreground">{t("The channel's creator and admins turn connectors on.")}</p> : null}
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" className="me-auto" onClick={onManage}>
            <PlugIcon /> {t("All connectors")}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** A room asks to use this person's own connector: the first time in each room, they decide. */
export function ConsentAsk({ consent, onDone }: { consent: ConnectorConsent; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const answer = async (allow: boolean) => {
    setBusy(true);
    try {
      await (allow ? hub().allowConnector(consent.id) : hub().declineConnector(consent.id));
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className="mx-2 mb-2 rounded-lg border border-sidebar-border bg-sidebar-accent/60 p-2.5 text-xs">
      <p className="text-sidebar-foreground">
        {t("The agent in “{room}” wants to use your {connector} for what you asked. Everyone in the room will see what it returns.", { room: consent.room_title ?? consent.room_id, connector: consent.connector })}
      </p>
      <div className="mt-2 flex gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => void answer(true)}>
          <CheckIcon /> {t("Allow it")}
        </Button>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => void answer(false)}>
          {t("Not here")}
        </Button>
      </div>
    </div>
  );
}
