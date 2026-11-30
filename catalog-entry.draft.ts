// DRAFT, not submitted. For the vendor-official listing pull request to github.com/vercel/chat
// (https://chat-sdk.dev/docs/contributing/vendor-official, "Submit a listing PR"):
//
// 1. This file goes to packages/catalog/src/adapters/vendor-official/rizamo.ts, and `rizamo` is added to `ADAPTERS` in
//    packages/catalog/src/adapters/index.ts (import it with the other vendor-official adapters, and list it after
//    `wati`).
// 2. Before the pull request: publish @rizamo/chat-sdk-adapter, push the repository to rizamohq, tag the release, and
//    pin `readme` below to that tag or its commit (a branch is refused in review).
// 3. The same pull request also needs a docs page (apps/docs/content/adapters/vendor-official/rizamo.mdx, registered in
//    that folder's meta.json), the create-chat-sdk scaffold entry below, the integration-test allowlists in
//    packages/integration-tests, and a changeset bumping @chat-adapter/catalog and create-chat-sdk (patch).
//
// It does not compile in this repository: `../../env` and `../../types` are vercel/chat's.

import { secretEnv, urlEnv } from "../../env";
import type { CatalogAdapter } from "../../types";

export const rizamo = {
  author: "Rizamo",
  description:
    "Answer comments on Instagram, Facebook, TikTok, Threads, LinkedIn and YouTube, Instagram and Facebook messages, and Google Business Profile reviews through Rizamo.",
  env: {
    config: ["userName", "client", "onEvent"],
    optional: [urlEnv("RIZAMO_BASE_URL", "Rizamo API base URL. Defaults to https://api.rizamo.com/v1.")],
    required: [
      secretEnv("RIZAMO_API_KEY", "Rizamo API key with the inbox:read and inbox:write scopes."),
      secretEnv("RIZAMO_WEBHOOK_SECRET", "Signing secret (whsec_...) of the Rizamo webhook endpoint."),
    ],
  },
  factoryExport: "createRizamoAdapter",
  features: {
    postMessage: "yes",
    messageReplies: "no",
    editMessage: { status: "partial", label: "Review replies" },
    deleteMessage: { status: "partial", label: "Comments, per network" },
    fileUploads: "no",
    streaming: { status: "partial", label: "Buffered" },
    scheduledMessages: "no",
    cardFormat: { status: "partial", label: "Plain text" },
    buttons: "no",
    linkButtons: { status: "partial", label: "As text links" },
    selectMenus: "no",
    tables: "no",
    fields: "no",
    imagesInCards: "no",
    modals: "no",
    slashCommands: "no",
    mentions: "no",
    addReactions: { status: "partial", label: "Like (Facebook, LinkedIn)" },
    removeReactions: { status: "partial", label: "Like (Facebook, LinkedIn)" },
    typingIndicator: "no",
    markAsRead: "yes",
    messageUpdatedEvents: { status: "partial", label: "Edited reviews" },
    messageDeletedEvents: "no",
    directMessages: { status: "partial", label: "Instagram, Facebook" },
    ephemeralMessages: "no",
    userLookup: "no",
    parentSubject: { status: "partial", label: "Commented post" },
    nativeClient: "yes",
    customApiEndpoint: { status: "yes", label: "baseUrl" },
    fetchMessages: "yes",
    fetchSingleMessage: "yes",
    fetchThreadInfo: "yes",
    fetchChannelMessages: "no",
    listThreads: "no",
    fetchChannelInfo: "yes",
    postChannelMessage: "no",
  },
  group: "vendor-official",
  name: "Rizamo",
  packageName: "@rizamo/chat-sdk-adapter",
  peerDeps: [],
  // Pin to the published tag or its commit before submitting.
  readme: "https://github.com/rizamohq/rizamo-chat-sdk-adapter/tree/0.1.0",
  slug: "rizamo",
  type: "platform",
} as const satisfies CatalogAdapter;

// packages/create-chat-sdk/src/catalog/scaffold-spec.ts, in CLI_SCAFFOLD_SPEC (the factory reads its environment):
//
//   rizamo: {
//     invocation: { kind: "zero-arg" },
//   },
