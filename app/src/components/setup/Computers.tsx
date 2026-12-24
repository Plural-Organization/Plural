// Controlling computers from a browser (ADR 0020): set remote access up on the computer this page runs on, pair this
// browser with another computer, and work on a paired one. Everything that widens access is confirmed in a dialog of the
// computer itself, so this page says to look for one while it waits.
import { connectComputer, ForeignRelay, pairingFragment, parseLink, parsePairing, RemoteError, DaemonError, daemonMessage, type Computer, type JoinLink, type PairedComputer, type Pairing, type RemoteStatus, type SavedSession, type StartedRoom } from "@plural/client";
import { MonitorIcon, ShareIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { lang, t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { HOSTED_APP, webLink } from "~/lib/joinLink";
import { agoPhrase, daemon, shell } from "~/platform";
import { deviceFingerprint, deviceKey, deviceName, forgetComputer, forgetPairing, pairedComputers, pendingPairing, rememberComputer } from "~/shell/computers";
import type { Setup } from "~/state/setup";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { CopyBox } from "./CopyBox";
import { QrCode } from "./QrCode";
import { Outcome, Page, Pick, Row, Section } from "./SettingsKit";

const POLL_MS = 3000;

export function remoteMessage(error: unknown): string {
  if (error instanceof ForeignRelay) return t("This link points to another relay: {host}. Only Plural's relay is used, so nothing was sent there.", { host: error.host });
  if (error instanceof RemoteError && error.code === "not_paired") return t("This computer no longer knows this device. Pair them again.");
  return error instanceof Error ? heard(error.message) : t("Something went wrong. Try again.");
}

/** The settings page: this computer first, then the computers this browser is paired with. */
export function Computers({ setup, onOpen }: { setup: Setup; onOpen: (link: JoinLink) => void }) {
  return (
    <Page
      title="Devices"
      note={
        shell().can.remote
          ? "Control a computer of yours from this browser, or let another device control this one. A stolen sign-in alone reaches nothing: pairing is confirmed on the computer."
          : "Let another device of yours control this computer. A stolen sign-in alone reaches nothing: pairing is confirmed on the computer."
      }
    >
      {setup.account?.linked !== true ? <Outcome tone="muted">{t("Sign in to Plural first, under Account.")}</Outcome> : <Signed setup={setup} onOpen={onOpen} />}
    </Page>
  );
}

function Signed({ setup, onOpen }: { setup: Setup; onOpen: (link: JoinLink) => void }) {
  return (
    <>
      {/* The desktop app is the computer: it controls no other. */}
      {shell().can.remote ? <PairedComputers onOpen={onOpen} /> : null}
      <ThisComputer email={setup.account?.email ?? null} ready={!setup.loading && setup.engine?.installed === true && setup.engine.problem === null} />
    </>
  );
}

// ——— The computer this page runs on ———

function ThisComputer({ email, ready }: { email: string | null; ready: boolean }) {
  const [status, setStatus] = useState<RemoteStatus | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);

  const fail = useCallback((error: unknown) => setProblem(error instanceof DaemonError ? heard(daemonMessage(error, email)) : t("Something went wrong. Try again.")), [email]);
  const refresh = useCallback(() => daemon().remoteStatus().then(setStatus).catch(fail), [fail]);

  useEffect(() => {
    if (!ready) return;
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [ready, refresh]);

  // A device that appeared is the one the open code was for.
  const devices = status?.devices.length ?? 0;
  useEffect(() => setPairing(null), [devices]);

  const run = (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    void action()
      .catch(fail)
      .finally(() => {
        setBusy(false);
        void refresh();
      });
  };

  if (!ready) return <Section title="This computer" note="Plural has to run on this computer first.">{null}</Section>;
  if (status === undefined) return null;
  if (status === null) return <Section title="This computer"><Row title="Update Plural on this computer to control it from your phone." /></Section>;
  const api = daemon();
  return (
    <Section
      title="This computer"
      note={status.enabled ? (status.connected ? t("{name} is reachable. It has to stay awake.", { name: status.computer }) : t("{name} is connecting to the relay.", { name: status.computer })) : t("Off. Nothing reaches this computer from outside.")}
    >
      <Row title="Control this computer from another device" note="If your computer asks, answer in its dialog." footer={problem === null ? undefined : <Outcome tone="danger">{problem}</Outcome>}>
        <Button size="sm" variant={status.enabled ? "outline" : "default"} disabled={busy} onClick={() => run(() => api.setRemote(!status.enabled))}>
          {busy ? <Spinner size="xs" /> : null}
          {status.enabled ? t("Turn off") : t("Turn on")}
        </Button>
      </Row>
      {status.enabled ? (
        <>
          {status.projects.map((project) => (
            <Row key={project.id} title={project.name} note={project.path}>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.unshareProject(project.id))}>
                {t("Remove")}
              </Button>
            </Row>
          ))}
          <Row title="Shared projects" note="Your other devices see and start sessions only in these folders.">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const picked = await shell().pickFolder();
                  if (picked !== null) await api.shareProject(picked.folder);
                })
              }
            >
              {t("Share a folder")}
            </Button>
          </Row>
        </>
      ) : null}
      <Row
        title="Devices with host rights"
        note={pairing === null && !status.enabled ? "Turn on control from another device above to pair a new one. Revoking works either way." : pairing === null ? "A paired phone or browser is you in this computer's sessions and can control it. Its name is what the device says it is. Danger mode stays on this computer." : "Scan the code with the other device, or open the link there, signed in to the same account. Then answer the dialog here. It works once, for five minutes. Send it only to yourself."}
        footer={
          pairing === null ? undefined : (
            <div className="flex min-w-0 flex-col items-stretch gap-2">
              <QrCode text={`${pairingPage()}${pairingFragment(pairing)}`} label="Scan with the other device's camera" />
              <CopyBox text={`${pairingPage()}${pairingFragment(pairing)}`} label="Copy the pairing link" />
            </div>
          )
        }
      >
        {pairing === null && status.enabled ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.openPairing().then(setPairing))}>
            {t("Pair a device")}
          </Button>
        ) : null}
      </Row>
      {status.devices.map((device) => (
        <Row key={device.key} title={`${device.name} · ${device.key.slice(0, 8)}`} note={deviceNote(device)}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.revokeDevice(device.key))}>
            {t("Revoke")}
          </Button>
        </Row>
      ))}
    </Section>
  );
}

