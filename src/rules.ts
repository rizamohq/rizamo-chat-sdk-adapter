import type { RizamoNetwork, RizamoThreadKind } from "./types.js";

// What Rizamo refuses before a reply reaches a network, checked here too so a bot learns it before the call. Rizamo's API
// stays the authority: it also checks what needs its records (the account's login, plan and permissions, and a
// message's 24 hours). Kept in step with Rizamo's contract: `replyProblem` in packages/contract/src/inbox.ts,
// `COMMENT_LIMITS` and `textLength` in packages/facts, `BLUESKY_MESSAGE_LENGTH` in packages/contract/src/inbox.ts, and the
// `text` field of `POST /v1/inbox/threads/{id}/messages`.

const NAMES: Record<string, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  threads: "Threads",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  google: "Google Business Profile",
  bluesky: "Bluesky",
  x: "X",
  pinterest: "Pinterest",
};

export const networkName = (network: string): string => NAMES[network] ?? network;

/** Networks whose comments Rizamo reads and answers. LinkedIn's on Pages only. */
export const COMMENT_NETWORKS: ReadonlySet<string> = new Set(["instagram", "facebook", "tiktok", "threads", "linkedin", "youtube", "bluesky"]);
/** Networks with private messages in Rizamo's inbox. */
export const MESSAGE_NETWORKS: ReadonlySet<string> = new Set(["instagram", "facebook", "bluesky"]);
/** Networks whose reviews are threads. */
export const REVIEW_NETWORKS: ReadonlySet<string> = new Set(["google"]);

/** The API's longest reply, in UTF-16 units, whatever the thread. */
export const REPLY_MAX = 2000;
/** The longest reply under a comment each network takes, where it is shorter than `REPLY_MAX`'s 2,000. */
export const COMMENT_LIMITS: Readonly<Record<string, number>> = { instagram: 2200, facebook: 8000, tiktok: 1200, threads: 500, youtube: 10000, linkedin: 1248, bluesky: 300 };
/** Bluesky's longest private message, in characters as people see them (`chat.bsky.convo.defs#messageInput`). */
export const BLUESKY_MESSAGE_LENGTH = 1000;
/** Google's longest reply to a review, in UTF-8 bytes (`reviews.updateReply`). */
export const REVIEW_REPLY_BYTES = 4096;

/** Code points that belong to an emoji: pictographs, skin tones, flags' letters, joiners, the emoji variation selector and keycaps. */
const EMOJI_PART = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|⃣/u;
const utf8Bytes = (codePoint: number) => (codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4);
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Characters as people see them: an emoji with its skin tone, or a flag, is one. */
function graphemes(text: string): number {
  let count = 0;
  for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) count++;
  return count;
}

/**
 * A reply's length as its network counts it: Threads counts an emoji as its UTF-8 bytes, Bluesky counts characters as
 * people see them, the others count code points.
 */
export function replyLength(network: string, text: string): number {
  if (network === "bluesky") return graphemes(text);
  if (network === "threads") return [...text].reduce((n, c) => n + (EMOJI_PART.test(c) ? utf8Bytes(c.codePointAt(0)!) : 1), 0);
  return [...text].length;
}

/** Why this reply cannot go to a thread of this network and kind, in plain words, or null when Rizamo would send it. */
export function replyProblem(target: { network: RizamoNetwork | string; kind: RizamoThreadKind | string }, text: string): string | null {
  const name = networkName(target.network);
  if (text.trim() === "") return "A reply needs some text.";
  if (target.kind === "mention") return "Rizamo does not collect mentions yet.";
  if (target.kind === "dm" && !MESSAGE_NETWORKS.has(target.network)) return `${name} has no private messages in Rizamo.`;
  if (target.kind === "review" && !REVIEW_NETWORKS.has(target.network)) return `${name} has no reviews in Rizamo.`;
  if (target.kind === "comment" && !COMMENT_NETWORKS.has(target.network)) return `Rizamo does not answer comments on ${name}.`;
  if (text.length > REPLY_MAX) return `Rizamo takes replies of up to ${REPLY_MAX.toLocaleString("en-US")} characters.`;
  if (target.kind === "dm" && target.network === "bluesky" && replyLength("bluesky", text) > BLUESKY_MESSAGE_LENGTH) {
    return `${name} takes messages of up to ${BLUESKY_MESSAGE_LENGTH.toLocaleString("en-US")} characters.`;
  }
  if (target.kind === "review") {
    if (bytes(text) > REVIEW_REPLY_BYTES) {
      return `${name} takes replies to reviews of up to ${REVIEW_REPLY_BYTES.toLocaleString("en-US")} bytes (about as many letters; an emoji counts 4).`;
    }
    return null;
  }
  const limit = target.kind === "comment" ? COMMENT_LIMITS[target.network] : undefined;
  if (limit !== undefined && replyLength(target.network, text) > limit) {
    return `${name} takes replies to comments of up to ${limit.toLocaleString("en-US")} characters.`;
  }
  return null;
}
