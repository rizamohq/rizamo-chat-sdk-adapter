import { ValidationError } from "@chat-adapter/shared";
import { describe, expect, it } from "vitest";
import { RizamoAdapter } from "../src/adapter.js";
import { accountIdFromChannelId, channelIdFromThreadId, decodeThreadId, encodeThreadId } from "../src/thread-id.js";
import { commentThread, dmThread, fakeApi, reviewThread } from "./fixtures.js";

describe("thread ids", () => {
  it("round-trips every kind", () => {
    for (const thread of [commentThread, dmThread, reviewThread]) {
      const data = { accountId: thread.accountId, network: thread.network, kind: thread.kind, threadId: thread.id };
      const id = encodeThreadId(data);
      expect(id).toBe(`rizamo:${thread.accountId}:${thread.network}:${thread.kind}:${thread.id}`);
      expect(decodeThreadId(id)).toEqual(data);
      expect(channelIdFromThreadId(id)).toBe(`rizamo:${thread.accountId}`);
      expect(accountIdFromChannelId(channelIdFromThreadId(id))).toBe(thread.accountId);
    }
  });

  it("refuses ids that are not Rizamo's", () => {
    for (const bad of ["slack:C1:123", "rizamo:acc_1:thr_1", "rizamo:acc_1:instagram:story:thr_1", "rizamo:acc_1:Instagram:comment:thr_1", "rizamo::instagram:comment:thr_1", "rizamo:acc_1:instagram:comment:thr_1:extra"]) {
      expect(() => decodeThreadId(bad), bad).toThrow(ValidationError);
    }
    expect(() => encodeThreadId({ accountId: "acc:1", network: "instagram", kind: "comment", threadId: "thr_1" })).toThrow(ValidationError);
    expect(() => accountIdFromChannelId("rizamo:acc_1:x")).toThrow(ValidationError);
  });

  it("tells DMs from comment threads and reviews", () => {
    const adapter = new RizamoAdapter({ client: fakeApi({}).client() });
    expect(adapter.isDM(adapter.threadIdFor(dmThread))).toBe(true);
    expect(adapter.isDM(adapter.threadIdFor(commentThread))).toBe(false);
    expect(adapter.isDM(adapter.threadIdFor(reviewThread))).toBe(false);
    expect(adapter.isDM("not-a-thread")).toBe(false);
  });
});
