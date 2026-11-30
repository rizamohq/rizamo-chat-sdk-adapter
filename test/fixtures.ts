import type { Rizamo } from "rizamo";
import { RizamoClient } from "rizamo";
import type { CommentReceivedData, MessageReceivedData, MessageSentData, RizamoEvent, ReviewReceivedData, ReviewUpdatedData } from "../src/types.js";

// Hand-made records shaped as Rizamo's contract gives them (packages/contract: `Thread`, `Message`, `Event`), typed with
// the `rizamo` SDK's types, which are generated from the same OpenAPI document, so a missing or misspelled field fails the
// typecheck. Event data follows the writers in packages/db (`writeInboxEvents`, the reviews' `event`). Names and texts
// are made up.

/** A signing secret as Rizamo makes them: `whsec_` and 32 bytes in base64. */
export const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
export const OTHER_SECRET = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;

/** Signs a delivery the way Rizamo does (packages/integrations `webhookHeaders`): one signature per secret, space separated. */
export async function signDelivery(body: string, options: { secrets?: string[]; id?: string; at?: Date } = {}): Promise<Record<string, string>> {
  const id = options.id ?? "ev_01jc2m7d4e9f8g6h5j3k2n1p0q";
  const timestamp = Math.floor((options.at ?? new Date()).getTime() / 1000);
  const signatures = await Promise.all(
    (options.secrets ?? [SECRET]).map(async (secret) => {
      const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
      const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
      return `v1,${btoa(String.fromCharCode(...mac))}`;
    }),
  );
  return { "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": signatures.join(" "), "content-type": "application/json" };
}

export async function deliveryRequest(event: object, options: Parameters<typeof signDelivery>[1] = {}): Promise<Request> {
  const body = JSON.stringify(event);
  return new Request("https://bot.example/api/webhooks/rizamo", { method: "POST", headers: await signDelivery(body, { id: (event as { id?: string }).id, ...options }), body });
}

const contact = (name: string, handle: string): Rizamo.Contact => ({ name, handle, initials: name.slice(0, 2).toUpperCase(), color: "#4FA3FF", avatarUrl: null });

export const commentThread = {
  id: "thr_01jc2m7d4e9f8g6h5j3k2n1p0a",
  profileId: "prof_01jbx3k9q8f7t2r5m4n6p8s0aa",
  accountId: "acc_01jbx3k9q8f7t2r5m4n6p8s0ig",
  network: "instagram",
  kind: "comment",
  review: null,
  contact: contact("Joana Mendes", "@joana.mendes"),
  postId: "post_01jbx3k9q8f7t2r5m4n6p8s0vx",
  networkPostId: "npost_01jbx3k9q8f7t2r5m4n6p8s0np",
  preview: "Is the pumpkin latte vegan?",
  lastMessageAt: "2026-11-03T10:15:01.000Z",
  unread: true,
  status: "open",
  assignee: null,
  sentiment: "neutral",
  replyWindowEndsAt: null,
} satisfies Rizamo.Thread;

export const dmThread = {
  ...commentThread,
  id: "thr_01jc2m7d4e9f8g6h5j3k2n1p0d",
  accountId: "acc_01jbx3k9q8f7t2r5m4n6p8s0fb",
  network: "facebook",
  kind: "dm",
  contact: contact("Rui Costa", ""),
  postId: null,
  networkPostId: null,
  preview: "Do you take bookings for 8?",
  replyWindowEndsAt: "2026-11-04T10:15:01.000Z",
} satisfies Rizamo.Thread;

export const reviewThread = {
  ...commentThread,
  id: "thr_01jc2m7d4e9f8g6h5j3k2n1p0r",
  accountId: "acc_01jbx3k9q8f7t2r5m4n6p8s0gb",
  network: "google",
  kind: "review",
  review: { rating: 5, media: [{ type: "photo", url: "https://lh3.googleusercontent.com/p/review-photo" }], reply: null },
  contact: contact("Marta Silva", ""),
  postId: null,
  networkPostId: null,
  preview: "Best brunch in town.",
} satisfies Rizamo.Thread;

export const tiktokThread = { ...commentThread, id: "thr_01jc2m7d4e9f8g6h5j3k2n1p0t", accountId: "acc_01jbx3k9q8f7t2r5m4n6p8s0tt", network: "tiktok" } satisfies Rizamo.Thread;