/** Where the other device opens the pairing link: this page in a browser, the hosted app from the desktop app. */
function pairingPage(): string {
  return shell().kind === "desktop" ? HOSTED_APP : `${window.location.origin}${window.location.pathname}`;
}

function deviceNote(device: { last_seen: string | null; expires_at: string | null }): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString(lang());
  const seen = device.last_seen === null ? t("Not used yet") : t("Last used {date}", { date: day(device.last_seen) });
  return device.expires_at === null ? seen : `${seen} · ${t("Pair again after {date}", { date: day(device.expires_at) })}`;
}

// ——— Computers this browser is paired with ———

function PairedComputers({ onOpen }: { onOpen: (link: JoinLink) => void }) {
  const [computers, setComputers] = useState(pairedComputers);
  const [selected, setSelected] = useState<string | null>(() => pairedComputers()[0]?.machine ?? null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [name, setName] = useState(() => deviceName(navigator.userAgent));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  useEffect(() => {
    const fragment = pendingPairing();
    if (fragment === null) return;
    void deviceFingerprint().then(setFingerprint, () => undefined);
    void parsePairing(fragment).then(
      (found) => {
        if (found === null) {
          forgetPairing();
          setProblem(t("That pairing link is damaged. Make a new one on the computer."));
        }
        setPairing(found);
      },
      (error: unknown) => {
        forgetPairing();
        setProblem(remoteMessage(error));
      },
    );
  }, []);

  const drop = () => {
    forgetPairing();
    setPairing(null);
  };

  const pair = (offer: Pairing) => {
    setBusy(true);
    setProblem(null);
    void deviceKey()
      .then((device) => connectComputer({ computer: offer, device, ticket: () => shell().remoteTicket(), pair: { secret: offer.secret, name: name.trim() || "Browser" } }))
      .then((made) => {
        made.close();
        setComputers(rememberComputer(offer));
        setSelected(offer.machine);
        drop();
      })
      .catch((error: unknown) => setProblem(remoteMessage(error)))
      .finally(() => setBusy(false));
  };

  const current = computers.find((item) => item.machine === selected) ?? null;
  return (
    <Section title="Computers paired with this browser" >
      {pairing === null ? null : (
        <Row
          title={t("Pair this device with {name}", { name: pairing.name })}
          note={busy ? t("Now allow this device in the dialog on {name}. It should show {code}; deny any other code.", { name: pairing.name, code: fingerprint ?? "…" }) : "Name this device, then pair. The computer asks for a yes."}
          footer={
            <input
              value={name}
              maxLength={60}
              autoComplete="off"
              aria-label={t("This device is called")}
              onChange={(event) => setName(event.target.value)}
              className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <Button size="sm" disabled={busy} onClick={() => pair(pairing)}>
            {busy ? <Spinner size="xs" /> : null}
            {t("Pair")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={drop}>
            {t("Not now")}
          </Button>
        </Row>
      )}
      {computers.length === 0 && pairing === null ? <Row title="No computer is paired with this browser." note="On the computer, open Plural, turn remote access on under Devices and choose “Pair a device”." /> : null}
      {computers.map((item) => (
        <Row key={item.machine} media={<MonitorIcon className="size-4 text-muted-foreground" />} title={item.name} badge={item.machine === selected ? <span className="rounded-full bg-foreground/[0.06] px-1.5 text-3xs text-muted-foreground">{t("open")}</span> : null}>
          {item.machine === selected ? null : (
            <Button size="sm" variant="outline" onClick={() => setSelected(item.machine)}>
              {t("Open")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const rest = forgetComputer(item.machine);
              setComputers(rest);
              if (selected === item.machine) setSelected(rest[0]?.machine ?? null);
            }}
          >
            {t("Forget")}
          </Button>
        </Row>
      ))}
      {problem === null ? null : <div className="px-4 py-3"><Outcome tone="danger">{problem}</Outcome></div>}
      {current === null ? null : <RemoteComputer key={current.machine} computer={current} onOpen={onOpen} />}
    </Section>
  );
}

interface Preset {
  id: string;
  label: string;
  ready: boolean;
}

interface Found {
  rooms: StartedRoom[];
  sessions: SavedSession[];
  projects: { id: string; name: string }[];
  presets: Preset[];
}

async function look(computer: Computer): Promise<Found> {
  // One after another: the daemon answers only a few requests at once.
  const { rooms } = await computer.request<{ rooms: StartedRoom[] }>("rooms.list");
  const { sessions } = await computer.request<{ sessions: SavedSession[] }>("sessions.list");
  const { projects } = await computer.request<{ projects: Found["projects"] }>("projects.list");
  const { presets, current } = await computer.request<{ presets: Preset[]; current: { preset: string } }>("agents.list");
  // The computer's own agent comes first, so it is the one chosen to begin with.
  const ready = presets.filter((preset) => preset.ready).sort((a, b) => Number(b.id === current.preset) - Number(a.id === current.preset));
  return { rooms, sessions, projects, presets: ready };
}

/** One paired computer as this device sees it: what runs there, what can be continued, where a room can start. Opening a room is joining it as its host. */
function RemoteComputer({ computer, onOpen }: { computer: PairedComputer; onOpen: (link: JoinLink) => void }) {
  const [connection, setConnection] = useState<Computer | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preset, setPreset] = useState<string | null>(null);
  const [shared, setShared] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let open: Computer | null = null;
    setProblem(null);
    setFound(null);
    setConnection(null);
    void deviceKey()
      .then((device) => connectComputer({ computer, device, ticket: () => shell().remoteTicket() }))
      .then(async (made) => {
        if (!alive) return made.close();
        open = made;
        void made.closed.then((reason) => {
          if (!alive) return;
          setConnection(null);
          setProblem(remoteMessage(reason));
        });
        const seen = await look(made);
        if (!alive) return;
        setConnection(made);
        setFound(seen);
      })
      .catch((error: unknown) => alive && setProblem(remoteMessage(error)));
    return () => {
      alive = false;
      open?.close();
    };
  }, [computer, attempt]);

  const start = useCallback(
    (key: string, op: string, args: Record<string, unknown>) => {
      if (connection === null) return;
      setBusy(key);
      setProblem(null);
      connection
        .request<StartedRoom>(op, args)
        .then((room) => onOpen(parseLink(room.host_link)))
        .catch((error: unknown) => setProblem(remoteMessage(error)))
        .finally(() => setBusy(null));
    },
    [connection, onOpen],
  );

  const share = (room: StartedRoom) => {
    const url = webLink(window.location, room.guest_link);
    if (typeof navigator.share === "function") void navigator.share({ title: t("Join my Plural room"), url }).catch(() => undefined);
    else void shell().copy(url).then(() => setShared(room.room));
  };

  const chosen = preset ?? found?.presets[0]?.id ?? null;
  return (
    <>
      {problem === null ? null : (
        <div className="flex items-center gap-2 px-4 py-3">
          <div className="min-w-0 flex-1">
            <Outcome tone="danger">{problem}</Outcome>
          </div>
          <Button size="sm" variant="outline" onClick={() => setAttempt((count) => count + 1)}>
            {t("Retry")}
          </Button>
        </div>
      )}
      {found === null || connection === null ? (
        problem === null ? (
          <p className="flex items-center gap-2 px-4 py-3.5 text-sm text-muted-foreground">
            <Spinner size="sm" tone="muted" />
            {t("Reaching {name}…", { name: computer.name })}
          </p>
        ) : null
      ) : (
        <>
          {found.rooms.map((room) => (
            <Row key={room.room} title={room.title ?? room.folder} note="Running now">
              {room.guest_link === "" ? null : (
                <Button size="sm" variant="ghost" onClick={() => share(room)}>
                  <ShareIcon /> {shared === room.room ? t("Copied") : t("Share")}
                </Button>
              )}
              <Button size="sm" onClick={() => onOpen(parseLink(room.host_link))}>
                {t("Open")}
              </Button>
            </Row>
          ))}
          {found.projects.length === 0 ? (
            <Row title="Start a session" note={t("Share a folder on {name} first, under Devices.", { name: computer.name })} />
          ) : chosen === null ? (
            <Row title="Start a session" note={t("No agent is ready on {name}. Set one up there.", { name: computer.name })} />
          ) : (
            <>
              <Row title="Agent" note="The computer's own comes first.">
                <Pick value={chosen} label={t("Agent")} options={found.presets.map((item) => ({ value: item.id, label: item.label }))} onChange={setPreset} />
              </Row>
              {found.projects.map((project) => (
                <Row key={project.id} title={t("Start in {name}", { name: project.name })}>
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => start(project.id, "rooms.start", { project: project.id, agent: { preset: chosen } })}>
                    {busy === project.id ? <Spinner size="xs" /> : null}
                    {t("Start")}
                  </Button>
                </Row>
              ))}
            </>
          )}
          {found.sessions
            // One that runs there off the relay is not among the rooms: opening it here brings it onto the relay.
            .filter((session) => !found.rooms.some((room) => room.room === session.room))
            .slice(0, 8)
            .map((session) => (
              <Row key={session.room} title={session.title} note={[session.folder, agoPhrase(session.updated_at)].filter(Boolean).join(" · ")} dim={!session.available}>
                <Button size="sm" variant="outline" disabled={busy !== null || !session.available} onClick={() => start(session.room, "rooms.resume", { room: session.room })}>
                  {busy === session.room ? <Spinner size="xs" /> : null}
                  {session.running ? t("Open") : t("Continue")}
                </Button>
              </Row>
            ))}
        </>
      )}
    </>
  );
}
