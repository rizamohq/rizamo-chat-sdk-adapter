import { describe, expect, it } from "vitest";
import { replyLength, replyProblem } from "../src/rules.js";

describe("replyProblem", () => {
  it("lets each network's longest comment reply through, and refuses one character more", () => {
    const limits: Record<string, number> = { instagram: 2000, facebook: 2000, youtube: 2000, tiktok: 1200, threads: 500, linkedin: 1248 };
    for (const [network, limit] of Object.entries(limits)) {
      expect(replyProblem({ network, kind: "comment" }, "a".repeat(limit)), network).toBeNull();
      expect(replyProblem({ network, kind: "comment" }, "a".repeat(limit + 1)), network).not.toBeNull();
    }
  });

  it("counts an emoji as its UTF-8 bytes on Threads only", () => {
    expect(replyLength("threads", "\u{1F600}")).toBe(4);
    expect(replyLength("threads", "é")).toBe(1);
    expect(replyLength("instagram", "\u{1F600}")).toBe(1);
    expect(replyLength("threads", "\u{1F44D}\u{1F3FD}")).toBe(8);
  });

  it("measures a review's reply in bytes, within the API's 2,000 characters", () => {
    expect(replyProblem({ network: "google", kind: "review" }, "é".repeat(2000))).toBeNull();
    // The euro sign is one UTF-16 unit and three UTF-8 bytes: 1,366 of them are 4,098 bytes.
    expect(replyProblem({ network: "google", kind: "review" }, "\u20ac".repeat(1365))).toBeNull();
    expect(replyProblem({ network: "google", kind: "review" }, "\u20ac".repeat(1366))).toMatch(/4,096 bytes/);
    expect(replyProblem({ network: "google", kind: "review" }, "a".repeat(2001))).toMatch(/2,000 characters/);
  });

  it("knows which networks have messages and reviews", () => {
    expect(replyProblem({ network: "instagram", kind: "dm" }, "hi")).toBeNull();
    expect(replyProblem({ network: "facebook", kind: "dm" }, "hi")).toBeNull();
    for (const network of ["tiktok", "threads", "linkedin", "youtube", "google"]) {
      expect(replyProblem({ network, kind: "dm" }, "hi"), network).toMatch(/no private messages/);
    }
    expect(replyProblem({ network: "facebook", kind: "review" }, "hi")).toMatch(/no reviews/);
    expect(replyProblem({ network: "google", kind: "comment" }, "hi")).toMatch(/does not answer comments/);
    expect(replyProblem({ network: "instagram", kind: "mention" }, "hi")).toMatch(/mentions/);
  });
});
