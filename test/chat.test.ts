import { createMemoryState } from "@chat-adapter/state-memory";
import { Chat, type Message, type Thread } from "chat";
import { describe, expect, it, vi } from "vitest";
import { RizamoAdapter } from "../src/adapter.js";
import type { RizamoEvent, RizamoRawMessage } from "../src/types.js";
import {
  commentReceived,
  commentThread,
  deliveryRequest,
  dmThread,
  fakeApi,
  messageReceived,
  messageSent,
  OTHER_SECRET,
  outbound,
  apiKeyActor,
  reviewEdited,
  reviewReceived,
  reviewReplyRejected,
  reviewThread,
  SECRET,
  webhookTest,
} from "./fixtures.js";

// The adapter inside a real Chat SDK bot: a signed delivery in, the handler Chat SDK routes it to, and the reply out to
// Rizamo's API.

function setup(options: { secret?: string | null; onEvent?: (event: RizamoEvent) => void } = {}) {
  const api = fakeApi({
    "POST /inbox/threads/*/messages": (req) => {
      const id = req.url.pathname.split("/")[3]!;
      const thread = [commentThread, dmThread, reviewThread].find((t) => t.id === id) ?? commentThread;
      return { status: 201, body: outbound(thread, (req.body as { text: string }).text, apiKeyActor) };
    },
  });
  const adapter = new RizamoAdapter({
    client: api.client(),
    webhookSecret: options.secret === null ? undefined : (options.secret ?? SECRET),
    onEvent: options.onEvent,
  });
  const bot = new Chat({ userName: "cafe-bot", adapters: { rizamo: adapter }, state: createMemoryState(), logger: "silent" });
  const tasks: Promise<unknown>[] = [];
  const deliver = async (request: Request) => {
    const response = await bot.webhooks.rizamo(request, { waitUntil: (task) => void tasks.push(task) });
    await Promise.all(tasks.splice(0));
    return response;
  };
  return { api, adapter, bot, deliver };
}

type Seen = { thread: Thread; message: Message<RizamoRawMessage> };

