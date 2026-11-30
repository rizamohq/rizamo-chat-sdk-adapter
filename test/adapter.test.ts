import { AdapterRateLimitError, AuthenticationError, NetworkError, PermissionError, ResourceNotFoundError, ValidationError } from "@chat-adapter/shared";
import { Actions, Card, CardText, emoji, LinkButton } from "chat";
import { describe, expect, it, vi } from "vitest";
import { RizamoAdapter } from "../src/adapter.js";
import { RizamoApiError } from "../src/errors.js";
import { createRizamoAdapter } from "../src/factory.js";
import {
  account,
  apiError,
  apiKeyActor,
  commentThread,
  dmThread,
  fakeApi,
  inbound,
  networkPost,
  outbound,
  personActor,
  reviewThread,
  tiktokThread,
} from "./fixtures.js";

const COMMENT = `rizamo:${commentThread.accountId}:instagram:comment:${commentThread.id}`;
const DM = `rizamo:${dmThread.accountId}:facebook:dm:${dmThread.id}`;
const REVIEW = `rizamo:${reviewThread.accountId}:google:review:${reviewThread.id}`;
const TIKTOK = `rizamo:${tiktokThread.accountId}:tiktok:comment:${tiktokThread.id}`;

const replying = (status = 201, body?: unknown, headers?: Record<string, string>) =>
  fakeApi({
    "POST /inbox/threads/*/messages": (req) => ({ status, headers, body: body ?? outbound(commentThread, (req.body as { text: string }).text, apiKeyActor) }),
  });

describe("postMessage", () => {
  it("sends text as it is, and returns the reply's message", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    const sent = await adapter.postMessage(COMMENT, "Thanks, *Joana*!");
    expect(api.requests[0]?.body).toEqual({ text: "Thanks, *Joana*!" });
    expect(sent).toMatchObject({ id: "msg_01jc2m7d4e9f8g6h5j3k2n1p2b", threadId: COMMENT, raw: { source: "api", message: { direction: "out" } } });
  });

  it("flattens Markdown and cards to plain text, keeping link addresses", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    await adapter.postMessage(COMMENT, { markdown: "## Hours\n\n- **Mon** to Fri: 8 to 18\n- [Menu](https://cafe.example/menu)" });
    await adapter.postMessage(COMMENT, Card({ title: "Order 12", children: [CardText("Ready at 10."), Actions([LinkButton({ label: "Track", url: "https://cafe.example/t/12" })])] }));
    const texts = api.requests.map((r) => (r.body as { text: string }).text);
    expect(texts[0]).toBe("Hours\n\n- Mon to Fri: 8 to 18\n- Menu (https://cafe.example/menu)");
    expect(texts[1]).toBe("Order 12\nReady at 10.\nTrack (https://cafe.example/t/12)");
  });

  it("refuses files before calling Rizamo", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    await expect(adapter.postMessage(COMMENT, { raw: "menu", files: [{ data: Buffer.from("x"), filename: "menu.pdf" }] })).rejects.toBeInstanceOf(ValidationError);
    expect(api.requests).toHaveLength(0);
  });

  it("honours each network's longest reply before calling Rizamo", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    await expect(adapter.postMessage(TIKTOK, "a".repeat(1201))).rejects.toThrow("TikTok takes replies to comments of up to 1,200 characters.");
    await expect(adapter.postMessage(COMMENT, "a".repeat(2001))).rejects.toThrow("Rizamo takes replies of up to 2,000 characters.");
    await expect(adapter.postMessage(REVIEW, "\u20ac".repeat(1366))).rejects.toThrow("Google Business Profile takes replies to reviews of up to 4,096 bytes");
    const threads = `rizamo:${commentThread.accountId}:threads:comment:${commentThread.id}`;
    await expect(adapter.postMessage(threads, `${"a".repeat(497)}\u{1F600}`)).rejects.toThrow("Threads takes replies to comments of up to 500 characters.");
    await expect(adapter.postMessage(COMMENT, "   ")).rejects.toThrow("A reply needs some text.");
    expect(api.requests).toHaveLength(0);
    await adapter.postMessage(TIKTOK, "a".repeat(1200));
    await adapter.postMessage(threads, `${"a".repeat(496)}\u{1F600}`);
    expect(api.requests).toHaveLength(2);
  });

  it("refuses threads that take no replies: messages on TikTok, reviews off Google", async () => {
    const adapter = new RizamoAdapter({ client: replying().client() });
    await expect(adapter.postMessage(`rizamo:${tiktokThread.accountId}:tiktok:dm:${tiktokThread.id}`, "hi")).rejects.toThrow("TikTok has no private messages in Rizamo.");
    await expect(adapter.postMessage(`rizamo:${commentThread.accountId}:instagram:review:${commentThread.id}`, "hi")).rejects.toThrow("Instagram has no reviews in Rizamo.");
  });

  it("returns a reply still on its way (Threads, LinkedIn, YouTube) as sent", async () => {
    const api = replying(201, outbound(commentThread, "On its way", apiKeyActor, "sending"));
    const sent = await new RizamoAdapter({ client: api.client() }).postMessage(COMMENT, "On its way");
    expect(sent.raw).toMatchObject({ source: "api", message: { delivery: "sending" } });
  });

  it("turns Rizamo's refusals into Chat SDK errors with Rizamo's words", async () => {
    const refusal = async (status: number, code: string, message: string, headers?: Record<string, string>) =>
      new RizamoAdapter({ client: replying(status, apiError(code, message), headers).client() }).postMessage(DM, "Yes, we do.").catch((e: unknown) => e);

    const late = await refusal(409, "conflict", "Facebook takes replies to messages for 24 hours after the person's last one.");
    expect(late).toBeInstanceOf(RizamoApiError);
    expect(late).toMatchObject({ code: "conflict", status: 409, requestId: "req_01jc2m7d4e9f8g6h5j3k2n1p9e", message: "Facebook takes replies to messages for 24 hours after the person's last one." });
    expect(await refusal(422, "capability_missing", "@cafe cannot answer messages through Rizamo: log in again and allow it.")).toMatchObject({ code: "capability_missing", status: 422 });
    expect(await refusal(400, "invalid_request", "text: too long")).toBeInstanceOf(ValidationError);
    expect(await refusal(401, "unauthorized", "The key does not work.")).toBeInstanceOf(AuthenticationError);
    expect(await refusal(403, "forbidden", "This API key does not have the inbox:write scope.")).toBeInstanceOf(PermissionError);
    expect(await refusal(404, "not_found", "Thread not found.")).toBeInstanceOf(ResourceNotFoundError);
    const limited = await refusal(429, "rate_limited", "Slow down.", { "retry-after": "60" });
    expect(limited).toBeInstanceOf(AdapterRateLimitError);
    expect(limited).toMatchObject({ retryAfter: 60 });
    expect(await refusal(500, "internal", "Our side failed.")).toBeInstanceOf(NetworkError);
  });
});

