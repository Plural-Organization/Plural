// The questions an organization asks: make or join one, add a channel, invite people, and share a room
// after saying what that shows (ADR 0025).
import { CopyIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { reason, shell } from "~/platform";
import { hub } from "~/state/hub";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

export type HubAsk = { kind: "add"; join: boolean } | { kind: "channel"; organization: string } | { kind: "invite"; organization: string } | { kind: "share"; channel: string; organizationName: string };

interface Field {
  key: string;
  label: string;
  initial?: string;
}

/** A dialog that does one thing: it stays up, saying why, until that thing is done. */
function Ask({ title, description, fields = [], submit, onSubmit, onClose, extra }: {
  title: string;
  description: string;
  fields?: Field[];
  submit: string;
  /** `once` is the same for a repeated ask of the same thing, so the hub makes it once. */
  onSubmit: (values: Record<string, string>, once: string) => Promise<void>;
  onClose: () => void;
  extra?: ReactNode;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.key, field.initial ?? ""])));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const once = useRef<{ of: string; key: string } | null>(null);
  const ready = fields.every((field) => (values[field.key] ?? "").trim() !== "");
  const run = async () => {
    if (!ready || busy) return;
    const trimmed = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
    const of = JSON.stringify(trimmed);
    if (once.current?.of !== of) once.current = { of, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    try {
      await onSubmit(trimmed, once.current.key);
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <DialogPanel className="flex flex-col gap-3">
            {fields.map((field, index) => (
              <label key={field.key} className="flex flex-col gap-1.5 text-xs font-medium">
                {field.label}
                <Input autoFocus={index === 0} maxLength={128} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
              </label>
            ))}
            {extra}
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {busy ? <Spinner size="sm" /> : null}
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function Invite({ organization, onClose }: { organization: string; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  if (code === null) {
    return (
      <Ask
        title={t("Invite people")}
        description={t("Makes a code that adds whoever enters it to this organization as a member. Treat it like a password.")}
        submit={t("Create invite code")}
        onClose={onClose}
        onSubmit={async (_, once) => setCode((await hub().createInvite(organization, {}, once)).code)}
      />
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Invite code")}</DialogTitle>
          <DialogDescription>{t("It is shown only now. Send it to your colleague; they add it with the “+” on the left.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-sm break-all select-all">{code}</code>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          <Button onClick={() => void shell().copy(code)}>
            <CopyIcon /> {t("Copy")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function HubDialogs({ ask, name, onAsk, onOrganization, onChanged, onShare }: {
  ask: HubAsk | null;
  /** What to call this person in an organization they join. */
  name: string;
  onAsk: (ask: HubAsk | null) => void;
  /** An organization was made or joined. */
  onOrganization: (id: string) => void;
  /** A channel was added to the organization on screen. */
  onChanged: () => void;
  /** Chooses a folder and starts a room shared in `channel`; false when no folder was chosen. */
  onShare: (channel: string) => Promise<boolean>;
}) {
  if (ask === null) return null;
  const close = () => onAsk(null);
  if (ask.kind === "invite") return <Invite organization={ask.organization} onClose={close} />;
  if (ask.kind === "channel") {
    return (
      <Ask
        key="channel"
        title={t("New channel")}
        description={t("A channel is where a team shares rooms. Everyone in the organization sees it.")}
        fields={[{ key: "name", label: t("Name") }]}
        submit={t("Create")}
        onClose={close}
        onSubmit={async (values, once) => {
          await hub().createChannel(ask.organization, { name: values["name"]! }, once);
          onChanged();
          close();
        }}
      />
    );
  }
  if (ask.kind === "share") {
    return (
      <Ask
        key="share"
        title={t("Share a new room in this channel")}
        description={t("Everyone in {organization}, new members too, will be able to read the whole room, past included: the conversation, diffs and command output, attachments, the board and team chat except private messages. They come in as viewers; writing needs your yes. The agent and your files stay on this computer.", { organization: ask.organizationName })}
        submit={t("Choose a folder and share")}
        onClose={close}
        onSubmit={async () => {
          if (await onShare(ask.channel)) close();
        }}
      />
    );
  }
  const switcher = (
    <button type="button" className="self-start text-xs text-muted-foreground underline hover:text-foreground" onClick={() => onAsk({ kind: "add", join: !ask.join })}>
      {ask.join ? t("Create a new organization instead") : t("I have an invite code")}
    </button>
  );
  return ask.join ? (
    <Ask
      key="join"
      title={t("Join an organization")}
      description={t("Paste the invite code you were sent.")}
      fields={[{ key: "code", label: t("Invite code") }, { key: "name", label: t("Your name there"), initial: name }]}
      submit={t("Join")}
      extra={switcher}
      onClose={close}
      onSubmit={async (values) => {
        const view = await hub().acceptInvite(values["code"]!, values["name"]!.slice(0, 80));
        onOrganization(view.organization.id);
        close();
      }}
    />
  ) : (
    <Ask
      key="create"
      title={t("New organization")}
      description={t("A space for your team: channels, and the rooms people share in them.")}
      fields={[{ key: "name", label: t("Name") }]}
      submit={t("Create")}
      extra={switcher}
      onClose={close}
      onSubmit={async (values, once) => {
        const view = await hub().createOrganization(values["name"]!, once);
        onOrganization(view.organization.id);
        close();
      }}
    />
  );
}
