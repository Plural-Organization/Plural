import type {
  BillingRole,
  Channel,
  InboxItem,
  InboxItemCreate,
  InboxKind,
  InboxState,
  InboxVerb,
  InviteRole,
  InviteSummary,
  OrganizationInvite,
  OrganizationView,
  OrgMember,
  OrgRole,
  RoomPass,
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
      path: cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${part(cursor)}` : path,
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

/** Only the fields given change; `description: null` clears it. */
export interface ChannelChange {
  name?: string;
  description?: string | null;
}

/**
 * A change to a room that is already shared. Only the fields given change. `ownerAccountId`
 * hands the room over and is given alone.
 */
export interface RoomChange {
  status?: RoomStatus;
  title?: string | null;
  repo?: string | null;
  hostMachine?: string;
  ownerAccountId?: string;
  url?: string | null;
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

/** What a person sends to a colleague in the same organization (ADR 0026). */
export interface NewInboxItem {
  organization: string;
  toAccount: string;
  kind: InboxKind;
  text: string;
  toRoom?: string | null;
  /** The sender's own room, when the item is about it. */
  fromRoom?: string | null;
  attachments?: NonNullable<InboxItemCreate["attachments"]>;
}

/** What the addressee does with an item. Each verb takes only its own field. */
export interface InboxChoice {
  verb: InboxVerb;
  text?: string;
  snoozeUntil?: string;
  passToAccount?: string;
}

export interface RoomPublication {
  hostMachine: string;
  title?: string | null;
  repo?: string | null;
  status: RoomStatus;
  url?: string | null;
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

    /** Only what is given changes; `logo: null` removes the logo. */
    updateOrganization(organization: string, change: { name?: string; logo?: string | null }): Promise<OrganizationView> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}`,
        body: change,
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

    updateChannel(organization: string, channel: string, change: ChannelChange): Promise<Channel> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}/channels/${part(channel)}`,
        body: {
          ...(change.name === undefined ? {} : { name: change.name }),
          ...(change.description === undefined ? {} : { description: change.description }),
        },
      });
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

    updateRoom(channel: string, room: string, change: RoomChange): Promise<SharedRoom> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}`,
        body: {
          ...(change.status === undefined ? {} : { status: change.status }),
          ...(change.title === undefined ? {} : { title: change.title }),
          ...(change.repo === undefined ? {} : { repo: change.repo }),
          ...(change.hostMachine === undefined ? {} : { host_machine: change.hostMachine }),
          ...(change.ownerAccountId === undefined
            ? {}
            : { owner_account_id: change.ownerAccountId }),
          ...(change.url === undefined ? {} : { url: change.url }),
        },
      });
    },

    /** A short pass into a shared room for the device that holds the private half of `key`. */
    roomPass(channel: string, room: string, key: string): Promise<RoomPass> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}/pass`,
        body: { key },
      });
    },

    /** Takes the room off the hub: made private by its owner, or deleted by a manager. */
    removeRoom(channel: string, room: string): Promise<void> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}`,
      });
    },

    /** The caller's inbox, every page; `state` narrows it. A snoozed item that is due reads as new. */
    inbox(state?: InboxState): Promise<InboxItem[]> {
      return all(transport, state === undefined ? "/v1/inbox" : `/v1/inbox?state=${part(state)}`);
    },

    /** Sends to a colleague. The sender is whoever signed the request, never a field here. */
    sendToInbox(item: NewInboxItem, idempotencyKey: string): Promise<InboxItem> {
      return answer(transport, {
        method: "POST",
        path: "/v1/inbox/items",
        body: {
          organization_id: item.organization,
          to_account: item.toAccount,
          kind: item.kind,
          text: item.text,
          ...(item.toRoom === undefined ? {} : { to_room: item.toRoom }),
          ...(item.fromRoom === undefined ? {} : { from_room: item.fromRoom }),
          ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
        },
        idempotencyKey,
      });
    },

    /** Acts on an item: the addressee accepts, answers and so on; the sender withdraws. */
    actOnInboxItem(item: string, choice: InboxChoice, idempotencyKey: string): Promise<InboxItem> {
      return answer(transport, {
        method: "POST",
        path: `/v1/inbox/items/${part(item)}/actions`,
        body: {
          verb: choice.verb,
          ...(choice.text === undefined ? {} : { text: choice.text }),
          ...(choice.snoozeUntil === undefined ? {} : { snooze_until: choice.snoozeUntil }),
          ...(choice.passToAccount === undefined ? {} : { pass_to_account: choice.passToAccount }),
        },
        idempotencyKey,
      });
    },

    /** Shares a room: the explicit step that puts it on the hub. Later changes use `updateRoom`. */
    publishRoom(channel: string, room: string, publication: RoomPublication): Promise<SharedRoom> {
      return answer(transport, {
        method: "PUT",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}`,
        body: {
          host_machine: publication.hostMachine,
          status: publication.status,
          ...(publication.title === undefined ? {} : { title: publication.title }),
          ...(publication.repo === undefined ? {} : { repo: publication.repo }),
          ...(publication.url === undefined ? {} : { url: publication.url }),
        },
      });
    },
  };
}
