import { Alert, Button, Card, Description, Spinner } from "@heroui/react";
import { pairingFragment, type Pairing } from "@plural/client";
import { useCallback, useEffect, useState } from "react";
import { useDaemon } from "../hooks/useDaemon";
import type { Account } from "../lib/accounts";
import { DaemonError, daemonMessage, openPairing, pickFolder, type RemoteStatus, remoteStatus, revokeDevice, setRemote, shareProject, unshareProject } from "../lib/daemon";
import { CopyBox } from "./CopyBox";

const POLL_MS = 3000;

// Setting remote access up, on the computer itself (ADR 0020). Everything that widens it is confirmed
// in a dialog of the computer, so this page says to look for one while it waits.
export function ThisComputer({ account }: { account: Account }) {
  const { phase } = useDaemon(true);
  const [status, setStatus] = useState<RemoteStatus | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);

  const fail = useCallback(
    (error: unknown) => setProblem(error instanceof DaemonError ? daemonMessage(error, account.email) : "Something went wrong. Try again."),
    [account.email],
  );
  const refresh = useCallback(() => remoteStatus().then(setStatus).catch(fail), [fail]);

  useEffect(() => {
    if (phase !== "ready") return;
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [phase, refresh]);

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

  if (phase !== "ready" || status === undefined) return null;
  if (status === null) return <Description>Update Plural on this computer to control it from your phone.</Description>;
  return (
    <Card variant="secondary">
      <Card.Header>
        <Card.Title>Control this computer from your phone</Card.Title>
        <Card.Description>
          {status.enabled ? (status.connected ? `${status.computer} is reachable. It has to stay awake.` : `${status.computer} is connecting to the relay.`) : "Off. Nothing reaches this computer from outside."}
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <Button size="sm" className="self-start" variant={status.enabled ? "secondary" : "primary"} isDisabled={busy} onPress={() => run(() => setRemote(!status.enabled))}>
          {busy ? <Spinner size="sm" color="current" /> : null}
          {status.enabled ? "Turn off" : "Turn on"}
        </Button>
        {busy ? <Description>If your computer asks, answer in its dialog.</Description> : null}
        {problem === null ? null : (
          <Alert status="warning">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{problem}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}
        {status.enabled ? (
          <>
            <section className="flex flex-col gap-2" aria-label="Shared projects">
              <p className="m-0 text-[15px] font-medium">Shared projects</p>
              <Description>Your other devices see and start sessions only in these folders.</Description>
              {status.projects.map((project) => (
                <div key={project.id} className="flex items-center gap-2">
                  <span className="flex min-w-0 flex-1 flex-col" title={project.path}>
                    <span className="truncate text-sm">{project.name}</span>
                    <span className="truncate text-xs text-muted">{project.path}</span>
                  </span>
                  <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => run(() => unshareProject(project.id))}>Remove</Button>
                </div>
              ))}
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                isDisabled={busy}
                onPress={() => run(async () => {
                  const picked = await pickFolder();
                  if (picked !== null) await shareProject(picked.folder);
                })}
              >
                Share a folder
              </Button>
            </section>
            <section className="flex flex-col gap-2" aria-label="Paired devices">
              <p className="m-0 text-[15px] font-medium">Devices</p>
              {status.devices.map((device) => (
                <div key={device.key} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{device.name} · {device.key.slice(0, 8)}</span>
                  <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => run(() => revokeDevice(device.key))}>Revoke</Button>
                </div>
              ))}
              {pairing === null ? (
                <Button size="sm" variant="secondary" className="self-start" isDisabled={busy} onPress={() => run(() => openPairing().then(setPairing))}>
                  Pair a device
                </Button>
              ) : (
                <>
                  <Description>Open this link on the other device, signed in to the same account, then answer the dialog here. It works once, for five minutes. Send it only to yourself.</Description>
                  <CopyBox text={`${window.location.origin}${window.location.pathname}${pairingFragment(pairing)}`} label="Copy the pairing link" />
                </>
              )}
            </section>
          </>
        ) : null}
      </Card.Content>
    </Card>
  );
}
