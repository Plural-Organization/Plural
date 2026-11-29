import { Alert, Button, Description, Label, ListBox, Select, Spinner, type Key } from "@heroui/react";
import { ShareNetwork } from "@phosphor-icons/react";
import { connectComputer, parseLink, RemoteError, type Computer, type JoinLink, type PairedComputer } from "@plural/client";
import { useCallback, useEffect, useState } from "react";
import { createTicket } from "../lib/accounts";
import { copyText } from "../lib/clipboard";
import { deviceKey } from "../lib/computers";
import type { SavedSession, StartedRoom } from "../lib/daemon";
import { browserJoinLink } from "../lib/links";
import { SessionsToContinue } from "./SessionsToContinue";

export const remoteTicket = (): Promise<string> => createTicket("remote").then((found) => found.ticket);

export const remoteMessage = (error: unknown): string => {
  if (error instanceof RemoteError && error.code === "not_paired") return "This computer no longer knows this device. Pair them again.";
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
};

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

// One of the person's computers, as this device sees it: what runs there, what can be continued and where
// a new room can start. Opening a room is joining it as its host, as on the computer itself.
export function RemoteComputer({ computer, onOpen }: { computer: PairedComputer; onOpen: (link: JoinLink) => void }) {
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
      .then((device) => connectComputer({ computer, device, ticket: remoteTicket }))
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

  const open = useCallback(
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
    const url = browserJoinLink(room.guest_link, window.location);
    if (typeof navigator.share === "function") {
      void navigator.share({ title: "Join my Plural room", url }).catch(() => undefined);
    } else {
      void copyText(url).then((ok) => setShared(ok ? room.room : null));
    }
  };

  const chosen = preset ?? found?.presets[0]?.id ?? null;
  return (
    <div className="flex flex-col gap-4">
      {problem === null ? null : (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{problem}</Alert.Description>
          </Alert.Content>
          <Button size="sm" variant="secondary" onPress={() => setAttempt((count) => count + 1)}>Retry</Button>
        </Alert>
      )}
      {found === null || connection === null ? (
        problem === null ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" color="current" />
            Reaching {computer.name}…
          </p>
        ) : null
      ) : (
        <>
          {found.rooms.length === 0 ? null : (
            <section className="flex flex-col gap-2" aria-label="Running now">
              <h3 className="m-0 text-[15px] font-medium">Running now</h3>
              {found.rooms.map((room) => (
                <div key={room.room} className="flex items-center gap-2 rounded-2xl border border-border p-3">
                  <span className="min-w-0 flex-1 truncate text-[15px]">{room.title ?? room.folder}</span>
                  {room.guest_link === "" ? null : (
                    <Button size="sm" variant="ghost" onPress={() => share(room)}>
                      <ShareNetwork size={15} />
                      {shared === room.room ? "Copied" : "Share"}
                    </Button>
                  )}
                  <Button size="sm" onPress={() => onOpen(parseLink(room.host_link))}>Open</Button>
                </div>
              ))}
            </section>
          )}
          <section className="flex flex-col gap-2" aria-label="Start a room">
            <h3 className="m-0 text-[15px] font-medium">Start a room</h3>
            {found.projects.length === 0 ? (
              <Description>Share a folder on {computer.name} first, under “Control this computer”.</Description>
            ) : chosen === null ? (
              <Description>No agent is ready on {computer.name}. Set one up there.</Description>
            ) : (
              <>
                <Select value={chosen} onChange={(value) => setPreset(String(value as Key))}>
                  <Label>Agent</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {found.presets.map((item) => (
                        <ListBox.Item key={item.id} id={item.id} textValue={item.label}>
                          {item.label}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                {found.projects.map((project) => (
                  <Button key={project.id} variant="secondary" className="justify-start" isDisabled={busy !== null} onPress={() => open(project.id, "rooms.start", { project: project.id, agent: { preset: chosen } })}>
                    {busy === project.id ? <Spinner size="sm" color="current" /> : null}
                    Start in {project.name}
                  </Button>
                ))}
              </>
            )}
          </section>
          <SessionsToContinue sessions={found.sessions.filter((session) => !session.running)} opening={busy} onContinue={(session) => open(session.room, "rooms.resume", { room: session.room })} />
        </>
      )}
    </div>
  );
}
