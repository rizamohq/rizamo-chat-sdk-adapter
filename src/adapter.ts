import { AdapterError, extractFiles, ValidationError } from "@chat-adapter/shared";
import {
  type Adapter,
  type AdapterPostableMessage,
  type Attachment,
  type Author,
  type ChannelInfo,
  type ChatInstance,
  ConsoleLogger,
  type EmojiValue,
  type FetchOptions,
  type FetchResult,
  type FormattedContent,
  type Logger,
  Message,
  type MessageSubject,
  type RawMessage,
  type StreamChunk,
  type StreamOptions,
  type ThreadInfo,
  type WebhookOptions,
} from "chat";
import { type Rizamo, RizamoClient } from "rizamo";
import { toAdapterError, RizamoApiError } from "./errors.js";
import { RizamoFormatConverter } from "./format.js";
import { replyProblem } from "./rules.js";
import { ADAPTER_NAME, accountIdFromChannelId, channelIdFromThreadId, decodeThreadId, encodeThreadId } from "./thread-id.js";
import type { Resolvable, RizamoAdapterConfig, RizamoEvent, RizamoInboxEvent, RizamoPerson, RizamoRawMessage, RizamoThreadId } from "./types.js";
import { verifyRizamoWebhook } from "./webhook.js";

/** The emoji that stand for a like, the one reaction Rizamo sends (on Facebook and LinkedIn Pages' comments). */
const LIKES: ReadonlySet<string> = new Set(["thumbs_up", "+1", "like", "\u{1F44D}"]);
/** The most messages Rizamo returns from one thread at once. */
const PAGE_MAX = 500;
const PAGE_DEFAULT = 50;

const resolve = async (value: Resolvable | undefined): Promise<string | undefined> => (typeof value === "function" ? await value() : value);

const actorName = (actor: Rizamo.Actor): string => (actor.type === "agent" && actor.onBehalfOf?.name ? `${actor.onBehalfOf.name} via ${actor.name}` : actor.name);

/** A person who wrote in, as a Chat SDK author. Ids carry the network, since a handle is only unique on its own network. */
function personAuthor(person: RizamoPerson | null | undefined, network: string): Author {
  const name = person?.name ?? "";
  const handle = person?.handle ?? "";
  const userName = handle.replace(/^@/, "") || name || "unknown";
  return { userId: `${network}:${handle || name || "unknown"}`, userName, fullName: name || userName, isBot: false, isMe: false };
}

function isInboxEvent(event: RizamoEvent): event is RizamoInboxEvent {
  const data = event.data;
  const known = event.type === "comment.received" || event.type === "message.received" || event.type === "review.received" || event.type === "review.updated";
  return known && typeof data.threadId === "string" && typeof data.messageId === "string" && typeof data.accountId === "string" && typeof data.network === "string";
}

function isEvent(value: unknown): value is RizamoEvent {
  const event = value as RizamoEvent | null;
  return typeof event === "object" && event !== null && typeof event.id === "string" && typeof event.type === "string" && typeof event.at === "string" && typeof event.data === "object" && event.data !== null;
}

/**
 * Chat SDK over Rizamo's inbox. A thread is a Rizamo thread: one comment with the replies under it, private messages with
 * one person (Instagram, Facebook), or a Google Business Profile review. A channel is the account it belongs to.
 * Messages come in through Rizamo's signed webhooks and go out through Rizamo's API, as the account.
 */
export class RizamoAdapter implements Adapter<RizamoThreadId, RizamoRawMessage> {
  readonly name = ADAPTER_NAME;
  readonly userName: string;
  /** Rizamo keeps every thread's messages, so Chat SDK does not need to. */
  readonly persistThreadHistory = false;
  /** Rizamo's API client: everything the adapter does not cover, such as listing open threads or hiding a comment. */
  readonly client: RizamoClient;

  private chat: ChatInstance | null = null;
  private logger: Logger;
  private readonly webhookSecret: Resolvable | undefined;
  private readonly onEvent: RizamoAdapterConfig["onEvent"];
  private readonly converter = new RizamoFormatConverter();

