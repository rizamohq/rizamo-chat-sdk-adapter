// Rizamo signs its webhooks as Standard Webhooks does (https://www.standardwebhooks.com): `webhook-id` (the event's id),
// `webhook-timestamp` (seconds) and `webhook-signature`, `v1,` and the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`
// keyed with the base64 after `whsec_`. After a rotation the header carries two signatures, separated by a space, one
// per secret. Web Crypto only, so it runs on Node, Edge and Workers alike.

/** How far a delivery's timestamp may be from now, either way, before it is refused as a replay. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookVerification =
  | { ok: true; id: string; timestamp: number }
  | { ok: false; reason: "missing_headers" | "bad_timestamp" | "expired" | "bad_secret" | "bad_signature" };

type HeaderSource = Headers | Record<string, string | null | undefined>;

function header(headers: HeaderSource, name: string): string | null {
  if (headers instanceof Headers) return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? (headers[key] ?? null) : null;
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Checks a delivery against the endpoint's signing secret. Pass the raw body, as received: parsing and serializing it
 * again changes the bytes. Refuses a timestamp more than `toleranceSeconds` from now, so an old delivery cannot be
 * replayed.
 */
export async function verifyRizamoWebhook(input: {
  secret: string;
  headers: HeaderSource;
  body: string;
  /** Milliseconds since the epoch. Defaults to now. */
  now?: number;
  toleranceSeconds?: number;
}): Promise<WebhookVerification> {
  const id = header(input.headers, "webhook-id");
  const timestamp = header(input.headers, "webhook-timestamp");
  const signature = header(input.headers, "webhook-signature");
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };
  const seconds = Number(timestamp);
  const now = (input.now ?? Date.now()) / 1000;
  if (Math.abs(now - seconds) > (input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS)) return { ok: false, reason: "expired" };

  const raw = fromBase64(input.secret.startsWith("whsec_") ? input.secret.slice(6) : input.secret);
  if (!raw || raw.length === 0) return { ok: false, reason: "bad_secret" };
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${input.body}`);

  for (const part of signature.split(" ")) {
    if (!part.startsWith("v1,")) continue;
    const given = fromBase64(part.slice(3));
    // `verify` compares in constant time.
    if (given && given.length === 32 && (await crypto.subtle.verify("HMAC", key, given, signed))) return { ok: true, id, timestamp: seconds };
  }
  return { ok: false, reason: "bad_signature" };
}
