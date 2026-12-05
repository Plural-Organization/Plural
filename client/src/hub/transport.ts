export type HubMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface HubRequest {
  method: HubMethod;
  path: string;
  body?: unknown;
  idempotencyKey?: string;
}

export interface HubReply {
  status: number;
  body: unknown;
}

export interface HubTransport {
  send(request: HubRequest): Promise<HubReply>;
}

export interface FetchHubTransportOptions {
  base: string;
  headers?: () => Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

export function fetchHubTransport(options: FetchHubTransportOptions): HubTransport {
  return {
    async send(request): Promise<HubReply> {
      const extra = options.headers === undefined ? {} : await options.headers();
      const json = request.body !== undefined;
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(`${options.base}${request.path}`, {
          method: request.method,
          credentials: "include",
          headers: {
            ...(json ? { "content-type": "application/json" } : {}),
            ...(request.idempotencyKey === undefined
              ? {}
              : { "idempotency-key": request.idempotencyKey }),
            ...extra,
          },
          ...(json ? { body: JSON.stringify(request.body) } : {}),
        });
      } catch (cause) {
        throw new HubError(0, "unreachable", "Plural Hub cannot be reached.", { cause });
      }
      return {
        status: response.status,
        body: response.status === 204 ? undefined : await response.json().catch(() => undefined),
      };
    },
  };
}

export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "HubError";
  }
}
