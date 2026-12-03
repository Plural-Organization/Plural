import type {
  BillingRole,
  Channel,
  InviteRole,
  OrganizationInvite,
  OrganizationView,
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

export interface NewChannel {
  name: string;
  description?: string | null;
}

export interface NewInvite {
  role?: InviteRole;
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
    async organizations(): Promise<OrganizationView[]> {
      return (await answer<{ items: OrganizationView[] }>(transport, {
        method: "GET",
        path: "/v1/orgs",
      })).items;
    },

    createOrganization(name: string, idempotencyKey: string): Promise<OrganizationView> {
      return answer(transport, {
        method: "POST",
        path: "/v1/orgs",
        body: { name },
        idempotencyKey,
      });
    },

    async channels(organization: string): Promise<Channel[]> {
      return (await answer<{ items: Channel[] }>(transport, {
        method: "GET",
        path: `/v1/orgs/${part(organization)}/channels`,
      })).items;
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

    async rooms(channel: string): Promise<SharedRoom[]> {
      return (await answer<{ items: SharedRoom[] }>(transport, {
        method: "GET",
        path: `/v1/channels/${part(channel)}/rooms`,
      })).items;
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