export const inbound = (thread: Rizamo.Thread, text: string, id = "msg_01jc2m7d4e9f8g6h5j3k2n1p1a", at = "2026-11-03T10:15:01.000Z"): Rizamo.Message => ({
  id,
  threadId: thread.id,
  direction: "in",
  text,
  at,
  sentBy: null,
  author: null,
  delivery: null,
  deliveryError: null,
  hidden: false,
  liked: thread.network === "facebook" && thread.kind === "comment" ? false : null,
  first: thread.kind === "comment" && id.endsWith("1a"),
});

export const outbound = (thread: Rizamo.Thread, text: string, sentBy: Rizamo.Actor, delivery: Rizamo.Message.Delivery = "sent", id = "msg_01jc2m7d4e9f8g6h5j3k2n1p2b"): Rizamo.Message => ({
  id,
  threadId: thread.id,
  direction: "out",
  text,
  at: "2026-11-03T10:20:00.000Z",
  sentBy,
  author: null,
  delivery,
  deliveryError: null,
  hidden: false,
  liked: null,
  first: false,
});

export const apiKeyActor: Rizamo.Actor = { type: "api_key", keyId: "key_01jbx3k9q8f7t2r5m4n6p8s0kk", name: "Support bot" };
export const personActor: Rizamo.Actor = { type: "user", userId: "user_01jbx3k9q8f7t2r5m4n6p8s0us", name: "Ana Costa", initials: "AC" };

const base = (id: string, type: Rizamo.EventType, resourceId: string, summary: string) => ({
  id,
  type,
  at: "2026-11-03T10:15:02.118Z",
  actor: null,
  summary,
  resource: { type: "thread" as const, id: resourceId },
});

export const commentReceived = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0q", "comment.received", commentThread.id, "New comment from Joana Mendes on Instagram"),
  data: {
    threadId: commentThread.id,
    messageId: "msg_01jc2m7d4e9f8g6h5j3k2n1p1a",
    kind: "comment",
    network: "instagram",
    accountId: commentThread.accountId,
    networkPostId: commentThread.networkPostId,
    postId: commentThread.postId,
    author: { name: "Joana Mendes", handle: "@joana.mendes" },
    text: "Is the pumpkin latte vegan?",
    reply: false,
    hidden: false,
  } satisfies CommentReceivedData,
} satisfies Rizamo.Event;

export const messageReceived = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0m", "message.received", dmThread.id, "New message from Rui Costa on Facebook"),
  data: {
    threadId: dmThread.id,
    messageId: "msg_01jc2m7d4e9f8g6h5j3k2n1p3d",
    kind: "dm",
    network: "facebook",
    accountId: dmThread.accountId,
    networkPostId: null,
    postId: null,
    author: { name: "Rui Costa", handle: "" },
    text: "Do you take bookings for 8?",
  } satisfies MessageReceivedData,
} satisfies Rizamo.Event;

export const reviewReceived = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0v", "review.received", reviewThread.id, "New 5-star review from Marta Silva on Google Business Profile"),
  data: {
    threadId: reviewThread.id,
    messageId: "msg_01jc2m7d4e9f8g6h5j3k2n1p4r",
    kind: "review",
    network: "google",
    accountId: reviewThread.accountId,
    networkPostId: null,
    postId: null,
    author: { name: "Marta Silva", handle: "" },
    rating: 5,
    text: "Best brunch in town.",
  } satisfies ReviewReceivedData,
} satisfies Rizamo.Event;

export const reviewEdited = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0w", "review.updated", reviewThread.id, "Marta Silva changed their review on Google Business Profile"),
  at: "2026-11-04T08:00:00.000Z",
  data: { ...reviewReceived.data, rating: 4, text: "Great brunch, slow service.", changed: ["text", "rating"] } satisfies ReviewUpdatedData,
} satisfies Rizamo.Event;

export const reviewReplyRejected = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0x", "review.updated", reviewThread.id, "Google rejected the reply to Marta Silva's review"),
  data: { ...reviewReceived.data, changed: ["reply"], replyState: "rejected", replyIssue: "The reply contains a phone number." } satisfies ReviewUpdatedData,
} satisfies Rizamo.Event;