  constructor(config: RizamoAdapterConfig = {}) {
    this.userName = config.userName ?? ADAPTER_NAME;
    this.logger = config.logger ?? new ConsoleLogger("info", ADAPTER_NAME);
    this.webhookSecret = config.webhookSecret;
    this.onEvent = config.onEvent;
    // The SDK reads `apiKey` again on every request, so a function form rotates without a restart.
    this.client = config.client ?? new RizamoClient({ apiKey: config.apiKey, ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}) });
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
    this.logger = chat.getLogger(ADAPTER_NAME);
  }

  // Webhooks

  /**
   * Takes one delivery from a Rizamo webhook endpoint: checks its signature on the raw body, answers 401 when it does
   * not match, and hands comments, messages and reviews to Chat SDK. Answers at once; handlers run in `waitUntil`.
   */
  async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    const body = await request.text();
    const secret = await resolve(this.webhookSecret);
    if (!secret) {
      this.logger.error("No webhook secret: pass webhookSecret or set RIZAMO_WEBHOOK_SECRET. Every delivery is refused until then.");
      return new Response("Webhook secret not configured", { status: 401 });
    }
    const check = await verifyRizamoWebhook({ secret, headers: request.headers, body });
    if (!check.ok) {
      this.logger.warn(`Refused a webhook delivery: ${check.reason}`);
      return new Response("Invalid signature", { status: 401 });
    }
    let event: unknown;
    try {
      event = JSON.parse(body);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    if (!isEvent(event)) return new Response("Not a Rizamo event", { status: 400 });
    if (!this.chat) {
      this.logger.error("Adapter not initialized: register it in new Chat({ adapters }) before webhooks arrive.");
      return new Response("Adapter not initialized", { status: 500 });
    }
    this.route(this.chat, event, options);
    if (this.onEvent) this.background(this.onEvent, event, options);
    return new Response("OK", { status: 200 });
  }

  private route(chat: ChatInstance, event: RizamoEvent, options?: WebhookOptions): void {
    if (!isInboxEvent(event)) return;
    const threadId = this.threadIdOf(event);
    const message = async () => this.parseMessage({ source: "webhook", event });
    if (event.type === "review.updated") {
      // The reviewer changed the review. Google's decision on the business's reply changes no message: see `onEvent`.
      if (event.data.changed?.some((c) => c === "text" || c === "rating")) void chat.processMessageUpdated({ adapter: this, threadId, message }, options);
      return;
    }
    void chat.processMessage(this, threadId, message, options);
  }

  private background(run: (event: RizamoEvent) => void | Promise<void>, event: RizamoEvent, options?: WebhookOptions): void {
    const task = (async () => run(event))().catch((error: unknown) => this.logger.error("onEvent failed", { error, eventId: event.id }));
    options?.waitUntil?.(task);
  }

  private threadIdOf(event: RizamoInboxEvent): string {
    const { accountId, network, threadId } = event.data;
    const kind = event.type === "comment.received" ? "comment" : event.type === "message.received" ? "dm" : "review";
    return encodeThreadId({ accountId, network, kind, threadId });
  }

  // Messages

  /** A Chat SDK message from a webhook event or from the API's message. */
  parseMessage(raw: RizamoRawMessage): Message<RizamoRawMessage> {
    if (raw.source === "webhook") {
      const { event } = raw;
      const text = event.data.text ?? "";
      return new Message<RizamoRawMessage>({
        id: event.data.messageId,
        threadId: this.threadIdOf(event),
        text,
        formatted: this.converter.toAst(text),
        raw,
        author: personAuthor(event.data.author, event.data.network),
        // Rizamo's inbox holds what is addressed to the account: comments on its posts, messages to it, reviews of it.
        isMention: true,
        metadata: { dateSent: new Date(event.at), edited: event.type === "review.updated", ...(event.type === "review.updated" ? { editedAt: new Date(event.at) } : {}) },
        attachments: [],
      });
    }
    const { message, thread, threadId } = raw;
    const network = thread?.network ?? decodeThreadId(threadId).network;
    const outbound = message.direction === "out";
    return new Message<RizamoRawMessage>({
      id: message.id,
      threadId,
      text: message.text,
      formatted: this.converter.toAst(message.text),
      raw,
      author: outbound ? this.accountAuthor(message, thread) : personAuthor(message.author ?? thread?.contact, network),
      isMention: outbound ? undefined : true,
      metadata: { dateSent: new Date(message.at), edited: false },
      attachments: !outbound && thread?.kind === "review" ? this.reviewMedia(thread) : [],
    });
  }

  /** What the account sent, through Rizamo or the network's own app. The bot speaks as the account, so it is the bot's. */
  private accountAuthor(message: Rizamo.Message, thread: Rizamo.Thread | undefined): Author {
    const by = message.sentBy;
    return {
      userId: thread ? `${thread.network}:${thread.accountId}` : this.userName,
      userName: this.userName,
      fullName: by ? actorName(by) : this.userName,
      isBot: by ? by.type !== "user" : "unknown",
      isMe: true,
    };
  }

  private reviewMedia(thread: Rizamo.Thread): Attachment[] {
    return (thread.review?.media ?? []).map((m) => ({ type: m.type === "video" ? "video" : "image", url: m.url }));
  }

  /**
   * Replies as the account: publicly under the comment, as a private message, or as the business's reply to a review
   * (which replaces the one before). Text only: Markdown is flattened to plain text, and files are refused.
   */
  async postMessage(threadId: string, message: AdapterPostableMessage): Promise<RawMessage<RizamoRawMessage>> {
    const target = this.decodeThreadId(threadId);
    if (extractFiles(message).length > 0) {
      throw new ValidationError(ADAPTER_NAME, "Rizamo replies are text only: send a link to the file instead.");
    }
    const text = this.converter.renderPostable(message);
    const problem = replyProblem(target, text);
    if (problem) throw new ValidationError(ADAPTER_NAME, problem);
    const sent = await this.call({ type: "thread", id: target.threadId }, () =>
      this.client.inbox.reply({ id: target.threadId, text }, { idempotencyKey: crypto.randomUUID() }),
    );
    if (sent.delivery === "failed") {
      throw new RizamoApiError(sent.deliveryError ?? "The network did not take the reply.", "delivery_failed", undefined, undefined);
    }
    return { id: sent.id, threadId, raw: { source: "api", message: sent, threadId } };
  }

  /**
   * Only a review's reply can change: replying again replaces it, and Google checks it again. Comments and messages
   * cannot be edited once sent.
   */
  async editMessage(threadId: string, _messageId: string, message: AdapterPostableMessage): Promise<RawMessage<RizamoRawMessage>> {
    const target = this.decodeThreadId(threadId);
    if (target.kind !== "review") {
      throw new ValidationError(ADAPTER_NAME, "Rizamo cannot edit a reply once it is sent. Only a review's reply changes, by replying again.");
    }
    return this.postMessage(threadId, message);
  }

  /**
   * Deletes a comment from its network, with the replies under it: one of the account's own replies, or someone else's
   * comment where the network allows it (Instagram, Facebook and LinkedIn Pages). Deleting a thread's first comment
   * removes the thread. On a review, takes the business's reply off. Messages cannot be deleted.
   */
  async deleteMessage(threadId: string, messageId: string): Promise<void> {
    const { threadId: id } = this.decodeThreadId(threadId);
    await this.call({ type: "message", id: messageId }, () => this.client.inbox.deleteComment({ id, messageId }));
  }

  /** A like on a comment, as the Facebook or LinkedIn Page: the one reaction Rizamo sends. */
  async addReaction(threadId: string, messageId: string, emoji: EmojiValue | string): Promise<void> {
    this.likeOnly(emoji);
    await this.likeComment(threadId, messageId, true);
  }

  async removeReaction(threadId: string, messageId: string, emoji: EmojiValue | string): Promise<void> {
    this.likeOnly(emoji);
    await this.likeComment(threadId, messageId, false);
  }

  private likeOnly(emoji: EmojiValue | string): void {
    const name = typeof emoji === "string" ? emoji : emoji.name;
    if (!LIKES.has(name)) throw new ValidationError(ADAPTER_NAME, `Rizamo reacts to comments with a like only (thumbs_up), not "${name}".`);
  }

  /** Rizamo has no typing indicator. */
  async startTyping(_threadId: string): Promise<void> {}

  /**
   * Networks show a reply once, whole: the stream is gathered, then sent as one reply. A turn cancelled before the
   * stream ends sends nothing, since half a sentence would go out in public.
   */
  async stream(threadId: string, textStream: AsyncIterable<string | StreamChunk>, options?: StreamOptions): Promise<RawMessage<RizamoRawMessage>> {
    let text = "";
    for await (const chunk of textStream) {
      if (typeof chunk === "string") text += chunk;
      else if (chunk.type === "markdown_text") text += chunk.text;
    }
    if (options?.signal?.aborted) throw new AdapterError("The reply was cancelled before it was complete, so nothing was sent.", ADAPTER_NAME, "aborted");
    return this.postMessage(threadId, { markdown: text });
  }

  /** Marks the thread read in Rizamo's inbox. */
  async markAsRead(threadId: string): Promise<void> {
    await this.updateThread(threadId, { unread: false });
  }

  // History

  /**
   * A thread's messages, oldest first in each page. Backward (the default) gives the newest `limit`, and `nextCursor`
   * the ones before them; forward reads from the first message on.
   */
  async fetchMessages(threadId: string, options: FetchOptions = {}): Promise<FetchResult<RizamoRawMessage>> {
    const { threadId: id } = this.decodeThreadId(threadId);
    const limit = Math.min(Math.max(options.limit ?? PAGE_DEFAULT, 1), PAGE_MAX);
    if (options.direction === "forward") {
      const page = await this.call({ type: "thread", id }, () => this.client.inbox.get({ id }));
      const start = options.cursor ? page.messages.findIndex((m) => m.id === options.cursor) + 1 : 0;
      if (options.cursor && start === 0) throw new ValidationError(ADAPTER_NAME, `Cursor "${options.cursor}" is no message of this thread.`);
      const shown = page.messages.slice(start, start + limit);
      const more = start + limit < page.messages.length;
      return { messages: shown.map((message) => this.parseMessage({ source: "api", message, thread: page.thread, threadId })), nextCursor: more ? shown.at(-1)?.id : undefined };
    }
    const page = await this.call({ type: "thread", id }, () => this.client.inbox.get({ id, limit, ...(options.cursor ? { before: options.cursor } : {}) }));
    return {
      messages: page.messages.map((message) => this.parseMessage({ source: "api", message, thread: page.thread, threadId })),
      nextCursor: page.nextCursor ?? undefined,
    };
  }

  async fetchMessage(threadId: string, messageId: string): Promise<Message<RizamoRawMessage> | null> {
    const { threadId: id } = this.decodeThreadId(threadId);
    const page = await this.call({ type: "thread", id }, () => this.client.inbox.get({ id }));
    const message = page.messages.find((m) => m.id === messageId);
    return message ? this.parseMessage({ source: "api", message, thread: page.thread, threadId }) : null;
  }

  /** The thread as Rizamo has it (`metadata.thread`): status, assignee, contact, a message's reply window, a review's stars. */
  async fetchThread(threadId: string): Promise<ThreadInfo> {
    const { threadId: id, kind } = this.decodeThreadId(threadId);
    const page = await this.call({ type: "thread", id }, () => this.client.inbox.get({ id, limit: 1 }));
    return { id: threadId, channelId: channelIdFromThreadId(threadId), isDM: kind === "dm", metadata: { thread: page.thread } };
  }

  /** The account: its handle as the channel's name, the rest in `metadata.account`. Needs `accounts:read`. */
  async fetchChannelInfo(channelId: string): Promise<ChannelInfo> {
    const accountId = accountIdFromChannelId(channelId);
    const account = await this.call({ type: "account", id: accountId }, () => this.client.accounts.get({ id: accountId }));
    return { id: channelId, name: account.handle, isDM: false, metadata: { account } };
  }

  /**
   * What a comment is about: the post it is on (`GET /v1/network-posts/{id}`, which needs `posts:read`). Null for
   * messages and reviews, for a post Rizamo has not listed yet, and when the call fails.
   */
  async fetchSubject(raw: RizamoRawMessage): Promise<MessageSubject | null> {
    const networkPostId = raw.source === "webhook" ? raw.event.data.networkPostId : raw.thread?.networkPostId;
    if (!networkPostId) return null;
    try {
      const post = await this.client.networkPosts.get({ id: networkPostId });
      const caption = post.caption ?? "";
      return {
        id: post.id,
        type: "post",
        title: caption.split("\n")[0]?.slice(0, 120) || undefined,
        description: caption || undefined,
        url: post.url ?? undefined,
        status: post.deletedAt ? "deleted" : "published",
        raw: post,
      };
    } catch (error) {
      this.logger.debug("Could not read the comment's post", { networkPostId, error });
      return null;
    }
  }

  // Thread ids

  encodeThreadId(data: RizamoThreadId): string {
    return encodeThreadId(data);
  }

  decodeThreadId(threadId: string): RizamoThreadId {
    return decodeThreadId(threadId);
  }

  channelIdFromThreadId(threadId: string): string {
    return channelIdFromThreadId(threadId);
  }

  /** Instagram and Facebook private messages are DMs; comment threads and reviews are not. */
  isDM(threadId: string): boolean {
    try {
      return decodeThreadId(threadId).kind === "dm";
    } catch {
      return false;
    }
  }

  /** The Chat SDK thread id of a thread from Rizamo's API, such as one `client.inbox.list()` returns. */
  threadIdFor(thread: Pick<Rizamo.Thread, "id" | "accountId" | "network" | "kind">): string {
    return encodeThreadId({ accountId: thread.accountId, network: thread.network, kind: thread.kind, threadId: thread.id });
  }

  renderFormatted(content: FormattedContent): string {
    return this.converter.fromAst(content);
  }

  // Rizamo's inbox, by Chat SDK thread id

  /** Marks a thread done or open, read or unread, or hands it to a teammate (`assigneeId`, a `user_` id; null unassigns). */
  async updateThread(threadId: string, changes: { status?: "open" | "done"; unread?: boolean; assigneeId?: string | null }): Promise<Rizamo.Thread> {
    const { threadId: id } = this.decodeThreadId(threadId);
    return this.call({ type: "thread", id }, () => this.client.inbox.update({ id, ...changes }));
  }

  /** Hides a comment on its network, or shows it again with `hidden: false`. Not on LinkedIn or YouTube, nor the account's own. */
  async hideComment(threadId: string, messageId: string, hidden = true): Promise<Rizamo.Message> {
    const { threadId: id } = this.decodeThreadId(threadId);
    return this.call({ type: "message", id: messageId }, () => this.client.inbox.hideComment({ id, messageId, hidden }));
  }

  /** Likes a comment as the Facebook or LinkedIn Page, or takes the like back with `liked: false`. */
  async likeComment(threadId: string, messageId: string, liked = true): Promise<Rizamo.Message> {
    const { threadId: id } = this.decodeThreadId(threadId);
    return this.call({ type: "message", id: messageId }, () => this.client.inbox.likeComment({ id, messageId, liked }, { idempotencyKey: crypto.randomUUID() }));
  }

  private async call<T>(resource: { type: string; id?: string }, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw toAdapterError(error, resource);
    }
  }
}
