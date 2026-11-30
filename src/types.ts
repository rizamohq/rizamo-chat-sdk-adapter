import type { Logger } from "chat";
import type { Rizamo, RizamoClient } from "rizamo";

/**
 * A credential as a string, or a function that returns it. A function is called again on every request, so a key or
 * secret can rotate (Vercel Connect, a secrets manager) without restarting the bot.
 */
export type Resolvable = string | (() => string | Promise<string>);

/** A Rizamo network key, such as `instagram` or `google` (Google Business Profile). */
export type RizamoNetwork = Rizamo.Network;

/** A thread's kind in Rizamo: a comment thread, private messages with one person, or a Google Business Profile review. */
export type RizamoThreadKind = Rizamo.Thread.Kind;

/** What a Chat SDK thread id carries: `rizamo:{accountId}:{network}:{kind}:{threadId}`. */
export interface RizamoThreadId {
  /** The account in Rizamo (`acc_`): the Chat SDK channel. */
  accountId: string;
  network: RizamoNetwork;
  kind: RizamoThreadKind;
  /** The thread in Rizamo (`thr_`). */
  threadId: string;
}

/** A person as Rizamo's events name them. LinkedIn gives no handle; an anonymous Google reviewer has no name. */
export interface RizamoPerson {
  name: string;
  handle: string;
}

/** The ids every inbox event carries, to fetch the rest with the API. */
type InboxEventFacts = {
  threadId: string;
  messageId: string;
  network: RizamoNetwork;
  accountId: string;
  /** The post the comment is on (`npost_`), when Rizamo has listed it. Null for messages and reviews. */
  networkPostId: string | null;
  /** The Rizamo post (`post_`), when the post went out through Rizamo. */
  postId: string | null;
};

/** `comment.received`: a comment, or a reply under one, from someone else. */
export type CommentReceivedData = InboxEventFacts & {
  kind: "comment";
  author: RizamoPerson | null;
  text: string;
  /** Under another comment, not the thread's first. */
  reply: boolean;
  hidden: boolean;
};

/** `message.received`: a private message to the account (Instagram, Facebook). */
export type MessageReceivedData = InboxEventFacts & {
  kind: "dm";
  author: RizamoPerson | null;
  text: string;
};

/** `review.received`: a Google Business Profile review. */
export type ReviewReceivedData = InboxEventFacts & {
  kind: "review";
  author: RizamoPerson;
  /** 1 to 5, or null when Google gives none. */
  rating: number | null;
  /** Empty for stars alone. */
  text: string;
};

/** `review.updated`: the reviewer changed the review, or Google decided on the business's reply. */
export type ReviewUpdatedData = ReviewReceivedData & {
  changed: Array<"text" | "rating" | "reply">;
  replyState?: "approved" | "rejected";
  replyIssue?: string | null;
};

/** `message.sent`: a reply from Rizamo is on the network (by a person, an API key, an agent or an automation). */
export type MessageSentData = InboxEventFacts & {
  kind: RizamoThreadKind;
  to: RizamoPerson | null;
  text: string;
};

/** Any event Rizamo sends, as `GET /v1/events` gives it. Types the adapter does not route keep their `data` as it came. */
export interface RizamoEvent {
  id: string;
  type: string;
  at: string;
  actor: Rizamo.Actor | null;
  summary: string;
  resource: { type: string; id: string };
  data: Record<string, unknown>;
}

type EventOf<T extends string, D> = Omit<RizamoEvent, "type" | "data"> & { type: T; data: D };

/** The events the adapter turns into Chat SDK messages. */
export type RizamoInboxEvent =
  | EventOf<"comment.received", CommentReceivedData>
  | EventOf<"message.received", MessageReceivedData>
  | EventOf<"review.received", ReviewReceivedData>
  | EventOf<"review.updated", ReviewUpdatedData>;

/** `message.raw` of every message the adapter makes: the webhook event it came in, or the API's message. */
export type RizamoRawMessage =
  | { source: "webhook"; event: RizamoInboxEvent }
  | { source: "api"; message: Rizamo.Message; thread?: Rizamo.Thread; threadId: string };

export interface RizamoAdapterConfig {
  /** An API key with `inbox:read` and `inbox:write`. Defaults to `RIZAMO_API_KEY`. */
  apiKey?: Resolvable;
  /** The webhook endpoint's signing secret (`whsec_...`). Defaults to `RIZAMO_WEBHOOK_SECRET`. */
  webhookSecret?: Resolvable;
  /** Defaults to `RIZAMO_BASE_URL`, then `https://api.rizamo.com/v1`. */
  baseUrl?: string;
  /** Your own client from the `rizamo` SDK, configured as you like. Takes the place of `apiKey` and `baseUrl`. */
  client?: RizamoClient;
  /** The bot's name in Chat SDK. Replies always go out as the account. Defaults to `rizamo`. */
  userName?: string;
  /** Called with every verified event, the ones the adapter does not route too, such as `message.sent`. */
  onEvent?: (event: RizamoEvent) => void | Promise<void>;
  logger?: Logger;
}
