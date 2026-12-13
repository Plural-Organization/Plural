// The Plural accounts service as a page uses it: who is signed in, sign-in and sign-out, the
// minute-long tickets that prove it to the program on this computer, and the computers linked to
// the account. The browser is the shell that needs this; the desktop app signs in through its own
// main process. `base` is injected so the calls can be tested without a network.

export interface Machine {
  id: string;
  created_at: string;
  last_seen_at: string | null;
  revoked: boolean;
}

export interface AccountInfo {
  id: string;
  email: string;
  name: string;
  machines: Machine[];
}

export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const LOGIN_ERRORS: Record<string, string> = {
  denied: "Google sign-in was cancelled.",
  failed: "Google sign-in could not be verified. Try again.",
};

/** What a `?login_error=` code the accounts service sent the person back with means. */
export function loginErrorMessage(code: string): string {
  return LOGIN_ERRORS[code] ?? "Sign-in did not finish. Try again.";
}

/** This address without the sign-in error the accounts service added, and the error it carried. */
export function takeLoginError(href: string): { clean: string; code: string | null } {
  const url = new URL(href);
  const code = url.searchParams.get("login_error");
  if (code === null) return { clean: href, code: null };
  url.searchParams.delete("login_error");
  return { clean: url.toString(), code };
}

/** The code `plural login` put in the address (`?device=`) for the person to confirm; null when there is none. */
export function deviceCode(search: string): string | null {
  const code = new URLSearchParams(search).get("device");
  return code === null || code.trim() === "" ? null : code.trim();
}

/** Whether what the person typed is the code their terminal shows (`K7QF-29XD`), however spaced or cased. */
export function sameDeviceCode(typed: string, code: string): boolean {
  const plain = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return plain(typed) !== "" && plain(typed) === plain(code);
}

/** A code that links one computer: `plural login --code <code>` uses it once. */
export interface Claim {
  code: string;
  expires_at: string;
}

/** A computer asking, from `plural login` in its terminal, to use this person's account. */
export interface LinkRequest {
  name: string;
  machine: string;
  expires_at: string;
  decided: boolean;
}

export function signInUrl(base: string, returnTo: string): string {
  return `${base}/auth/google/start?return=${encodeURIComponent(returnTo)}`;
}

export function accountsClient(base: string, fetcher: typeof fetch = (...args) => fetch(...args)) {
  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetcher(`${base}${path}`, { ...init, credentials: "include" });
    } catch {
      throw new AccountError(0, "unreachable", "Plural accounts cannot be reached right now.");
    }
    if (response.ok) return response;
    let code = "failed";
    let message = "Something went wrong.";
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      // The answer was not the service's own; the defaults stand.
    }
    throw new AccountError(response.status, code, message);
  }

  return {
    /** The signed-in account, or null when this page has no sign-in. */
    async me(): Promise<AccountInfo | null> {
      try {
        return (await (await call("/me")).json()) as AccountInfo;
      } catch (error) {
        if (error instanceof AccountError && error.status === 401) return null;
        throw error;
      }
    },
    async signOut(): Promise<void> {
      await call("/auth/logout", { method: "POST" });
    },
    /**
     * A ticket for one call, accepted once. It names its receiver: the program on this computer (no body, as before
     * audiences existed) or the relay joining this device to a computer of the account ("remote", ADR 0020).
     */
    async ticket(aud: "daemon" | "remote" = "daemon"): Promise<string> {
      const init: RequestInit = aud === "daemon" ? { method: "POST" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ aud }) };
      return ((await (await call("/tickets", init)).json()) as { ticket: string }).ticket;
    },
    async linkRequest(code: string): Promise<LinkRequest> {
      return (await (await call(`/device/${encodeURIComponent(code)}`)).json()) as LinkRequest;
    },
    async answerLinkRequest(code: string, approve: boolean): Promise<void> {
      await call(`/device/${encodeURIComponent(code)}/${approve ? "approve" : "deny"}`, { method: "POST" });
    },
    async createClaim(): Promise<Claim> {
      return (await (await call("/claims", { method: "POST" })).json()) as Claim;
    },
    async revokeMachine(id: string): Promise<void> {
      await call(`/machines/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}
