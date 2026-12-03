// How a client reaches the daemon on its computer (ADR 0022). The calls in `operations.ts` are the
// same for every client; only the way a request travels differs: a page sends it with `fetch` and a
// ticket, the desktop app forwards it through its main process to the daemon's socket.

export type DaemonMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface DaemonRequest {
  method: DaemonMethod;
  /** The path and nothing else: no host and no query. */
  path: string;
  /** Sent as JSON when present. */
  body?: unknown;
}

export interface DaemonReply {
  status: number;
  /** The parsed JSON the daemon answered with; undefined for an answer with no body. */
  body: unknown;
}

export interface DaemonTransport {
  /** Answers with whatever the daemon said, an error status included. Throws `DaemonError` with
   * code `unreachable` when no daemon answers at all. */
  send(request: DaemonRequest): Promise<DaemonReply>;
}