describe("other writes", () => {
  it("replaces a review's reply on edit, and refuses to edit a comment reply", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    await adapter.editMessage(REVIEW, "msg_reply", "Thank you, Marta!");
    expect(api.requests[0]?.url.pathname).toBe(`/v1/inbox/threads/${reviewThread.id}/messages`);
    await expect(adapter.editMessage(COMMENT, "msg_reply", "Edited")).rejects.toBeInstanceOf(ValidationError);
    expect(api.requests).toHaveLength(1);
  });

  it("deletes a comment", async () => {
    const api = fakeApi({ "DELETE /inbox/threads/*/messages/*": () => ({ body: { id: "msg_x", threadDeleted: false } }) });
    await new RizamoAdapter({ client: api.client() }).deleteMessage(COMMENT, "msg_x");
    expect(api.requests[0]).toMatchObject({ method: "DELETE" });
    expect(api.requests[0]?.url.pathname).toBe(`/v1/inbox/threads/${commentThread.id}/messages/msg_x`);
  });

  it("passes on why a network will not delete or like a comment", async () => {
    const api = fakeApi({ "DELETE /inbox/threads/*/messages/*": () => ({ status: 400, body: apiError("invalid_request", "TikTok deletes only comments the account wrote: hide this one instead.") }) });
    await expect(new RizamoAdapter({ client: api.client() }).deleteMessage(TIKTOK, "msg_x")).rejects.toThrow("TikTok deletes only comments the account wrote");
  });

  it("likes a comment for a thumbs up, takes it back, and refuses other emoji", async () => {
    const api = fakeApi({ "POST /inbox/threads/*/messages/*/like": () => ({ body: inbound(commentThread, "Love it") }) });
    const adapter = new RizamoAdapter({ client: api.client() });
    await adapter.addReaction(COMMENT, "msg_x", emoji.thumbs_up);
    await adapter.removeReaction(COMMENT, "msg_x", "thumbs_up");
    expect(api.requests.map((r) => r.body)).toEqual([{ liked: true }, { liked: false }]);
    expect(api.requests[0]?.url.pathname).toBe(`/v1/inbox/threads/${commentThread.id}/messages/msg_x/like`);
    await expect(adapter.addReaction(COMMENT, "msg_x", emoji.heart)).rejects.toBeInstanceOf(ValidationError);
    expect(api.requests).toHaveLength(2);
  });

  it("marks a thread read, done or assigned, and hides a comment", async () => {
    const api = fakeApi({
      "PATCH /inbox/threads/*": () => ({ body: commentThread }),
      "PATCH /inbox/threads/*/messages/*": () => ({ body: { ...inbound(commentThread, "spam"), hidden: true } }),
    });
    const adapter = new RizamoAdapter({ client: api.client() });
    await adapter.markAsRead(COMMENT);
    await adapter.updateThread(COMMENT, { status: "done", assigneeId: "user_1" });
    const hidden = await adapter.hideComment(COMMENT, "msg_spam");
    expect(api.requests.map((r) => [r.url.pathname, r.body])).toEqual([
      [`/v1/inbox/threads/${commentThread.id}`, { unread: false }],
      [`/v1/inbox/threads/${commentThread.id}`, { status: "done", assigneeId: "user_1" }],
      [`/v1/inbox/threads/${commentThread.id}/messages/msg_spam`, { hidden: true }],
    ]);
    expect(hidden.hidden).toBe(true);
  });

  it("gathers a stream and sends it as one reply", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    async function* chunks() {
      yield "It is ";
      yield { type: "markdown_text" as const, text: "**vegan**" };
      yield { type: "task_update" as const, id: "t", title: "Looking up", status: "complete" as const };
      yield ", with oat milk.";
    }
    await adapter.stream(COMMENT, chunks());
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.body).toEqual({ text: "It is vegan, with oat milk." });
  });

  it("sends nothing when the turn is cancelled before the stream ends", async () => {
    const api = replying();
    const adapter = new RizamoAdapter({ client: api.client() });
    const controller = new AbortController();
    async function* chunks() {
      yield "It is ";
      controller.abort();
    }
    await expect(adapter.stream(COMMENT, chunks(), { signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(api.requests).toHaveLength(0);
  });
});

describe("reading threads", () => {
  const history = [
    inbound(commentThread, "Is the pumpkin latte vegan?", "msg_01jc2m7d4e9f8g6h5j3k2n1p1a", "2026-11-03T10:15:01.000Z"),
    outbound(commentThread, "It is, with oat milk.", personActor, "sent", "msg_01jc2m7d4e9f8g6h5j3k2n1p2b"),
    { ...inbound(commentThread, "Great, thanks!", "msg_01jc2m7d4e9f8g6h5j3k2n1p3c", "2026-11-03T10:30:00.000Z"), author: { ...commentThread.contact, name: "Pedro Lopes", handle: "@pedro.l" } },
  ];
  const reading = () =>
    fakeApi({
      "GET /inbox/threads/*": (req) => {
        const limit = Number(req.url.searchParams.get("limit") ?? history.length);
        const before = req.url.searchParams.get("before");
        const end = before ? history.findIndex((m) => m.id === before) : history.length;
        const start = Math.max(0, end - limit);
        return { body: { thread: commentThread, messages: history.slice(start, end), nextCursor: start > 0 ? history[start]!.id : null } };
      },
    });

  it("pages backward from the newest, oldest first in each page", async () => {
    const api = reading();
    const adapter = new RizamoAdapter({ client: api.client(), userName: "cafe-bot" });
    const page = await adapter.fetchMessages(COMMENT, { limit: 2 });
    expect(page.messages.map((m) => m.text)).toEqual(["It is, with oat milk.", "Great, thanks!"]);
    expect(page.nextCursor).toBe("msg_01jc2m7d4e9f8g6h5j3k2n1p2b");
    expect(api.requests[0]?.url.searchParams.get("limit")).toBe("2");

    const older = await adapter.fetchMessages(COMMENT, { limit: 2, cursor: page.nextCursor });
    expect(api.requests[1]?.url.searchParams.get("before")).toBe("msg_01jc2m7d4e9f8g6h5j3k2n1p2b");
    expect(older.messages.map((m) => m.text)).toEqual(["Is the pumpkin latte vegan?"]);
    expect(older.nextCursor).toBeUndefined();

    const [reply, other] = page.messages;
    expect(reply?.author).toMatchObject({ isMe: true, isBot: false, fullName: "Ana Costa", userName: "cafe-bot" });
    expect(other?.author).toMatchObject({ isMe: false, userId: "instagram:@pedro.l", fullName: "Pedro Lopes" });
    expect(older.messages[0]?.author).toMatchObject({ isMe: false, userId: "instagram:@joana.mendes" });
  });

  it("pages forward from the first message", async () => {
    const adapter = new RizamoAdapter({ client: reading().client() });
    const first = await adapter.fetchMessages(COMMENT, { direction: "forward", limit: 2 });
    expect(first.messages.map((m) => m.id)).toEqual([history[0]!.id, history[1]!.id]);
    const next = await adapter.fetchMessages(COMMENT, { direction: "forward", limit: 2, cursor: first.nextCursor });
    expect(next.messages.map((m) => m.id)).toEqual([history[2]!.id]);
    expect(next.nextCursor).toBeUndefined();
  });

  it("finds one message, or null", async () => {
    const adapter = new RizamoAdapter({ client: reading().client() });
    expect((await adapter.fetchMessage(COMMENT, history[2]!.id))?.text).toBe("Great, thanks!");
    expect(await adapter.fetchMessage(COMMENT, "msg_gone")).toBeNull();
  });

  it("gives a review's photos as attachments of the review", async () => {
    const api = fakeApi({ "GET /inbox/threads/*": () => ({ body: { thread: reviewThread, messages: [inbound(reviewThread, "Best brunch in town.")], nextCursor: null } }) });
    const page = await new RizamoAdapter({ client: api.client() }).fetchMessages(REVIEW);
    expect(page.messages[0]?.attachments).toEqual([{ type: "image", url: "https://lh3.googleusercontent.com/p/review-photo" }]);
  });

  it("describes the thread, the account and the post a comment is on", async () => {
    const api = fakeApi({
      "GET /inbox/threads/*": () => ({ body: { thread: dmThread, messages: [], nextCursor: null } }),
      "GET /accounts/*": () => ({ body: account }),
      "GET /network-posts/*": () => ({ body: networkPost }),
    });
    const adapter = new RizamoAdapter({ client: api.client() });
    expect(await adapter.fetchThread(DM)).toEqual({ id: DM, channelId: `rizamo:${dmThread.accountId}`, isDM: true, metadata: { thread: dmThread } });
    expect(api.requests[0]?.url.searchParams.get("limit")).toBe("1");
    expect(await adapter.fetchChannelInfo(`rizamo:${account.id}`)).toMatchObject({ name: "@cafelumen", isDM: false });
    const subject = await adapter.fetchSubject({ source: "api", message: inbound(commentThread, "hi"), thread: commentThread, threadId: COMMENT });
    expect(subject).toMatchObject({ id: networkPost.id, type: "post", title: "Autumn menu is here", url: "https://www.instagram.com/p/autumn/", status: "published" });
    expect(await adapter.fetchSubject({ source: "api", message: inbound(dmThread, "hi"), thread: dmThread, threadId: DM })).toBeNull();
  });

  it("gives no subject when the post cannot be read", async () => {
    const api = fakeApi({ "GET /network-posts/*": () => ({ status: 403, body: apiError("forbidden", "This API key does not have the posts:read scope.") }) });
    const subject = await new RizamoAdapter({ client: api.client() }).fetchSubject({ source: "api", message: inbound(commentThread, "hi"), thread: commentThread, threadId: COMMENT });
    expect(subject).toBeNull();
  });
});

describe("credentials", () => {
  it("calls an apiKey function again on every request", async () => {
    const api = replying();
    let n = 0;
    const apiKey = vi.fn(() => `rz_key_${++n}`);
    const adapter = new RizamoAdapter({ client: api.client(apiKey) });
    await adapter.postMessage(COMMENT, "one");
    await adapter.postMessage(COMMENT, "two");
    expect(apiKey).toHaveBeenCalledTimes(2);
    expect(api.requests.map((r) => r.headers.get("authorization"))).toEqual(["Bearer rz_key_1", "Bearer rz_key_2"]);
  });

  it("builds its own client from apiKey and baseUrl, with async keys too", async () => {
    const api = replying();
    const real = globalThis.fetch;
    globalThis.fetch = api.fetch as typeof fetch;
    try {
      let n = 0;
      const apiKey = vi.fn(async () => `rz_async_${++n}`);
      const adapter = createRizamoAdapter({ apiKey, baseUrl: "https://api-staging.rizamo.test/v1", webhookSecret: "whsec_x" });
      await adapter.postMessage(COMMENT, "hello");
      await adapter.postMessage(COMMENT, "again");
      expect(api.requests[0]?.url.origin).toBe("https://api-staging.rizamo.test");
      expect(api.requests.map((r) => r.headers.get("authorization"))).toEqual(["Bearer rz_async_1", "Bearer rz_async_2"]);
      expect(apiKey).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("needs an API key", () => {
    const saved = process.env.RIZAMO_API_KEY;
    delete process.env.RIZAMO_API_KEY;
    try {
      expect(() => createRizamoAdapter()).toThrow(ValidationError);
    } finally {
      if (saved !== undefined) process.env.RIZAMO_API_KEY = saved;
    }
  });
});