export const messageSent = {
  ...base("ev_01jc2m7d4e9f8g6h5j3k2n1p0s", "message.sent", commentThread.id, "Ana Costa replied to Joana Mendes on Instagram"),
  actor: personActor,
  data: {
    threadId: commentThread.id,
    messageId: "msg_01jc2m7d4e9f8g6h5j3k2n1p2b",
    kind: "comment",
    network: "instagram",
    accountId: commentThread.accountId,
    networkPostId: commentThread.networkPostId,
    postId: commentThread.postId,
    to: { name: "Joana Mendes", handle: "@joana.mendes" },
    text: "It is, with oat milk.",
  } satisfies MessageSentData,
} satisfies Rizamo.Event;

/** A test delivery (`POST /v1/webhooks/{id}/test`): a type the adapter only acknowledges. */
export const webhookTest: RizamoEvent = {
  id: "ev_01jc2m7d4e9f8g6h5j3k2n1p0z",
  type: "webhook.test",
  at: "2026-11-03T10:15:02.118Z",
  actor: null,
  summary: "Test delivery",
  resource: { type: "account", id: "acc_01jbx3k9q8f7t2r5m4n6p8s0ig" },
  data: {},
};

export const networkPost = {
  id: commentThread.networkPostId,
  profileId: commentThread.profileId,
  accountId: commentThread.accountId,
  network: "instagram",
  networkId: "17900000000000001",
  origin: "rizamo",
  postId: commentThread.postId,
  format: "feed",
  caption: "Autumn menu is here\nPumpkin latte, oat or soy.",
  url: "https://www.instagram.com/p/autumn/",
  thumbnailUrl: null,
  publishedAt: "2026-11-02T09:00:04.000Z",
  deletedAt: null,
  metrics: null,
  metricsAt: null,
  metricsUnavailable: null,
  promoted: null,
  metricsFinal: null,
} satisfies Rizamo.NetworkPost;

export const account = {
  id: commentThread.accountId,
  profileId: commentThread.profileId,
  network: "instagram",
  handle: "@cafelumen",
  name: "Café Lumen",
  status: "connected",
  billing: "active",
  followers: 4210,
  avatarUrl: null,
  connectionId: "conn_01jbx3k9q8f7t2r5m4n6p8s0cc",
  login: "facebook",
  reconnectBy: null,
  capabilities: ["publish", "comments", "messages", "analytics"],
  formats: ["feed", "carousel", "reel", "story"],
} satisfies Rizamo.Account;

/** Rizamo's error body (`ApiError`), as every refusal has it. */
export const apiError = (code: string, message: string) => ({ error: { code, message }, requestId: "req_01jc2m7d4e9f8g6h5j3k2n1p9e" });

export type Recorded = { method: string; url: URL; headers: Headers; body: unknown };

/**
 * A stand-in for Rizamo's API: each route answers with a status and a body, and every request is recorded. Routes are
 * `METHOD /path` with `*` for one path segment.
 */
export function fakeApi(routes: Record<string, (req: Recorded) => { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const requests: Recorded[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const text = typeof init?.body === "string" ? init.body : undefined;
    const req: Recorded = { method, url, headers: new Headers(init?.headers), body: text ? JSON.parse(text) : undefined };
    requests.push(req);
    const path = url.pathname.replace(/^\/v1/, "");
    for (const [route, answer] of Object.entries(routes)) {
      const [m, pattern] = route.split(" ");
      const regex = new RegExp(`^${pattern!.replace(/\*/g, "[^/]+")}$`);
      if (m === method && regex.test(path)) {
        const out = answer(req);
        const status = out.status ?? 200;
        return new Response(out.body === undefined ? null : JSON.stringify(out.body), { status, headers: { "content-type": "application/json", "request-id": "req_01jc2m7d4e9f8g6h5j3k2n1p9e", ...out.headers } });
      }
    }
    return new Response(JSON.stringify(apiError("not_found", `No route for ${method} ${path}`)), { status: 404, headers: { "content-type": "application/json" } });
  };
  const client = (apiKey: string | (() => string | Promise<string>) = "rz_test_key") => new RizamoClient({ apiKey, baseUrl: "https://api.rizamo.test/v1", fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });
  return { requests, fetch, client };
}