describe("Rizamo webhooks in a Chat SDK bot", () => {
  it("routes a new comment to onNewMention and replies under it through Rizamo", async () => {
    const { api, bot, deliver } = setup();
    const seen: Seen[] = [];
    bot.onNewMention(async (thread, message) => {
      seen.push({ thread, message: message as Message<RizamoRawMessage> });
      await thread.post("It is, with oat milk.");
    });

    const response = await deliver(await deliveryRequest(commentReceived));

    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    const { thread, message } = seen[0]!;
    expect(thread.id).toBe(`rizamo:${commentThread.accountId}:instagram:comment:${commentThread.id}`);
    expect(thread.isDM).toBe(false);
    expect(message.id).toBe(commentReceived.data.messageId);
    expect(message.text).toBe("Is the pumpkin latte vegan?");
    expect(message.author).toMatchObject({ userId: "instagram:@joana.mendes", userName: "joana.mendes", fullName: "Joana Mendes", isMe: false, isBot: false });
    expect(message.raw).toMatchObject({ source: "webhook", event: { type: "comment.received" } });

    const reply = api.requests.find((r) => r.method === "POST");
    expect(reply?.url.pathname).toBe(`/v1/inbox/threads/${commentThread.id}/messages`);
    expect(reply?.body).toEqual({ text: "It is, with oat milk." });
    expect(reply?.headers.get("authorization")).toBe("Bearer rz_test_key");
    expect(reply?.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("routes an Instagram or Facebook message to onDirectMessage", async () => {
    const { api, bot, deliver } = setup();
    const mentions = vi.fn();
    bot.onNewMention(mentions);
    const seen: Seen[] = [];
    bot.onDirectMessage(async (thread, message) => {
      seen.push({ thread, message: message as Message<RizamoRawMessage> });
      await thread.post({ markdown: "**Yes!** Book at [our page](https://cafe.example/book)." });
    });

    await deliver(await deliveryRequest(messageReceived));

    expect(mentions).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.thread.isDM).toBe(true);
    expect(seen[0]!.message.author).toMatchObject({ userId: "facebook:Rui Costa", userName: "Rui Costa", fullName: "Rui Costa" });
    expect(api.requests.find((r) => r.method === "POST")?.body).toEqual({ text: "Yes! Book at our page (https://cafe.example/book)." });
  });

  it("routes a Google review to onNewMention with its stars on the raw event", async () => {
    const { bot, deliver } = setup();
    const seen: Seen[] = [];
    bot.onNewMention((thread, message) => void seen.push({ thread, message: message as Message<RizamoRawMessage> }));

    await deliver(await deliveryRequest(reviewReceived));

    expect(seen[0]!.thread.id).toBe(`rizamo:${reviewThread.accountId}:google:review:${reviewThread.id}`);
    const raw = seen[0]!.message.raw;
    expect(raw.source === "webhook" && raw.event.type === "review.received" && raw.event.data.rating).toBe(5);
  });

  it("sends a changed review to onMessageUpdated, and Google's decision on the reply only to onEvent", async () => {
    const events: RizamoEvent[] = [];
    const { bot, deliver } = setup({ onEvent: (event) => void events.push(event) });
    const updated = vi.fn();
    const mentions = vi.fn();
    bot.onMessageUpdated(updated);
    bot.onNewMention(mentions);

    await deliver(await deliveryRequest(reviewEdited));
    await deliver(await deliveryRequest(reviewReplyRejected));

    expect(updated).toHaveBeenCalledTimes(1);
    const message = updated.mock.calls[0]![1] as Message<RizamoRawMessage>;
    expect(message.text).toBe("Great brunch, slow service.");
    expect(message.metadata.edited).toBe(true);
    expect(mentions).not.toHaveBeenCalled();
    expect(events.map((e) => e.id)).toEqual([reviewEdited.id, reviewReplyRejected.id]);
  });

  it("hands message.sent and test deliveries to onEvent without routing them", async () => {
    const events: RizamoEvent[] = [];
    const { bot, deliver } = setup({ onEvent: (event) => void events.push(event) });
    const handler = vi.fn();
    bot.onNewMention(handler);
    bot.onNewMessage(handler);

    expect((await deliver(await deliveryRequest(messageSent))).status).toBe(200);
    expect((await deliver(await deliveryRequest(webhookTest))).status).toBe(200);

    expect(handler).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual(["message.sent", "webhook.test"]);
  });

  it("streams an AI answer as one reply", async () => {
    const { api, bot, deliver } = setup();
    bot.onNewMention(async (thread) => {
      async function* answer() {
        yield "It is ";
        yield "**vegan**.";
      }
      await thread.post(answer());
    });
    await deliver(await deliveryRequest(commentReceived));
    expect(api.requests.filter((r) => r.method === "POST").map((r) => r.body)).toEqual([{ text: "It is vegan." }]);
  });

  it("sends later comments in a subscribed thread to onSubscribedMessage", async () => {
    const { bot, deliver } = setup();
    const mentions = vi.fn(async (thread: Thread) => thread.subscribe());
    const followUps: string[] = [];
    bot.onNewMention(mentions);
    bot.onSubscribedMessage((_thread, message) => void followUps.push(message.text));
    await deliver(await deliveryRequest(commentReceived));
    const later = { ...commentReceived, id: "ev_01jc2m7d4e9f8g6h5j3k2n1p1q", data: { ...commentReceived.data, messageId: "msg_01jc2m7d4e9f8g6h5j3k2n1p5z", text: "And the chai?", reply: true } };
    await deliver(await deliveryRequest(later));
    expect(mentions).toHaveBeenCalledTimes(1);
    expect(followUps).toEqual(["And the chai?"]);
  });

  it("handles a delivery Rizamo sends twice once", async () => {
    const { bot, deliver } = setup();
    const handler = vi.fn();
    bot.onNewMention(handler);
    await deliver(await deliveryRequest(commentReceived));
    await deliver(await deliveryRequest(commentReceived));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("answers 401 and routes nothing when the signature does not match", async () => {
    const { bot, deliver } = setup();
    const handler = vi.fn();
    bot.onNewMention(handler);
    expect((await deliver(await deliveryRequest(commentReceived, { secrets: [OTHER_SECRET] }))).status).toBe(401);
    expect((await deliver(await deliveryRequest(commentReceived, { at: new Date(Date.now() - 600_000) }))).status).toBe(401);
    const unsigned = new Request("https://bot.example/api/webhooks/rizamo", { method: "POST", body: JSON.stringify(commentReceived) });
    expect((await deliver(unsigned)).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses every delivery while no secret is set", async () => {
    const { bot, deliver } = setup({ secret: null });
    const handler = vi.fn();
    bot.onNewMention(handler);
    expect((await deliver(await deliveryRequest(commentReceived))).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("takes the secret from a function, read on each delivery", async () => {
    let current = SECRET;
    const api = fakeApi({});
    const secret = vi.fn(async () => current);
    const adapter = new RizamoAdapter({ client: api.client(), webhookSecret: secret });
    const bot = new Chat({ userName: "cafe-bot", adapters: { rizamo: adapter }, state: createMemoryState(), logger: "silent" });
    expect((await bot.webhooks.rizamo(await deliveryRequest(webhookTest))).status).toBe(200);
    current = OTHER_SECRET;
    expect((await bot.webhooks.rizamo(await deliveryRequest(webhookTest))).status).toBe(401);
    expect((await bot.webhooks.rizamo(await deliveryRequest(webhookTest, { secrets: [OTHER_SECRET] }))).status).toBe(200);
    expect(secret).toHaveBeenCalledTimes(3);
  });

  it("answers 400 to a signed body that is not a Rizamo event", async () => {
    const { deliver } = setup();
    const body = "not json";
    const { signDelivery } = await import("./fixtures.js");
    const request = new Request("https://bot.example/api/webhooks/rizamo", { method: "POST", headers: await signDelivery(body), body });
    expect((await deliver(request)).status).toBe(400);
    expect((await deliver(await deliveryRequest({ id: "ev_1", hello: "world" }))).status).toBe(400);
  });
});
