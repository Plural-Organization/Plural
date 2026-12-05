// The desktop app's way to the hub: its page has no account session, so the daemon on its computer
// signs each request as that computer (`/v1/hub/…`). The calls are the same `createHub` ones a
// browser makes with `fetchHubTransport`.
import type { DaemonTransport } from "../daemon/transport";
import type { HubTransport } from "./transport";

export function daemonHubTransport(daemon: DaemonTransport): HubTransport {
  return {
    send: ({ method, path, body, idempotencyKey }) =>
      daemon.send({
        method,
        path: path.replace(/^\/v1\//, "/v1/hub/"),
        ...(body === undefined ? {} : { body }),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }),
  };
}
