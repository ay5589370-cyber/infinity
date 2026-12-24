import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  handleCleanupPublishedReelsHttp,
  runCleanupPublishedReelsBatch,
  validatePublishedCleanupItemLocation,
} from "../../supabase/functions/cleanup-published-reels/worker.ts";

function makeFakeJwt(role) {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=/g, "");
  const payload = btoa(JSON.stringify({ role, sub: "user-1" })).replace(/=/g, "");
  return `${header}.${payload}.sig`;
}

function makeItem(overrides = {}) {
  return {
    id: "item-1",
    reel_id: "reel-1",
    user_id: "u1",
    media_role: "video",
    storage_bucket: "private-reels",
    object_path: "u1/reel-1/video.mp4",
    ...overrides,
  };
}

/**
 * Local reference model of Migration 15's _internal_claim_published_reel_cleanup_items,
 * _internal_complete_published_reel_cleanup_item, and _internal_fail_published_reel_cleanup_item
 * matching exact SQL constraints (retry_count < 10, power(2, LEAST(retry_count, 6)), left(..., 300),
 * 5-minute lease, claim_token & status = 'processing' gating).
 */
function createCleanupQueueModel(initialRows = []) {
  const rows = initialRows.map((r) => ({
    retry_count: 0,
    status: "pending",
    claim_token: null,
    lease_expires_at_ms: null,
    next_retry_at_ms: null,
    last_error: null,
    created_at_ms: 0,
    ...r,
  }));

  return {
    rows,
    claim(limit, claimToken, nowMs) {
      const clamped = Math.min(Math.max(Math.trunc(limit ?? 25), 1), 100);
      const candidates = rows
        .filter(
          (c) =>
            c.retry_count < 10 &&
            (c.status === "pending" ||
              (c.status === "failed" && (c.next_retry_at_ms === null || c.next_retry_at_ms <= nowMs)) ||
              (c.status === "processing" && c.lease_expires_at_ms !== null && c.lease_expires_at_ms < nowMs))
        )
        .sort((a, b) => a.created_at_ms - b.created_at_ms)
        .slice(0, clamped);

      for (const c of candidates) {
        c.status = "processing";
        c.claim_token = claimToken;
        c.lease_expires_at_ms = nowMs + 5 * 60_000;
      }
      return candidates;
    },
    complete(itemId, claimToken, nowMs) {
      const row = rows.find(
        (r) =>
          r.id === itemId &&
          r.claim_token === claimToken &&
          r.status === "processing" &&
          r.lease_expires_at_ms !== null &&
          r.lease_expires_at_ms > nowMs
      );
      if (!row) return false;
      row.status = "deleted";
      row.lease_expires_at_ms = null;
      return true;
    },
    fail(itemId, claimToken, errorMsg, nowMs) {
      const row = rows.find(
        (r) => r.id === itemId && r.claim_token === claimToken && r.status === "processing"
      );
      if (!row) return false;
      const delayMinutes = Math.pow(2, Math.min(row.retry_count, 6)); // max 64 minutes
      row.status = "failed";
      row.lease_expires_at_ms = null;
      row.retry_count += 1;
      row.next_retry_at_ms = nowMs + delayMinutes * 60_000;
      row.last_error = String(errorMsg ?? "").slice(0, 300);
      return true;
    },
  };
}

