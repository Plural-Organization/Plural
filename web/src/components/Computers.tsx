import { Alert, Button, Description, Input, Label, Spinner, TextField } from "@heroui/react";
import { ArrowLeft, Desktop } from "@phosphor-icons/react";
import { connectComputer, parsePairing, type JoinLink, type Pairing } from "@plural/client";
import { useEffect, useState } from "react";
import type { AccountState } from "../hooks/useAccount";
import { signIn } from "../lib/accounts";
import { deviceFingerprint, deviceKey, deviceName, forgetComputer, forgetPairing, pairedComputers, pendingPairing, rememberComputer } from "../lib/computers";
import { RemoteComputer, remoteMessage, remoteTicket } from "./RemoteComputer";
import { ThisComputer } from "./ThisComputer";

interface ComputersProps {
  account: AccountState;
  onBack: () => void;
  onOpen: (link: JoinLink, name: string) => void;
}

// The person's computers: pairing this browser with one, working on a paired one, and setting up remote
// access on the computer the page is open on (ADR 0020).
export function Computers({ account, onBack, onOpen }: ComputersProps) {
  const [computers, setComputers] = useState(pairedComputers);
  const [selected, setSelected] = useState<string | null>(() => pairedComputers()[0]?.machine ?? null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [name, setName] = useState(() => deviceName(navigator.userAgent));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  useEffect(() => {
    const fragment = pendingPairing();
    if (fragment !== null) void deviceFingerprint().then(setFingerprint, () => undefined);
    if (fragment === null) return;
    void parsePairing(fragment).then((found) => {
      if (found === null) {
        forgetPairing();
        setProblem("That pairing link is damaged. Make a new one on the computer.");
      }
      setPairing(found);
    });
  }, []);

  const drop = () => {
    forgetPairing();
    setPairing(null);
  };

  const pair = (offer: Pairing) => {
    setBusy(true);
    setProblem(null);
    void deviceKey()
      .then((device) => connectComputer({ computer: offer, device, ticket: remoteTicket, pair: { secret: offer.secret, name: name.trim() || "Browser" } }))
      .then((made) => {
        made.close();
        setComputers(rememberComputer(offer));
        setSelected(offer.machine);
        drop();
      })
      .catch((error: unknown) => setProblem(remoteMessage(error)))
      .finally(() => setBusy(false));
  };

  const signedIn = account.status === "in" && account.account !== null ? account.account : null;
  const current = computers.find((item) => item.machine === selected) ?? null;
  const who = signedIn === null ? "" : signedIn.name !== "" ? signedIn.name : (signedIn.email.split("@")[0] ?? "host");

  return (
    <div className="enter flex flex-col gap-4">
      <Button variant="ghost" size="sm" className="-ml-2 self-start" onPress={onBack}>
        <ArrowLeft size={15} />
        Back
      </Button>
      <h2 className="text-2xl font-medium tracking-[-0.02em]">My computers</h2>
      {problem === null ? null : (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{problem}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {signedIn === null ? (
        <>
          <Description>Sign in with the account your computer is linked to.</Description>
          <Button onPress={() => signIn(window.location.href)}>Sign in with Google</Button>
        </>
      ) : (
        <>
          {pairing === null ? null : (
            <section className="flex flex-col gap-3 rounded-2xl border border-border p-4" aria-label="Pair with a computer">
              <p className="m-0 text-[15px] font-medium">Pair this device with {pairing.name}</p>
              <TextField value={name} onChange={setName}>
                <Label>This device is called</Label>
                <Input maxLength={60} autoComplete="off" />
              </TextField>
              <div className="flex gap-2">
                <Button isDisabled={busy} onPress={() => pair(pairing)}>
                  {busy ? <Spinner size="sm" color="current" /> : null}
                  Pair
                </Button>
                <Button variant="ghost" isDisabled={busy} onPress={drop}>Not now</Button>
              </div>
              {busy ? (
                <Description>
                  Now allow this device in the dialog on {pairing.name}
                  {fingerprint === null ? "." : <>, if it shows <code>{fingerprint}</code>. Deny any other code.</>}
                </Description>
              ) : null}
            </section>
          )}
          {computers.length === 0 ? (
            pairing === null ? <Description>No computer is paired with this browser. On the computer, open this page, turn remote access on and choose “Pair a device”.</Description> : null
          ) : (
            <div className="flex flex-wrap gap-2">
              {computers.map((item) => (
                <Button key={item.machine} size="sm" variant={item.machine === selected ? "primary" : "secondary"} onPress={() => setSelected(item.machine)}>
                  <Desktop size={15} />
                  {item.name}
                </Button>
              ))}
            </div>
          )}
          {current === null ? null : (
            <>
              <RemoteComputer key={current.machine} computer={current} onOpen={(link) => onOpen(link, who)} />
              <button
                type="button"
                className="pl-quiet-button self-start text-sm"
                onClick={() => {
                  const rest = forgetComputer(current.machine);
                  setComputers(rest);
                  setSelected(rest[0]?.machine ?? null);
                }}
              >
                Forget {current.name} on this device
              </button>
            </>
          )}
          <ThisComputer account={signedIn} />
        </>
      )}
    </div>
  );
}
