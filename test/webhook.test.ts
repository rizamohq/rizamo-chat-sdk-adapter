import { Webhook } from "standardwebhooks";
import { describe, expect, it } from "vitest";
import { verifyRizamoWebhook } from "../src/webhook.js";
import { commentReceived, OTHER_SECRET, SECRET, signDelivery } from "./fixtures.js";

const body = JSON.stringify(commentReceived);

describe("verifyRizamoWebhook", () => {
  it("accepts a delivery signed with the endpoint's secret", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: SECRET, headers, body })).toMatchObject({ ok: true, id: commentReceived.id });
  });

  it("reads headers from a Headers object, in any case", async () => {
    const signed = await signDelivery(body);
    const headers = new Headers(Object.fromEntries(Object.entries(signed).map(([k, v]) => [k.toUpperCase(), v])));
    expect((await verifyRizamoWebhook({ secret: SECRET, headers, body })).ok).toBe(true);
  });

  it("refuses a wrong secret", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: OTHER_SECRET, headers, body })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("refuses a body changed after signing", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: SECRET, headers, body: body.replace("vegan", "gluten-free") })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("refuses a body parsed and serialized again when that changes its bytes", async () => {
    const spaced = JSON.stringify(commentReceived, null, 2);
    const headers = await signDelivery(spaced);
    expect((await verifyRizamoWebhook({ secret: SECRET, headers, body: JSON.stringify(JSON.parse(spaced)) })).ok).toBe(false);
  });

  it("refuses a timestamp older than five minutes, and one too far ahead", async () => {
    const old = await signDelivery(body, { at: new Date(Date.now() - 301_000) });
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: old, body })).toEqual({ ok: false, reason: "expired" });
    const ahead = await signDelivery(body, { at: new Date(Date.now() + 301_000) });
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: ahead, body })).toEqual({ ok: false, reason: "expired" });
    const recent = await signDelivery(body, { at: new Date(Date.now() - 290_000) });
    expect((await verifyRizamoWebhook({ secret: SECRET, headers: recent, body })).ok).toBe(true);
  });

  it("refuses an old delivery even when its signature matches", async () => {
    const at = new Date("2026-11-03T10:15:02Z");
    const headers = await signDelivery(body, { at });
    expect((await verifyRizamoWebhook({ secret: SECRET, headers, body, now: at.getTime() })).ok).toBe(true);
    expect(await verifyRizamoWebhook({ secret: SECRET, headers, body, now: at.getTime() + 3_600_000 })).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses missing headers and a timestamp that is not a number", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: { ...headers, "webhook-signature": "" }, body })).toEqual({ ok: false, reason: "missing_headers" });
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: { ...headers, "webhook-timestamp": "soon" }, body })).toEqual({ ok: false, reason: "bad_timestamp" });
  });

  it("refuses a signature that is not base64 without throwing", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: { ...headers, "webhook-signature": "v1,***not base64***" }, body })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyRizamoWebhook({ secret: SECRET, headers: { ...headers, "webhook-signature": "v2,abc" }, body })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("reports a secret that is not base64", async () => {
    const headers = await signDelivery(body);
    expect(await verifyRizamoWebhook({ secret: "whsec_***", headers, body })).toEqual({ ok: false, reason: "bad_secret" });
  });

  it("accepts either secret while a rotation signs with both", async () => {
    const headers = await signDelivery(body, { secrets: [OTHER_SECRET, SECRET] });
    expect(headers["webhook-signature"]?.split(" ")).toHaveLength(2);
    expect((await verifyRizamoWebhook({ secret: SECRET, headers, body })).ok).toBe(true);
    expect((await verifyRizamoWebhook({ secret: OTHER_SECRET, headers, body })).ok).toBe(true);
  });

  it("agrees with the standardwebhooks library both ways", async () => {
    const library = new Webhook(SECRET);
    const at = new Date();
    const theirs = library.sign(commentReceived.id, at, body);
    const headers = { "webhook-id": commentReceived.id, "webhook-timestamp": String(Math.floor(at.getTime() / 1000)), "webhook-signature": theirs };
    expect((await verifyRizamoWebhook({ secret: SECRET, headers, body })).ok).toBe(true);
    const ours = await signDelivery(body, { id: commentReceived.id, at });
    expect(library.verify(body, ours)).toEqual(commentReceived);
  });
});