describe("QA-9 Remediation — 1. Worker object-path & bucket validation", () => {
  it("accepts valid owner-prefixed video and thumbnail items", () => {
    expect(() => validatePublishedCleanupItemLocation(makeItem())).not.toThrow();
    expect(() =>
      validatePublishedCleanupItemLocation(
        makeItem({
          media_role: "thumbnail",
          storage_bucket: "private-thumbnails",
          object_path: "u1/reel-1_reel_thumb_01.webp",
        })
      )
    ).not.toThrow();
  });

  it("rejects traversal, backslashes, encoded sequences, query/fragment, wrong owner, and wrong bucket without calling Storage", async () => {
    const invalidItems = [
      makeItem({ object_path: "u1/../u2/video.mp4" }),
      makeItem({ object_path: "u1/./video.mp4" }),
      makeItem({ object_path: "u1\\reel-1\\video.mp4" }),
      makeItem({ object_path: "u1/%2e%2e/video.mp4" }),
      makeItem({ object_path: "u1/video.mp4?download=1" }),
      makeItem({ object_path: "u1/video.mp4#frag" }),
      makeItem({ object_path: "u2/reel-1/video.mp4" }),
      makeItem({ storage_bucket: "public-reels" }),
      makeItem({ media_role: "thumbnail", storage_bucket: "private-reels" }),
      makeItem({ user_id: "" }),
    ];

    const objectExists = vi.fn();
    const removeObject = vi.fn();
    const reserveObjectForDeletion = vi.fn();
    const failItem = vi.fn(async () => true);

    const res = await runCleanupPublishedReelsBatch({
      claimItems: async () => invalidItems,
      reserveObjectForDeletion,
      confirmObjectDeleted: vi.fn(async () => true),
      completeItem: vi.fn(async () => true),
      failItem,
      objectExists,
      removeObject,
      newUuid: () => "00000000-0000-4000-8000-000000000001",
    });

    expect(res.claimed).toBe(invalidItems.length);
    expect(res.completed).toBe(0);
    expect(res.failed).toBe(invalidItems.length);
    expect(reserveObjectForDeletion).not.toHaveBeenCalled();
    expect(objectExists).not.toHaveBeenCalled();
    expect(removeObject).not.toHaveBeenCalled();
    expect(failItem).toHaveBeenCalledTimes(invalidItems.length);
  });
});

