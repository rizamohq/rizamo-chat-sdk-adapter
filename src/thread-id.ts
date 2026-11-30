import { ValidationError } from "@chat-adapter/shared";
import type { RizamoNetwork, RizamoThreadId, RizamoThreadKind } from "./types.js";

export const ADAPTER_NAME = "rizamo";

const KINDS: ReadonlySet<string> = new Set<RizamoThreadKind>(["comment", "dm", "review", "mention"]);
/** A network key: lowercase letters, so a network Rizamo adds later still decodes. */
const NETWORK = /^[a-z]+$/;

function part(value: string, what: string): string {
  if (!value || value.includes(":")) {
    throw new ValidationError(ADAPTER_NAME, `A Rizamo thread id needs ${what} without colons, got "${value}".`);
  }
  return value;
}

/** `rizamo:{accountId}:{network}:{kind}:{threadId}`. The network and kind ride along so rules need no API call. */
export function encodeThreadId(data: RizamoThreadId): string {
  if (!NETWORK.test(data.network)) throw new ValidationError(ADAPTER_NAME, `Unknown network "${data.network}".`);
  if (!KINDS.has(data.kind)) throw new ValidationError(ADAPTER_NAME, `Unknown thread kind "${data.kind}".`);
  return [ADAPTER_NAME, part(data.accountId, "an account id"), data.network, data.kind, part(data.threadId, "a thread id")].join(":");
}

export function decodeThreadId(threadId: string): RizamoThreadId {
  const parts = threadId.split(":");
  const [prefix, accountId, network, kind, id] = parts;
  if (parts.length !== 5 || prefix !== ADAPTER_NAME || !accountId || !id || !network || !NETWORK.test(network) || !kind || !KINDS.has(kind)) {
    throw new ValidationError(ADAPTER_NAME, `Invalid Rizamo thread id "${threadId}": expected rizamo:{accountId}:{network}:{kind}:{threadId}.`);
  }
  return { accountId, network: network as RizamoNetwork, kind: kind as RizamoThreadKind, threadId: id };
}

/** One account is one channel: `rizamo:{accountId}`. */
export function channelIdFromThreadId(threadId: string): string {
  return `${ADAPTER_NAME}:${decodeThreadId(threadId).accountId}`;
}

export function accountIdFromChannelId(channelId: string): string {
  const [prefix, accountId, ...rest] = channelId.split(":");
  if (prefix !== ADAPTER_NAME || !accountId || rest.length > 0) {
    throw new ValidationError(ADAPTER_NAME, `Invalid Rizamo channel id "${channelId}": expected rizamo:{accountId}.`);
  }
  return accountId;
}
