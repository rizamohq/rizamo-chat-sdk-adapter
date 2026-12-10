# @rizamo/chat-sdk-adapter

[Rizamo](https://rizamo.com) adapter for [Chat SDK](https://chat-sdk.dev). One bot answers comments on Instagram, Facebook, TikTok, Threads, LinkedIn, YouTube and Bluesky, Instagram, Facebook and Bluesky messages, and Google Business Profile reviews.

The accounts connect in Rizamo, so you need no Meta, TikTok, LinkedIn or Google developer app of your own: one API key and one webhook. Docs: [docs.rizamo.com/frameworks/chat-sdk](https://docs.rizamo.com/frameworks/chat-sdk).

## Install

```bash
npm install @rizamo/chat-sdk-adapter chat @chat-adapter/state-memory
```

Use a persistent state adapter in production, such as `@chat-adapter/state-redis` or `@chat-adapter/state-pg` ([State adapters](https://chat-sdk.dev/docs/state-adapters)).

## Quick start

```ts
// lib/bot.ts
import { Chat } from "chat";
import { createMemoryState } from "@chat-adapter/state-memory";
import { createRizamoAdapter } from "@rizamo/chat-sdk-adapter";

export const bot = new Chat({
  userName: "cafe-bot",
  adapters: { rizamo: createRizamoAdapter() }, // reads RIZAMO_API_KEY and RIZAMO_WEBHOOK_SECRET
  state: createMemoryState(),
});

// A new comment thread or review
bot.onNewMention(async (thread, message) => {
  await thread.post(`Thanks, ${message.author.fullName}!`);
});

// An Instagram, Facebook or Bluesky message
bot.onDirectMessage(async (thread, message) => {
  await thread.post("Thanks for your message. We answer within the hour.");
});
```

```ts
// app/api/webhooks/rizamo/route.ts
import { after } from "next/server";
import { bot } from "@/lib/bot";

export async function POST(request: Request) {
  return bot.webhooks.rizamo(request, { waitUntil: (task) => after(() => task) });
}
```

## Setup

1. **API key.** In Rizamo, under **Developers**, make a key with `inbox:read` and `inbox:write`. Add `accounts:read` for `fetchChannelInfo` and `posts:read` for `message.subject`. Set it as `RIZAMO_API_KEY`.
2. **Webhook.** Under **Developers > Webhooks**, add an endpoint at your route's URL, with `comment.received`, `message.received`, `review.received` and `review.updated`. Set its signing secret (`whsec_...`) as `RIZAMO_WEBHOOK_SECRET`. An endpoint made with an API key gets these events only if that key has `inbox:read` ([Webhooks](https://docs.rizamo.com/webhooks)).

Every delivery is checked against the secret on its raw body (Standard Webhooks), and one older than 5 minutes is refused. Without a secret, every delivery is refused.

## How Rizamo maps to Chat SDK

| Rizamo | Chat SDK |
| --- | --- |
| A comment and the replies under it | A thread |
| Private messages with one person (Instagram, Facebook, Bluesky) | A DM thread (`thread.isDM`) |
| A Google Business Profile review | A thread whose reply is the business's one reply |
| The account the thread belongs to | The channel |
| `comment.received`, `message.received`, `review.received` | A new message |
| `review.updated`, when the reviewer changed the review | `onMessageUpdated` |
| A reply (`thread.post`) | `POST /v1/inbox/threads/{id}/messages`, as the account |

Every comment, message and review in Rizamo's inbox is addressed to the account, so the adapter marks each one as a mention:

- `onDirectMessage` gets Instagram, Facebook and Bluesky messages.
- `onNewMention` gets new comments and reviews (and messages, when no `onDirectMessage` is set).
- `onSubscribedMessage` gets later comments in threads the bot subscribed to.

A reply under someone else's comment comes as a mention too: `message.raw.event.data.reply` is `true` for it. A review's stars are in `message.raw.event.data.rating`.

## Replies

Replies are plain text: Markdown is flattened (a link keeps its address), cards become text with their link buttons as links, and files are refused. Streamed answers are gathered and sent once. The adapter checks each network's limits before calling Rizamo, and Rizamo checks the rest.

| Thread | Replies |
| --- | --- |
| Instagram, Facebook comments | Up to 2,000 characters |
| TikTok comments | Up to 1,200 characters |
| Threads comments | Up to 500 characters, an emoji counting as its bytes |
| LinkedIn comments (Pages) | Up to 1,248 characters |
| YouTube comments | Up to 2,000 characters, under the thread's first comment, 50 a channel a day |
| Bluesky comments | Up to 300 characters as people see them (an emoji with its skin tone is one) |
| Instagram, Facebook messages | For 24 hours after the person's last message |
| Bluesky messages | Up to 1,000 characters as people see them, at any time |
| Google Business Profile reviews | Up to 4,096 bytes. Replying again replaces the reply, and Google checks it |

Threads, LinkedIn and YouTube replies go out in the background: `thread.post` returns while the reply is on its way (`raw.message.delivery` is `sending`). Messages need the account connected through its Facebook Page: an Instagram account with Instagram's own login has none. On Threads, replies to the account come in only for Threads testers until Meta approves Rizamo's access.

## Configuration

```ts
createRizamoAdapter({
  apiKey: async () => getSecret("rizamo-key"), // or a string; a function is called on every request
  webhookSecret: process.env.RIZAMO_WEBHOOK_SECRET, // also a string or a function
  baseUrl: "https://api.rizamo.com/v1",
  userName: "cafe-bot",
  onEvent: async (event) => {
    // Every verified event, the ones not routed too, such as message.sent or Google's decision on a review reply.
  },
});
```

| Variable | Required | Description |
| --- | --- | --- |
| `RIZAMO_API_KEY` | Yes | API key with `inbox:read` and `inbox:write` |
| `RIZAMO_WEBHOOK_SECRET` | Yes | The webhook endpoint's signing secret |
| `RIZAMO_BASE_URL` | No | Defaults to `https://api.rizamo.com/v1` |

## More of the inbox

```ts
const rizamo = bot.getAdapter("rizamo");

await rizamo.updateThread(thread.id, { status: "done" }); // or assigneeId: "user_..." to hand it to a teammate
await rizamo.hideComment(thread.id, message.id); // Instagram, Facebook, TikTok, Threads, Bluesky
await rizamo.likeComment(thread.id, message.id); // Facebook and LinkedIn Pages; addReaction with thumbs_up does the same
await rizamo.deleteMessage(thread.id, message.id); // a comment, with the replies under it: cannot be undone

const { data } = await rizamo.client.inbox.list({ status: "open" }); // the rizamo SDK, for anything else
const open = data.map((t) => bot.thread(rizamo.threadIdFor(t)));
```

Thread ids are `rizamo:{accountId}:{network}:{kind}:{threadId}`, such as `rizamo:acc_01j...:instagram:comment:thr_01j...`.

## Errors

| Rizamo answers | Error |
| --- | --- |
| 400 | `ValidationError` |
| 401 | `AuthenticationError` |
| 403 | `PermissionError`, such as a missing scope |
| 404 | `ResourceNotFoundError` |
| 409, 422 | `RizamoApiError`, with Rizamo's `code`, such as a message past its 24 hours |
| 429 | `AdapterRateLimitError`, with `retryAfter` |
| 5xx | `NetworkError` |

Each error's message is Rizamo's, saying what to change.

## License

MIT