describe("QA-9 Remediation — 2. cleanup-published-reels HTTP handler", () => {
  const baseDeps = () => ({
    claimItems: vi.fn(async () => []),
    reserveObjectForDeletion: vi.fn(async () => true),
    confirmObjectDeleted: vi.fn(async () => true),
    completeItem: vi.fn(async () => true),
    failItem: vi.fn(async () => true),
    objectExists: vi.fn(async () => ({ data: false, error: null })),
    removeObject: vi.fn(async () => ({ error: null })),
    newUuid: () => "00000000-0000-4000-8000-000000000002",
  });

  it("enforces 405 on GET, 401 on missing token, and 403 on anon/authenticated tokens", async () => {
    const getRes = await handleCleanupPublishedReelsHttp(
      { method: "GET", supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co", serviceRoleKey: "svc", token: makeFakeJwt("service_role") },
      baseDeps()
    );
    expect(getRes.status).toBe(405);

    const unauthRes = await handleCleanupPublishedReelsHttp(
      { method: "POST", supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co", serviceRoleKey: "svc", token: "" },
      baseDeps()
    );
    expect(unauthRes.status).toBe(401);

    for (const role of ["anon", "authenticated"]) {
      const forbiddenRes = await handleCleanupPublishedReelsHttp(
        { method: "POST", supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co", serviceRoleKey: "svc", token: makeFakeJwt(role) },
        baseDeps()
      );
      expect(forbiddenRes.status).toBe(403);
    }
  });

  it("clamps limit to 1..100 and returns 200 summary for service_role", async () => {
    const depsLow = baseDeps();
    const resLow = await handleCleanupPublishedReelsHttp(
      { method: "POST", supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co", serviceRoleKey: "svc", token: makeFakeJwt("service_role"), limit: 0 },
      depsLow
    );
    expect(resLow.status).toBe(200);
    expect(depsLow.claimItems).toHaveBeenCalledWith(1, "00000000-0000-4000-8000-000000000002");

    const depsHigh = baseDeps();
    const resHigh = await handleCleanupPublishedReelsHttp(
      { method: "POST", supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co", serviceRoleKey: "svc", token: makeFakeJwt("service_role"), limit: 500 },
      depsHigh
    );
    expect(resHigh.status).toBe(200);
    expect(depsHigh.claimItems).toHaveBeenCalledWith(100, "00000000-0000-4000-8000-000000000002");
  });
});

describe("QA-9 Remediation — 3. Retry, backoff, 300-char truncation, exhaustion & lease semantics", () => {
  it("matches Migration 15 exponential backoff (capped at 64 min), 300-char truncation, and retry_count = 10 exhaustion", () => {
    const m15Sql = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql"),
      "utf8"
    );
    expect(m15Sql).toContain("WHERE c.retry_count < 10");
    expect(m15Sql).toContain("power(2, LEAST(retry_count, 6))");
    expect(m15Sql).toContain("pg_catalog.left(COALESCE(p_error, ''), 300)");

    const queue = createCleanupQueueModel([{ id: "i1" }]);
    const t0 = 1_700_000_000_000;
    const longErr = "E".repeat(450);

    // Simulate 10 failures: backoff 1, 2, 4, 8, 16, 32, 64, 64, 64, 64 minutes
    let now = t0;
    const observedDelaysMin = [];
    for (let attempt = 0; attempt < 10; attempt++) {
      const claimed = queue.claim(25, `tok-${attempt}`, now);
      expect(claimed.length).toBe(1);
      expect(queue.fail("i1", `tok-${attempt}`, longErr, now)).toBe(true);
      const row = queue.rows[0];
      expect(row.retry_count).toBe(attempt + 1);
      expect(row.last_error.length).toBe(300);
      observedDelaysMin.push((row.next_retry_at_ms - now) / 60_000);
      now = row.next_retry_at_ms;
    }

    expect(observedDelaysMin).toEqual([1, 2, 4, 8, 16, 32, 64, 64, 64, 64]);
    // Exhausted at retry_count === 10: cannot be claimed again
    expect(queue.claim(25, "tok-exhausted", now + 999_999_999)).toEqual([]);
  });

  it("rejects stale claim_token and expired lease on complete, and allows re-claim after lease expiry", () => {
    const queue = createCleanupQueueModel([{ id: "i2" }]);
    const t0 = 1_700_000_000_000;
    const claimed1 = queue.claim(25, "tok-a", t0);
    expect(claimed1.length).toBe(1);

    // Stale claim_token rejected
    expect(queue.complete("i2", "tok-wrong", t0 + 1000)).toBe(false);
    // Expired lease rejected
    expect(queue.complete("i2", "tok-a", t0 + 5 * 60_000 + 1)).toBe(false);

    // Re-claim succeeds after lease expiry
    const claimed2 = queue.claim(25, "tok-b", t0 + 5 * 60_000 + 1);
    expect(claimed2.length).toBe(1);
    expect(claimed2[0].claim_token).toBe("tok-b");
    expect(queue.complete("i2", "tok-b", t0 + 5 * 60_000 + 2000)).toBe(true);
    expect(queue.rows[0].status).toBe("deleted");
  });
});

describe("QA-9 Remediation — 4. Idempotency & cross-reel/bucket isolation", () => {
  it("skips removeObject when object is already absent (404/NoSuchKey or false) and still completes item", async () => {
    const removeObject = vi.fn();
    const confirmObjectDeleted = vi.fn(async () => true);
    const completeItem = vi.fn(async () => true);

    const res = await runCleanupPublishedReelsBatch({
      claimItems: async () => [makeItem()],
      reserveObjectForDeletion: async () => true,
      confirmObjectDeleted,
      completeItem,
      failItem: vi.fn(async () => true),
      objectExists: async () => ({ data: false, error: { code: "NoSuchKey", status: 404 } }),
      removeObject,
      newUuid: () => "00000000-0000-4000-8000-000000000003",
    });

    expect(res).toEqual({ claimed: 1, completed: 1, failed: 0, errors: [] });
    expect(removeObject).not.toHaveBeenCalled();
    expect(confirmObjectDeleted).toHaveBeenCalledTimes(1);
    expect(completeItem).toHaveBeenCalledTimes(1);
  });

  it("never calls Storage exists/remove when reserveObjectForDeletion returns false (cross-reel reference)", async () => {
    const objectExists = vi.fn();
    const removeObject = vi.fn();
    const failItem = vi.fn(async () => true);

    const res = await runCleanupPublishedReelsBatch({
      claimItems: async () => [makeItem()],
      reserveObjectForDeletion: async () => false,
      confirmObjectDeleted: vi.fn(async () => true),
      completeItem: vi.fn(async () => true),
      failItem,
      objectExists,
      removeObject,
      newUuid: () => "00000000-0000-4000-8000-000000000004",
    });

    expect(res.completed).toBe(0);
    expect(res.failed).toBe(1);
    expect(objectExists).not.toHaveBeenCalled();
    expect(removeObject).not.toHaveBeenCalled();
    expect(failItem).toHaveBeenCalledWith(
      "item-1",
      "00000000-0000-4000-8000-000000000004",
      "Object still referenced or locked"
    );
  });
});

describe("QA-9 Hygiene — 5. HTTP rawBody parsing & worker completion boolean checks", () => {
  const makeDeps = (overrides = {}) => ({
    claimItems: vi.fn(async () => [makeItem()]),
    reserveObjectForDeletion: vi.fn(async () => true),
    confirmObjectDeleted: vi.fn(async () => true),
    completeItem: vi.fn(async () => true),
    failItem: vi.fn(async () => true),
    objectExists: vi.fn(async () => ({ data: false, error: null })),
    removeObject: vi.fn(async () => ({ error: null })),
    newUuid: () => "00000000-0000-4000-8000-000000000005",
    ...overrides,
  });

  it("handles null, primitive, and array JSON POST bodies safely, rejects malformed JSON with 400, and parses valid JSON object limit", async () => {
    for (const rawBody of ["null", '"hello"', "123", "true", "[1,2]"]) {
      const deps = makeDeps({ claimItems: vi.fn(async () => []) });
      const res = await handleCleanupPublishedReelsHttp(
        {
          method: "POST",
          supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
          serviceRoleKey: "svc",
          token: makeFakeJwt("service_role"),
          rawBody,
        },
        deps
      );
      expect(res.status).toBe(200);
      expect(deps.claimItems).toHaveBeenCalledWith(25, "00000000-0000-4000-8000-000000000005");
    }

    const badJsonRes = await handleCleanupPublishedReelsHttp(
      {
        method: "POST",
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        serviceRoleKey: "svc",
        token: makeFakeJwt("service_role"),
        rawBody: "{bad",
      },
      makeDeps()
    );
    expect(badJsonRes.status).toBe(400);

    const validDeps = makeDeps({ claimItems: vi.fn(async () => []) });
    const validRes = await handleCleanupPublishedReelsHttp(
      {
        method: "POST",
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        serviceRoleKey: "svc",
        token: makeFakeJwt("service_role"),
        rawBody: '{"limit": 10}',
      },
      validDeps
    );
    expect(validRes.status).toBe(200);
    expect(validDeps.claimItems).toHaveBeenCalledWith(10, "00000000-0000-4000-8000-000000000005");
  });

  it("does not increment completed when confirmObjectDeleted or completeItem returns false, and increments once on success", async () => {
    const fail1 = vi.fn(async () => true);
    const resConfirmFalse = await runCleanupPublishedReelsBatch(
      makeDeps({ confirmObjectDeleted: vi.fn(async () => false), failItem: fail1 })
    );
    expect(resConfirmFalse.completed).toBe(0);
    expect(resConfirmFalse.failed).toBe(1);
    expect(fail1).toHaveBeenCalledTimes(1);

    const fail2 = vi.fn(async () => true);
    const resCompleteFalse = await runCleanupPublishedReelsBatch(
      makeDeps({ completeItem: vi.fn(async () => false), failItem: fail2 })
    );
    expect(resCompleteFalse.completed).toBe(0);
    expect(resCompleteFalse.failed).toBe(1);
    expect(fail2).toHaveBeenCalledTimes(1);

    const resOk = await runCleanupPublishedReelsBatch(makeDeps());
    expect(resOk).toEqual({ claimed: 1, completed: 1, failed: 0, errors: [] });
  });
});
