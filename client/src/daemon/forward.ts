import { DaemonError, errorFrom } from "./error";
import type { DaemonReply, DaemonRequest, DaemonTransport } from "./transport";

// The desktop app's page reaches the daemon through its main process, which sends the call over the
// daemon's socket (ADR 0022). The main process answers `{ status, body }`, with status 0 when it did not
// make the call (the engine is not running, or the call is not one the page may make).
export interface ForwardedReply {
  status: number;
  body: unknown;
}

export type ForwardInvoke = (request: DaemonRequest) => Promise<ForwardedReply>;

export function forwardTransport(invoke: ForwardInvoke): DaemonTransport {
  return {
    async send(request: DaemonRequest): Promise<DaemonReply> {
      let reply: ForwardedReply;
      try {
        reply = await invoke(request);
      } catch {
        throw new DaemonError(0, "unreachable", "Plural on this computer cannot be reached.");
      }
      if (reply.status === 0) {
        const error = errorFrom(0, reply.body);
        throw error.code === "failed" ? new DaemonError(0, "unreachable", error.message) : error;
      }
      return { status: reply.status, body: reply.body };
    },
  };
}
