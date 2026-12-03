import type {
  BillingRole,
  Channel,
  InviteRole,
  InviteSummary,
  OrganizationInvite,
  OrganizationView,
  OrgMember,
  OrgRole,
  RoomStatus,
  SharedRoom,
} from "../protocol/hub";
import { HubError, type HubReply, type HubRequest, type HubTransport } from "./transport";

function detail(body: unknown): { code: string; message: string } {
  const error =
    typeof body === "object" && body !== null
      ? (body as { error?: unknown }).error
      : undefined;
  if (typeof error !== "object" || error === null) {
    return { code: "failed", message: "Plural Hub could not complete that request." };
  }
  const found = error as Record<string, unknown>;
  return {
    code: typeof found["code"] === "string" ? found["code"] : "failed",
    message:
      typeof found["message"] === "string"
        ? found["message"]
        : "Plural Hub could not complete that request.",
  };
}

async function answer<T>(transport: HubTransport, request: HubRequest): Promise<T> {
  const reply: HubReply = await transport.send(request);
  if (reply.status >= 200 && reply.status < 300) return reply.body as T;
  const problem = detail(reply.body);
  throw new HubError(reply.status, problem.code, problem.message);
}

const part = (value: string): string => encodeURIComponent(value);

/** Every page of a collection: the hub returns at most 100 items at a time. */
async function all<T>(transport: HubTransport, path: string): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await answer<{ items: T[]; next_cursor?: string | null }>(transport, {
      method: "GET",
      path: cursor ? `${path}?cursor=${part(cursor)}` : path,
    });
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export interface NewChannel {
  name: string;
  description?: string | null;
}

export interface NewInvite {
  role?: InviteRole;
  billingRole?: BillingRole;
  maxUses?: number;
  expiresInDays?: number;
}

export interface MemberChange {
  /** `owner` transfers ownership: the current owner becomes an admin. */
  role?: OrgRole;
  billingRole?: BillingRole;
}

export interface RoomPublication {
  hostMachine: string;
  title?: string | null;
  repo?: string | null;
  status: RoomStatus;
}

export function createHub(transport: HubTransport) {
  return {
    organizations(): Promise<OrganizationView[]> {
      return all(transport, "/v1/orgs");
    },

    createOrganization(name: string, idempotencyKey: string): Promise<OrganizationView> {
      return answer(transport, {
        method: "POST",
        path: "/v1/orgs",
        body: { name },
        idempotencyKey,
      });
    },

    renameOrganization(organization: string, name: string): Promise<OrganizationView> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}`,
        body: { name },
      });
    },

    members(organization: string): Promise<OrgMember[]> {
      return all(transport, `/v1/orgs/${part(organization)}/members`);
    },

    updateMember(organization: string, account: string, change: MemberChange): Promise<OrgMember> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}/members/${part(account)}`,
        body: {
          ...(change.role === undefined ? {} : { role: change.role }),
          ...(change.billingRole === undefined ? {} : { billing_role: change.billingRole }),
        },
      });
    },

    /** Removes someone, or leaves when `account` is the caller. */
    removeMember(organization: string, account: string): Promise<void> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/orgs/${part(organization)}/members/${part(account)}`,
      });
    },

    channels(organization: string): Promise<Channel[]> {
      return all(transport, `/v1/orgs/${part(organization)}/channels`);
    },

    archiveChannel(organization: string, channel: string): Promise<void> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/orgs/${part(organization)}/channels/${part(channel)}`,
      });
    },

    invites(organization: string): Promise<InviteSummary[]> {
      return all(transport, `/v1/orgs/${part(organization)}/invites`);
    },

    revokeInvite(organization: string, invite: string): Promise<void> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/orgs/${part(organization)}/invites/${part(invite)}`,
      });
    },

    createChannel(
      organization: string,
      channel: NewChannel,
      idempotencyKey: string,
    ): Promise<Channel> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/channels`,
        body: {
          name: channel.name,
          ...(channel.description === undefined ? {} : { description: channel.description }),
        },
        idempotencyKey,
      });
    },

    createInvite(
      organization: string,
      invite: NewInvite,
      idempotencyKey: string,
    ): Promise<OrganizationInvite> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/invites`,
        body: {
          ...(invite.role === undefined ? {} : { role: invite.role }),
          ...(invite.billingRole === undefined
            ? {}
            : { billing_role: invite.billingRole }),
          ...(invite.maxUses === undefined ? {} : { max_uses: invite.maxUses }),
          ...(invite.expiresInDays === undefined
            ? {}
            : { expires_in_days: invite.expiresInDays }),
        },
        idempotencyKey,
      });
    },

    acceptInvite(code: string, name: string): Promise<OrganizationView> {
      return answer(transport, {
        method: "POST",
        path: `/v1/invites/${part(code)}/accept`,
        body: { name },
      });
    },

    rooms(channel: string): Promise<SharedRoom[]> {
      return all(transport, `/v1/channels/${part(channel)}/rooms`);
    },

    publishRoom(channel: string, room: string, publication: RoomPublication): Promise<SharedRoom> {
      return answer(transport, {
        method: "PUT",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}`,
        body: {
          host_machine: publication.hostMachine,
          status: publication.status,
          ...(publication.title === undefined ? {} : { title: publication.title }),
          ...(publication.repo === undefined ? {} : { repo: publication.repo }),
        },
      });
    },
  };
}
