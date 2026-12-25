import type {
  ChannelFileDetail,
  ChannelFilePage,
  BillingInterval,
  BillingLink,
  BillingRole,
  Channel,
  Attachment,
  AttachmentData,
  ChatMessage,
  ChannelConnectors,
  Connector,
  ConnectorCallPage,
  ConnectorConsent,
  ConnectorConsentPage,
  ConnectorPage,
  ContextEntry,
  OrgAssistant,
  OrgAssistantUpdate,
  RoomSkills,
  HubSkill,
  HubSkillPage,
  ContextRevision,
  ContextSearchPage,
  ContextSource,
  ContextStatus,
  CustomStatus,
  HubEventPage,
  MessagePage,
  Profile,
  Topic,
  InboxItem,
  InboxItemCreate,
  InboxKind,
  InboxState,
  InboxVerb,
  InvitePreview,
  InviteRole,
  InviteSummary,
  OrganizationInvite,
  OrganizationView,
  OrgBilling,
  OrgMember,
  OrgRole,
  Conversation,
  ConversationPage,
  RoomEntryRequest,
  RoomEntryRequestPage,
  RoomPass,
  RoomVisibility,
  RoomStatus,
  SharedRoom,
  ProjectRepo,
  TaskShelf,
  TaskWatchPage,
  TaskWatchPut,
  TaskWatchSaved,
  TeamTask,
  TeamTaskAction,
  TaskStory,
  TeamTaskInbox,
  TeamTaskPage,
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

/** Only the fields given change; `avatar`, `pronouns`, `about` and `customStatus` clear with null. */
export interface ProfileChange {
  displayName?: string;
  avatar?: string | null;
  bannerColor?: string;
  bannerImage?: string | null;
  /** Two colours for the card, top to bottom; null keeps the app's own. */
  theme?: [string, string] | null;
  pronouns?: string | null;
  about?: string | null;
  customStatus?: CustomStatus | null;
}

/** How a person shows in one organization; null clears a field back to the profile's own. */
export interface OrgProfileChange {
  name?: string;
  pronouns?: string | null;
  about?: string | null;
  avatar?: string | null;
}

export interface NewAttachment {
  kind: "image" | "audio" | "file";
  name: string;
  mime: string;
  /** Base64 of the bytes. */
  data: string;
  width?: number;
  height?: number;
  durationS?: number;
  waveform?: number[];
}

export interface NewMessage {
  body: string;
  replyTo?: string | null;
  mentions?: string[];
  /** Ids from `upload` to the same channel. */
  attachments?: string[];
}

export interface NewTopic {
  title: string;
  /** The channel message it is started from. */
  fromMessage?: string | null;
  /** Its first message. */
  body?: string | null;
}

export type ChosenPresence = "online" | "idle" | "dnd" | "invisible";

/** A new page; an empty one is fine. Without `position` it goes last among its siblings. */
export interface NewContextEntry {
  title?: string;
  body?: string;
  icon?: string | null;
  /** The page it goes under, in the same context. */
  parentId?: string | null;
  position?: number;
  pinned?: boolean;
  source?: ContextSource | null;
  /** Suggest it: it waits in "proposed" until somebody takes it in. */
  proposed?: boolean;
}

/** Only the fields given change. `status: "active"` takes in a proposal or brings a page back;
 * `"archived"` puts it away with the pages under it. `icon` and `parent_id` are cleared with null. */
export interface ContextChange {
  title?: string;
  body?: string;
  icon?: string | null;
  parent_id?: string | null;
  position?: number;
  pinned?: boolean;
  status?: "active" | "archived";
}

export interface NewChannel {
  name: string;
  description?: string | null;
}

/** Only the fields given change; `description` and `goal` clear with null, `repos` with `[]`. */
export interface ChannelChange {
  name?: string;
  description?: string | null;
  /** What the channel's tasks are for, and the repositories they are about (ADR 0057). */
  goal?: string | null;
  repos?: ProjectRepo[];
}

/**
 * A change to a room that is already shared. Only the fields given change. `ownerAccountId`
 * hands the room over and is given alone.
 */
export interface NewSkill {
  name: string;
  description: string;
  body: string;
}

export interface NewConnector {
  name: string;
  title: string;
  url: string;
  /** Kept on the hub; never shown again. */
  token?: string;
  personal?: boolean;
  /** Which of its tools a search of the context asks too (ADR 0036). */
  search?: ConnectorSearch;
}

/** The tool of a connector that finds things by a question, and its argument for the question. */
export interface ConnectorSearch {
  tool: string;
  argument?: string;
}

export interface RoomChange {
  status?: RoomStatus;
  title?: string | null;
  repo?: string | null;
  hostMachine?: string;
  ownerAccountId?: string;
  url?: string | null;
  visibility?: RoomVisibility;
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
  /** Their agents write the channels' context without review (ADR 0027); owner or admin. */
  agentWritesContext?: boolean;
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

/** A task for a channel (ADR 0057). Without `shelf` or `offerTo` it is put by for later. */
export interface NewTask {
  title: string;
  text?: string;
  repo?: string | null;
  /** Who wrote the words, also when a person asked for them and sent them. */
  writtenBy?: "person" | "agent";
  /** An agent's own idea, which no person has seen yet. */
  proposed?: boolean;
  shelf?: TaskShelf;
  offerTo?: string | null;
  /** Tasks of the same channel that come before it. */
  after?: string[];
  files?: NewTaskFile[];
}

/** An id from `upload` to the task's channel, put nowhere yet. */
export interface NewTaskFile {
  id: string;
  /** Who made the file, also when a person asked for it and sent it. */
  madeBy?: "person" | "agent";
}

/** `textVersion` is the version that was edited; the hub refuses when it is no longer the last. */
export interface TaskChange {
  textVersion: number;
  title?: string;
  text?: string;
  repo?: string | null;
  after?: string[];
}

/** Where the work on a task is; only who took it says so. Null clears. */
export interface TaskLinks {
  roomId?: string | null;
  branch?: string | null;
  pullRequest?: string | null;
}

/** Which tasks of a channel: one list, or with `query` all of them, the archive too. */
export interface TaskQuery {
  list?: "now" | "later" | "done" | "archived";
  query?: string;
  mine?: boolean;
  repo?: string;
  cursor?: string;
  limit?: number;
}

/** Which files of a channel, the latest changed first. */
export interface FileQuery {
  madeBy?: "person" | "agent";
  /** Words of the name. */
  query?: string;
  cursor?: string;
  limit?: number;
}

/** An upload to the file's channel, put nowhere yet. */
export interface NewFileVersion {
  attachment: string;
  /** The version it was made from; the hub refuses when it is no longer the last. */
  baseVersion: number;
  /** The open notes it answers. */
  resolves?: string[];
}

/** What to say about a file: about words of it, a point of a picture (0 to 1), or all of it. */
export interface NewFileNote {
  version: number;
  body: string;
  quote?: string;
  point?: { x: number; y: number };
}

/** What a person does with a task. `take` and `take_over` name the version of the text they read. */
export type TaskChoice =
  | { verb: "take" | "take_over"; textVersion: number }
  /** To nobody named, the first who takes it has it (ADR 0063). */
  | { verb: "hand_over"; toAccount: string | null; note: string }
  | { verb: "offer" | "ask_review"; toAccount: string | null }
  | { verb: "move"; shelf: TaskShelf }
  | { verb: Exclude<TeamTaskAction["verb"], "take" | "take_over" | "hand_over" | "offer" | "ask_review" | "move"> };

function taskAction(choice: TaskChoice): Partial<TeamTaskAction> {
  switch (choice.verb) {
    case "take":
    case "take_over":
      return { verb: choice.verb, text_version: choice.textVersion };
    case "hand_over":
      return { verb: "hand_over", to_account: choice.toAccount, note: choice.note };
    case "offer":
    case "ask_review":
      return { verb: choice.verb, to_account: choice.toAccount };
    case "move":
      return { verb: "move", shelf: choice.shelf };
    default:
      return { verb: choice.verb };
  }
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
    updateOrganization(organization: string, change: { name?: string; logo?: string | null; description?: string | null; banner_color?: string; banner_image?: string | null }): Promise<OrganizationView> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}`,
        body: change,
      });
    },

    /** Deletes the organization for good, with everything in it. Only its owner may. */
    deleteOrganization(organization: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/orgs/${part(organization)}` });
    },

    /** The plan and what is paid for. Only an owner or admin may ask. */
    billing(organization: string): Promise<OrgBilling> {
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/billing` });
    },

    /** The page where the owner pays for the plan. */
    startCheckout(organization: string, interval: BillingInterval): Promise<BillingLink> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/billing/checkout`,
        body: { interval },
      });
    },

    /** The page with the owner's card, invoices and cancelling. */
    billingPortal(organization: string): Promise<BillingLink> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/billing/portal`,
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
          ...(change.agentWritesContext === undefined ? {} : { agent_writes_context: change.agentWritesContext }),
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
          ...(change.goal === undefined ? {} : { goal: change.goal }),
          ...(change.repos === undefined ? {} : { repos: change.repos }),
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

    /** Where an invite leads, to show before accepting it; reading it spends no use. */
    previewInvite(code: string): Promise<InvitePreview> {
      return answer(transport, { method: "GET", path: `/v1/invites/${part(code)}` });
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
          ...(change.visibility === undefined ? {} : { visibility: change.visibility }),
        },
      });
    },

    /** This person's direct messages in the organization, the latest first. */
    conversations(organization: string): Promise<ConversationPage> {
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/conversations` });
    },

    /** Starts direct messages with these people; with one person, finds the one there is. */
    startConversation(organization: string, members: string[], title?: string): Promise<Conversation> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/conversations`,
        body: { members, ...(title ? { title } : {}) },
      });
    },

    /** Asks the owner of a private room to let this person in. */
    askToEnter(channel: string, room: string, note?: string): Promise<RoomEntryRequest> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}/requests`,
        body: note ? { note } : {},
      });
    },

    /** What waits for the owner of this room. */
    roomRequests(channel: string, room: string): Promise<RoomEntryRequestPage> {
      return answer(transport, {
        method: "GET",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}/requests`,
      });
    },

    /** Asks into this person's rooms that wait for them, and their own not yet answered. */
    roomRequestsIn(organization: string): Promise<RoomEntryRequestPage> {
      return answer(transport, {
        method: "GET",
        path: `/v1/orgs/${part(organization)}/room-requests`,
      });
    },

    /** The owner lets `account` into a private room, asked or not. */
    letIn(channel: string, room: string, account: string): Promise<SharedRoom> {
      return answer(transport, {
        method: "PUT",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}/people/${part(account)}`,
      });
    },

    /** The owner says no to `account`, or takes back what they let in. */
    keepOut(channel: string, room: string, account: string): Promise<SharedRoom> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/channels/${part(channel)}/rooms/${part(room)}/people/${part(account)}`,
      });
    },

    /** The organization's connectors, and this person's own; never their keys (ADR 0030). */
    connectors(organization: string): Promise<ConnectorPage> {
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/connectors` });
    },

    /** Adds a connector: the organization's (owners and admins), or `personal`, this person's own. */
    addConnector(organization: string, connector: NewConnector): Promise<Connector> {
      return answer(transport, {
        method: "POST",
        path: `/v1/orgs/${part(organization)}/connectors`,
        body: {
          name: connector.name,
          title: connector.title,
          url: connector.url,
          ...(connector.token ? { token: connector.token } : {}),
          personal: connector.personal ?? false,
          ...(connector.search ? { search: connector.search } : {}),
        },
      });
    },

    /** Says which of a connector's tools a search of the context asks too; null for none. */
    setConnectorSearch(connector: string, search: ConnectorSearch | null): Promise<Connector> {
      return answer(transport, { method: "PATCH", path: `/v1/connectors/${part(connector)}`, body: { search } });
    },

    /** Removes a connector everywhere it was on. */
    removeConnector(connector: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/connectors/${part(connector)}` });
    },

    /** The organization's connectors turned on in this channel. */
    channelConnectors(channel: string): Promise<ChannelConnectors> {
      return answer(transport, { method: "GET", path: `/v1/channels/${part(channel)}/connectors` });
    },

    /** Turns one of the organization's connectors on for this channel's rooms. */
    turnOnConnector(channel: string, connector: string): Promise<ChannelConnectors> {
      return answer(transport, {
        method: "PUT",
        path: `/v1/channels/${part(channel)}/connectors/${part(connector)}`,
      });
    },

    /** Turns it off again; the channel's rooms lose its tools. */
    turnOffConnector(channel: string, connector: string): Promise<ChannelConnectors> {
      return answer(transport, {
        method: "DELETE",
        path: `/v1/channels/${part(channel)}/connectors/${part(connector)}`,
      });
    },

    /** Who called which connector from where; for owners and admins. */
    connectorCalls(organization: string, cursor?: string): Promise<ConnectorCallPage> {
      return answer(transport, {
        method: "GET",
        path: `/v1/orgs/${part(organization)}/connector-calls${cursor ? `?cursor=${part(cursor)}` : ""}`,
      });
    },

    /** Rooms that asked to use this person's own connectors, and what they answered. */
    connectorConsents(organization: string): Promise<ConnectorConsentPage> {
      return answer(transport, {
        method: "GET",
        path: `/v1/orgs/${part(organization)}/connector-consents`,
      });
    },

    /** The owner allows their connector in that room. */
    allowConnector(consent: string): Promise<ConnectorConsent> {
      return answer(transport, { method: "PUT", path: `/v1/connector-consents/${part(consent)}` });
    },

    /** The owner says no; the room's agent does without it. */
    declineConnector(consent: string): Promise<ConnectorConsent> {
      return answer(transport, { method: "DELETE", path: `/v1/connector-consents/${part(consent)}` });
    },

    /** How Plural answers when mentioned in the organization's chats (ADR 0033). */
    orgAssistant(organization: string): Promise<OrgAssistant> {
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/assistant` });
    },

    /** Owners and admins turn Plural on or off and give it a model key; the key is not read back. */
    updateOrgAssistant(organization: string, change: OrgAssistantUpdate): Promise<OrgAssistant> {
      return answer(transport, { method: "PATCH", path: `/v1/orgs/${part(organization)}/assistant`, body: change });
    },

    /** The organization's skills, for every room's agent (ADR 0031). */
    orgSkills(organization: string): Promise<HubSkillPage> {
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/skills` });
    },

    /** Adds one for the whole organization; owners and admins. */
    addOrgSkill(organization: string, skill: NewSkill): Promise<HubSkill> {
      return answer(transport, { method: "POST", path: `/v1/orgs/${part(organization)}/skills`, body: skill });
    },

    /** The channel's own skills, for its rooms. */
    channelSkills(channel: string): Promise<HubSkillPage> {
      return answer(transport, { method: "GET", path: `/v1/channels/${part(channel)}/skills` });
    },

    /** Adds one for this channel's rooms; its creator and admins. */
    addChannelSkill(channel: string, skill: NewSkill): Promise<HubSkill> {
      return answer(transport, { method: "POST", path: `/v1/channels/${part(channel)}/skills`, body: skill });
    },

    /** What a room's agent gets, and what its owner turned off. */
    roomSkills(channel: string, room: string): Promise<RoomSkills> {
      return answer(transport, { method: "GET", path: `/v1/channels/${part(channel)}/rooms/${part(room)}/skills` });
    },

    /** Adds one for this room alone; its owner. */
    addRoomSkill(channel: string, room: string, skill: NewSkill): Promise<HubSkill> {
      return answer(transport, { method: "POST", path: `/v1/channels/${part(channel)}/rooms/${part(room)}/skills`, body: skill });
    },

    /** The room's owner turns off a skill it inherits. */
    turnOffSkill(channel: string, room: string, skill: string): Promise<RoomSkills> {
      return answer(transport, { method: "PUT", path: `/v1/channels/${part(channel)}/rooms/${part(room)}/skills-off/${part(skill)}` });
    },

    /** Turns it back on. */
    turnOnSkill(channel: string, room: string, skill: string): Promise<RoomSkills> {
      return answer(transport, { method: "DELETE", path: `/v1/channels/${part(channel)}/rooms/${part(room)}/skills-off/${part(skill)}` });
    },

    /** Changes a skill's description or instructions. */
    updateSkill(skill: string, change: { description?: string; body?: string }): Promise<HubSkill> {
      return answer(transport, { method: "PATCH", path: `/v1/skills/${part(skill)}`, body: change });
    },

    /** Removes a skill from its level, and so from every room that had it. */
    removeSkill(skill: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/skills/${part(skill)}` });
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

    /**
     * What the caller sent, to follow: the state as the addressee left it, a snooze reading as seen.
     * Null from a hub that cannot list it yet, so the app leaves the section out.
     */
    async sentInbox(): Promise<InboxItem[] | null> {
      try {
        return await all<InboxItem>(transport, "/v1/inbox/sent");
      } catch (error) {
        if (error instanceof HubError && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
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

    // -- Profiles, presence, chat and topics (ADR 0026) ---------------------------------------------

    profile(): Promise<Profile> {
      return answer(transport, { method: "GET", path: "/v1/me/profile" });
    },

    updateProfile(change: ProfileChange): Promise<Profile> {
      const body: Record<string, unknown> = {};
      if (change.displayName !== undefined) body["display_name"] = change.displayName;
      if (change.avatar !== undefined) body["avatar"] = change.avatar;
      if (change.bannerColor !== undefined) body["banner_color"] = change.bannerColor;
      if (change.bannerImage !== undefined) body["banner_image"] = change.bannerImage;
      if (change.theme !== undefined) body["theme"] = change.theme;
      if (change.pronouns !== undefined) body["pronouns"] = change.pronouns;
      if (change.about !== undefined) body["about"] = change.about;
      if (change.customStatus !== undefined) body["custom_status"] = change.customStatus;
      return answer(transport, { method: "PATCH", path: "/v1/me/profile", body });
    },

    setPresence(presence: ChosenPresence): Promise<Profile> {
      return answer(transport, { method: "PUT", path: "/v1/me/presence", body: { presence } });
    },

    /** The profiles of an organization's members, with how each looks to this person now. */
    profiles(organization: string): Promise<Profile[]> {
      return all(transport, `/v1/orgs/${part(organization)}/profiles`);
    },

    /** How this person shows in one organization: the name they go by there, and more. */
    updateOrgProfile(organization: string, change: OrgProfileChange): Promise<OrgMember> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/orgs/${part(organization)}/me/profile`,
        body: change,
      });
    },

    /** Puts a picture, a voice message or a file on the hub, for a message to the channel. */
    upload(channel: string, file: NewAttachment): Promise<Attachment> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/attachments`,
        body: {
          kind: file.kind,
          name: file.name,
          mime: file.mime,
          data: file.data,
          ...(file.width ? { width: file.width } : {}),
          ...(file.height ? { height: file.height } : {}),
          ...(file.durationS !== undefined ? { duration_s: file.durationS } : {}),
          ...(file.waveform ? { waveform: file.waveform } : {}),
        },
      });
    },

    /** `latest` gives the last version of the file it is of (ADR 0062); a message shows what was sent. */
    attachment(id: string, latest = false): Promise<AttachmentData> {
      return answer(transport, { method: "GET", path: `/v1/attachments/${part(id)}${latest ? "?latest=1" : ""}` });
    },

    /**
     * What happened in an organization since `after`; without it, only where the stream is now.
     * The hub waits up to `wait` seconds (25 by default) for something to happen.
     */
    events(organization: string, after?: string, wait?: number): Promise<HubEventPage> {
      const path = `/v1/orgs/${part(organization)}/events`;
      const query = after === undefined ? "" : `?after=${part(after)}${wait === undefined ? "" : `&wait=${wait}`}`;
      return answer(transport, { method: "GET", path: `${path}${query}` });
    },

    /** The newest page of a channel's chat, oldest first; `before` asks for the page older than one. */
    messages(channel: string, before?: string | null): Promise<MessagePage> {
      const path = `/v1/channels/${part(channel)}/messages`;
      return answer(transport, { method: "GET", path: before ? `${path}?before=${part(before)}` : path });
    },

    send(channel: string, message: NewMessage, idempotencyKey: string): Promise<ChatMessage> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/messages`,
        body: wire(message),
        idempotencyKey,
      });
    },

    /** Says this person is typing; it lapses on its own after a few seconds. */
    typing(channel: string, topic?: string | null): Promise<void> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/typing`,
        body: topic ? { topic_id: topic } : {},
      });
    },

    async topics(channel: string): Promise<Topic[]> {
      const page = await answer<{ items: Topic[] }>(transport, {
        method: "GET",
        path: `/v1/channels/${part(channel)}/topics`,
      });
      return page.items;
    },

    createTopic(channel: string, topic: NewTopic, idempotencyKey: string): Promise<Topic> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/topics`,
        body: {
          title: topic.title,
          ...(topic.fromMessage ? { from_message: topic.fromMessage } : {}),
          ...(topic.body ? { body: topic.body } : {}),
        },
        idempotencyKey,
      });
    },

    updateTopic(topic: string, change: { title?: string; archived?: boolean }): Promise<Topic> {
      return answer(transport, { method: "PATCH", path: `/v1/topics/${part(topic)}`, body: change });
    },

    /** Deletes a topic for good with its messages; the message it started from stays. */
    deleteTopic(topic: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/topics/${part(topic)}` });
    },

    topicMessages(topic: string, before?: string | null): Promise<MessagePage> {
      const path = `/v1/topics/${part(topic)}/messages`;
      return answer(transport, { method: "GET", path: before ? `${path}?before=${part(before)}` : path });
    },

    sendInTopic(topic: string, message: NewMessage, idempotencyKey: string): Promise<ChatMessage> {
      return answer(transport, {
        method: "POST",
        path: `/v1/topics/${part(topic)}/messages`,
        body: wire(message),
        idempotencyKey,
      });
    },

    editMessage(message: string, body: string): Promise<ChatMessage> {
      return answer(transport, { method: "PATCH", path: `/v1/messages/${part(message)}`, body: { body } });
    },

    /** The author or a manager deletes it; it keeps its place with the text gone. */
    deleteMessage(message: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/messages/${part(message)}` });
    },

    react(message: string, emoji: string, on: boolean): Promise<ChatMessage> {
      return answer(transport, {
        method: "POST",
        path: `/v1/messages/${part(message)}/reactions`,
        body: { emoji, on },
      });
    },

    // -- Context (ADR 0027) ---------------------------------------------------------------------------

    /** The organization's own context (`channel` omitted) or a channel's, by status. */
    async context(scope: { organization: string } | { channel: string }, status: ContextStatus = "active"): Promise<ContextEntry[]> {
      const base = "organization" in scope ? `/v1/orgs/${part(scope.organization)}/context` : `/v1/channels/${part(scope.channel)}/context`;
      const page = await answer<{ items: ContextEntry[] }>(transport, { method: "GET", path: status === "active" ? base : `${base}?status=${status}` });
      return page.items;
    },

    addContext(scope: { organization: string } | { channel: string }, entry: NewContextEntry, idempotencyKey: string): Promise<ContextEntry> {
      const path = "organization" in scope ? `/v1/orgs/${part(scope.organization)}/context` : `/v1/channels/${part(scope.channel)}/context`;
      return answer(transport, {
        method: "POST",
        path,
        body: {
          title: entry.title ?? "",
          body: entry.body ?? "",
          ...(entry.icon ? { icon: entry.icon } : {}),
          ...(entry.parentId ? { parent_id: entry.parentId } : {}),
          ...(entry.position !== undefined ? { position: entry.position } : {}),
          ...(entry.pinned ? { pinned: true } : {}),
          ...(entry.source ? { source: entry.source } : {}),
          ...(entry.proposed ? { proposed: true } : {}),
        },
        idempotencyKey,
      });
    },

    changeContext(entry: string, change: ContextChange): Promise<ContextEntry> {
      return answer(transport, { method: "PATCH", path: `/v1/context/${part(entry)}`, body: change });
    },

    /** Deletes a page put away, or a suggestion, for good with the pages under it. */
    deleteContext(entry: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/context/${part(entry)}` });
    },

    /** Every version of an entry, newest first. */
    async contextHistory(entry: string): Promise<ContextRevision[]> {
      const page = await answer<{ items: ContextRevision[] }>(transport, { method: "GET", path: `/v1/context/${part(entry)}/history` });
      return page.items;
    },

    /** Active entries of the organization and its channels, or of the organization and one channel. */
    searchContext(organization: string, query: string, channel?: string | null): Promise<ContextSearchPage> {
      const q = `q=${encodeURIComponent(query)}${channel ? `&channel=${part(channel)}` : ""}`;
      return answer(transport, { method: "GET", path: `/v1/orgs/${part(organization)}/context/search?${q}` });
    },

    // -- Tasks (ADR 0057) ---------------------------------------------------------------------------

    /** A page of a channel's tasks, newest first, with how many each list holds. */
    tasks(channel: string, asked: TaskQuery = {}): Promise<TeamTaskPage> {
      const params = new URLSearchParams();
      if (asked.query) params.set("q", asked.query);
      else params.set("list", asked.list ?? "now");
      if (asked.mine) params.set("mine", "1");
      if (asked.repo) params.set("repo", asked.repo);
      if (asked.cursor) params.set("cursor", asked.cursor);
      if (asked.limit !== undefined) params.set("limit", String(asked.limit));
      return answer(transport, { method: "GET", path: `/v1/channels/${part(channel)}/tasks?${params}` });
    },

    /** What the caller's inbox shows of tasks, in every organization: offered to them, to be looked at, and news; null from a hub that cannot say. */
    async taskInbox(): Promise<TeamTaskInbox | null> {
      try {
        return await answer<TeamTaskInbox>(transport, { method: "GET", path: "/v1/tasks/inbox" });
      } catch (error) {
        if (error instanceof HubError && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
    },

    task(task: string): Promise<TeamTask> {
      return answer(transport, { method: "GET", path: `/v1/tasks/${part(task)}` });
    },

    addTask(channel: string, task: NewTask, idempotencyKey: string): Promise<TeamTask> {
      return answer(transport, {
        method: "POST",
        path: `/v1/channels/${part(channel)}/tasks`,
        body: {
          title: task.title,
          text: task.text ?? "",
          ...(task.repo ? { repo: task.repo } : {}),
          ...(task.writtenBy ? { written_by: task.writtenBy } : {}),
          ...(task.proposed ? { proposed: true } : {}),
          ...(task.shelf ? { shelf: task.shelf } : {}),
          ...(task.offerTo ? { offer_to: task.offerTo } : {}),
          ...(task.after?.length ? { after: task.after } : {}),
          ...(task.files?.length ? { files: task.files.map(taskFile) } : {}),
        },
        idempotencyKey,
      });
    },

    changeTask(task: string, change: TaskChange): Promise<TeamTask> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/tasks/${part(task)}`,
        body: {
          text_version: change.textVersion,
          ...(change.title === undefined ? {} : { title: change.title }),
          ...(change.text === undefined ? {} : { text: change.text }),
          ...(change.repo === undefined ? {} : { repo: change.repo }),
          ...(change.after === undefined ? {} : { after: change.after }),
        },
      });
    },

    /** Any member adds a file, until the task is closed. The same one twice is there once. */
    addTaskFile(task: string, file: NewTaskFile): Promise<TeamTask> {
      return answer(transport, { method: "POST", path: `/v1/tasks/${part(task)}/files`, body: taskFile(file) });
    },

    /** For good: who added it, who wrote the task and an admin may. */
    removeTaskFile(task: string, file: string): Promise<TeamTask> {
      return answer(transport, { method: "DELETE", path: `/v1/tasks/${part(task)}/files/${part(file)}` });
    },

    /** Which events of the channel's repositories suggest tasks in it (ADR 0061); null from a hub that cannot. */
    async taskWatches(channel: string): Promise<TaskWatchPage | null> {
      try {
        return await answer<TaskWatchPage>(transport, { method: "GET", path: `/v1/channels/${part(channel)}/watches` });
      } catch (error) {
        if (error instanceof HubError && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
    },

    /** Only an owner or admin may. GitHub still has to be told of `hook`: in the app on a computer, `daemon.watchEvents` does both. */
    watchEvents(channel: string, watch: TaskWatchPut): Promise<TaskWatchSaved> {
      return answer(transport, { method: "PUT", path: `/v1/channels/${part(channel)}/watches`, body: watch });
    },

    unwatchEvents(watch: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/watches/${part(watch)}` });
    },

    linkTask(task: string, links: TaskLinks): Promise<TeamTask> {
      return answer(transport, {
        method: "PATCH",
        path: `/v1/tasks/${part(task)}/links`,
        body: {
          ...(links.roomId === undefined ? {} : { room_id: links.roomId }),
          ...(links.branch === undefined ? {} : { branch: links.branch }),
          ...(links.pullRequest === undefined ? {} : { pull_request: links.pullRequest }),
        },
      });
    },

    /** The work on a task told in chapters (ADR 0060); null when it was not, and from a hub that keeps no stories. */
    async taskStory(task: string): Promise<TaskStory | null> {
      try {
        return await answer<TaskStory>(transport, { method: "GET", path: `/v1/tasks/${part(task)}/story` });
      } catch (error) {
        if (error instanceof HubError && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
    },

    tellTask(task: string, story: TaskStory): Promise<TaskStory> {
      return answer(transport, { method: "PUT", path: `/v1/tasks/${part(task)}/story`, body: story });
    },

    actOnTask(task: string, choice: TaskChoice, idempotencyKey: string): Promise<TeamTask> {
      return answer(transport, {
        method: "POST",
        path: `/v1/tasks/${part(task)}/actions`,
        body: taskAction(choice),
        idempotencyKey,
      });
    },

    // -- Files of a channel (ADR 0062) ----------------------------------------------------------------

    /** What came with messages, tasks and pages, and what was added; null from a hub that has no files. */
    async files(channel: string, asked: FileQuery = {}): Promise<ChannelFilePage | null> {
      const params = new URLSearchParams();
      if (asked.query) params.set("q", asked.query);
      if (asked.madeBy) params.set("made_by", asked.madeBy);
      if (asked.cursor) params.set("cursor", asked.cursor);
      params.set("limit", String(asked.limit ?? 50));
      try {
        return await answer<ChannelFilePage>(transport, { method: "GET", path: `/v1/channels/${part(channel)}/files?${params}` });
      } catch (error) {
        if (error instanceof HubError && (error.status === 404 || error.status === 405)) return null;
        throw error;
      }
    },

    file(file: string): Promise<ChannelFileDetail> {
      return answer(transport, { method: "GET", path: `/v1/files/${part(file)}` });
    },

    /** Puts an upload among the channel's files. The same one twice is there once. */
    addFile(channel: string, attachment: string): Promise<ChannelFileDetail> {
      return answer(transport, { method: "POST", path: `/v1/channels/${part(channel)}/files`, body: { attachment } });
    },

    addFileVersion(file: string, version: NewFileVersion): Promise<ChannelFileDetail> {
      return answer(transport, {
        method: "POST",
        path: `/v1/files/${part(file)}/versions`,
        body: { attachment: version.attachment, base_version: version.baseVersion, ...(version.resolves?.length ? { resolves: version.resolves } : {}) },
      });
    },

    /** For good, with its versions: who added it or an admin, and only when no message, page or task has it. */
    deleteFile(file: string): Promise<void> {
      return answer(transport, { method: "DELETE", path: `/v1/files/${part(file)}` });
    },

    addFileNote(file: string, note: NewFileNote, idempotencyKey: string): Promise<ChannelFileDetail> {
      return answer(transport, {
        method: "POST",
        path: `/v1/files/${part(file)}/notes`,
        body: { version: note.version, body: note.body, ...(note.quote ? { quote: note.quote } : {}), ...(note.point ? { point: note.point } : {}) },
        idempotencyKey,
      });
    },

    resolveFileNote(file: string, note: string, resolved: boolean): Promise<ChannelFileDetail> {
      return answer(transport, { method: "PATCH", path: `/v1/files/${part(file)}/notes/${part(note)}`, body: { resolved } });
    },

    deleteFileNote(file: string, note: string): Promise<ChannelFileDetail> {
      return answer(transport, { method: "DELETE", path: `/v1/files/${part(file)}/notes/${part(note)}` });
    },
  };
}

const taskFile = (file: NewTaskFile) => ({ id: file.id, ...(file.madeBy ? { made_by: file.madeBy } : {}) });

function wire(message: NewMessage): Record<string, unknown> {
  return {
    body: message.body,
    ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    ...(message.mentions?.length ? { mentions: message.mentions } : {}),
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
  };
}
