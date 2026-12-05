import { DaemonError } from "./error";
import type { DaemonReply, DaemonRequest, DaemonTransport } from "./transport";

export interface FetchTransportOptions {
  /** The daemon's address, without a trailing slash. */
  base: string;
  /** Headers for one request. A page asks for a fresh ticket here, since the daemon accepts each once. */
  headers?: () => Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

// A page reaches the daemon over the loopback port with a ticket the accounts service signed.
export function fetchTransport(options: FetchTransportOptions): DaemonTransport {
  return {
    async send(request: DaemonRequest): Promise<DaemonReply> {
      const extra = options.headers === undefined ? {} : await options.headers();
      const json = request.body !== undefined;
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(`${options.base}${request.path}`, {
          method: request.method,
          headers: { ...(json ? { "content-type": "application/json" } : {}), ...extra },
          ...(json ? { body: JSON.stringify(request.body) } : {}),
        });
      } catch {
        throw new DaemonError(0, "unreachable", "Plural on this computer cannot be reached.");
      }
      if (response.status === 204) return { status: 204, body: undefined };
      return { status: response.status, body: await response.json().catch(() => undefined) };
    },
  };
}
