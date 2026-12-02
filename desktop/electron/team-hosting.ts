// A team hosted on this computer: the team's relay runs here and a tunnel (cloudflared or ngrok)
// gives it an address teammates can reach, as `plural team create <name> --tunnel` does in a
// terminal. The team lives while the app runs: quitting, or stopping it, disbands it, because a
// quick tunnel's address dies with it and the team is bound to that address.
import { openTeam, type TeamHosting } from "@plural/engine/team-host";
import { TUNNEL_KINDS, type TunnelKind } from "@plural/engine/tunnel";
import type { TunnelTool } from "./tunnels";

export type { TunnelTool } from "./tunnels";

export interface HostedTeam {
  team: string;
  relay: string;
  code: string;
  joinCommand: string;
  tunnel: TunnelKind;
  /** Why the relay or tunnel stopped while the app still runs, or null while it answers. */
  lost: string | null;
}

export type HostFailure = { ok: false; message: string };

/** Which tunnel programs this computer has: one detector for sessions and teams (see tunnels.ts). */
export { tunnelTools } from "./tunnels";

let hosting: { handle: TeamHosting; info: HostedTeam } | null = null;
let starting = false;

/** The team this app hosts right now, if any. */
export function hostedTeam(): HostedTeam | null {
  return hosting?.info ?? null;
}

/** Starts the relay and the tunnel and makes the team on the tunnel's address. */
export async function hostTeam(name: string, member: string, kind: TunnelKind, step: (text: string) => void, changed: () => void): Promise<({ ok: true } & HostedTeam) | HostFailure> {
  if (hosting !== null) return { ok: false, message: `This computer already hosts ${hosting.info.team}. Stop it first.` };
  if (starting) return { ok: false, message: "A team is already being set up." };
  if (!TUNNEL_KINDS.includes(kind)) return { ok: false, message: "Pick cloudflared or ngrok." };
  starting = true;
  try {
    const handle = await openTeam({ name: name.trim(), tunnel: kind, member }, step);
    const info: HostedTeam = { team: handle.team, relay: handle.relay, code: handle.code, joinCommand: handle.joinCommand, tunnel: kind, lost: null };
    hosting = { handle, info };
    handle.onLost((reason) => {
      if (hosting?.handle === handle) {
        hosting.info = { ...hosting.info, lost: reason.split("\n")[0] ?? reason };
        changed();
      }
    });
    return { ok: true, ...info };
  } catch (error) {
    return { ok: false, message: (error instanceof Error ? error.message : String(error)).split("\n").slice(0, 3).join(" ").trim() };
  } finally {
    starting = false;
  }
}

/** Ends the hosted team for everyone, then stops the tunnel and the relay. */
export async function stopHosting(): Promise<void> {
  const current = hosting;
  hosting = null;
  await current?.handle.stop();
}
