import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isServiceRoleAuthorized, isTrustedTusUploadUrl } from "../../supabase/functions/_shared/authAndSsrf.ts";
import { handleInitReelTusUpload } from "../../supabase/functions/init-reel-tus-upload/worker.ts";
import { handleVerifyAndFinalizeReel } from "../../supabase/functions/verify-and-finalize-reel/worker.ts";
import { handleCleanupReelUploadHttp, runCleanupReelUploadBatch } from "../../supabase/functions/cleanup-reel-upload/worker.ts";
import { runCleanupPublishedReelsBatch } from "../../supabase/functions/cleanup-published-reels/worker.ts";
import { MediaValidationError } from "../../supabase/functions/_shared/mediaValidator.ts";

const FUTURE = new Date(Date.now() + 3600_000).toISOString();

function makeFakeJwt(role) {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=/g, "");
  const payload = btoa(JSON.stringify({ role, sub: "user-1" })).replace(/=/g, "");
  return `${header}.${payload}.sig`;
}

describe("Stage 5B Edge Function security & concurrency", () => {
  it("F-1: rejects ordinary authenticated JWTs for service-role cleanup and global cleanup", async () => {
    const authJwt = makeFakeJwt("authenticated");
    const anonJwt = makeFakeJwt("anon");
    const serviceJwt = makeFakeJwt("service_role");

    expect(isServiceRoleAuthorized(authJwt, "svc-secret")).toBe(false);
    expect(isServiceRoleAuthorized(anonJwt, "svc-secret")).toBe(false);
    expect(isServiceRoleAuthorized(serviceJwt, "svc-secret")).toBe(true);

    const claimExpiredSessions = vi.fn(async () => []);
    const res = await handleCleanupReelUploadHttp(
      {
        token: authJwt,
        serviceRoleKey: "svc-secret",
        getAuthenticatedUserId: async () => "u1",
      },
      {
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        claimExpiredSessions,
        failCleanupSession: vi.fn(async () => true),
        reserveObjectForDeletion: vi.fn(async () => true),
        confirmObjectDeleted: vi.fn(async () => true),
        finalizeRelease: vi.fn(async () => ({ ok: true })),
        objectExists: vi.fn(async () => ({ data: false, error: { code: "NoSuchKey", status: 404 } })),
        removeObject: vi.fn(async () => ({ error: null })),
        deleteTusUpload: vi.fn(async () => ({ ok: true, status: 204 })),
        newUuid: () => "00000000-0000-4000-8000-000000000001",
      },
    );
    expect(res.status).toBe(403);
    expect(claimExpiredSessions).not.toHaveBeenCalled();

    // Cross-user single-session cleanup is also rejected
    const crossUserRes = await handleCleanupReelUploadHttp(
      {
        token: authJwt,
        serviceRoleKey: "svc-secret",
        sessionId: "s-other",
        getAuthenticatedUserId: async () => "u1",
      },
      {
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        claimExpiredSessions,
        getSessionById: async () => ({
          id: "s-other",
          user_id: "u2",
          status: "cleanup_pending",
          storage_bucket: "private-reels",
          object_path: "u2/s-other/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u2/s-other_reel_thumb_01.webp",
          tus_upload_id: null,
          video_deleted_at: null,
          thumbnail_deleted_at: null,
        }),
        failCleanupSession: vi.fn(async () => true),
        reserveObjectForDeletion: vi.fn(async () => true),
        confirmObjectDeleted: vi.fn(async () => true),
        finalizeRelease: vi.fn(async () => ({ ok: true })),
        objectExists: vi.fn(async () => ({ data: false, error: { code: "NoSuchKey", status: 404 } })),
        removeObject: vi.fn(async () => ({ error: null })),
        deleteTusUpload: vi.fn(async () => ({ ok: true, status: 204 })),
        newUuid: () => "00000000-0000-4000-8000-000000000001",
      },
    );
    expect(crossUserRes.status).toBe(403);
  });

  it("F-4: init-reel-tus-upload serializes BEFORE TUS POST (409 on in_flight without calling TUS POST) and sends x-upsert: false", async () => {
    const fetchFn = vi.fn();
    const res = await handleInitReelTusUpload(
      { userId: "u1", userJwt: "jwt", sessionId: "s1", uploadLength: 1024 },
      {
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        anonKey: "anon",
        fetchFn,
        newUuid: () => "00000000-0000-4000-8000-000000000001",
        getSession: async () => ({
          id: "s1",
          user_id: "u1",
          status: "reserved",
          expires_at: FUTURE,
          storage_bucket: "private-reels",
          object_path: "u1/s1/video.mp4",
          expected_mime_type: "video/mp4",
          tus_upload_id: null,
        }),
        claimTusInit: async () => ({ claimed: false, reason: "in_flight" }),
        releaseTusInitClaim: vi.fn(async () => true),
        registerTusUpload: vi.fn(),
      },
    );
    expect(res.status).toBe(409);
    expect(fetchFn).not.toHaveBeenCalled();

    // Fresh init sends x-upsert: false and releases claim + deletes TUS on DB failure
    const fetch2 = vi.fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { Location: "/storage/v1/upload/resumable/new-id" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const releaseClaim = vi.fn(async () => true);

    const res2 = await handleInitReelTusUpload(
      { userId: "u1", userJwt: "jwt", sessionId: "s1", uploadLength: 1024 },
      {
        supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
        anonKey: "anon",
        fetchFn: fetch2,
        newUuid: () => "00000000-0000-4000-8000-000000000001",
        getSession: async () => ({
          id: "s1",
          user_id: "u1",
          status: "reserved",
          expires_at: FUTURE,
          storage_bucket: "private-reels",
          object_path: "u1/s1/video.mp4",
          expected_mime_type: "video/mp4",
          tus_upload_id: null,
        }),
        claimTusInit: async () => ({
          claimed: true,
          storage_bucket: "private-reels",
          object_path: "u1/s1/video.mp4",
          expected_mime_type: "video/mp4",
        }),
        releaseTusInitClaim: releaseClaim,
        registerTusUpload: async () => {
          throw new Error("db failure");
        },
      },
    );
    expect(res2.status).toBe(503);
    expect(fetch2.mock.calls[0][1].headers["x-upsert"]).toBe("false");
    expect(fetch2.mock.calls[1][1].method).toBe("DELETE");
    expect(releaseClaim).toHaveBeenCalledTimes(1);
  });

  it("F-4: SSRF protection rejects untrusted TUS URLs", async () => {
    const base = "https://ddqmuztidkjnbfafmifh.supabase.co";
    expect(isTrustedTusUploadUrl(`${base}/storage/v1/upload/resumable/abc123`, base)).toBe(true);
    expect(isTrustedTusUploadUrl("https://ddqmuztidkjnbfafmifh.storage.supabase.co/storage/v1/upload/resumable/abc123", base)).toBe(true);
    expect(isTrustedTusUploadUrl("https://evil.example/storage/v1/upload/resumable/abc123", base)).toBe(false);
    expect(isTrustedTusUploadUrl("http://ddqmuztidkjnbfafmifh.supabase.co/storage/v1/upload/resumable/abc123", base)).toBe(false);

    const deleteTusUpload = vi.fn(async () => ({ ok: true, status: 204 }));
    const failCleanupSession = vi.fn(async () => true);
    const summary = await runCleanupReelUploadBatch({
      supabaseUrl: base,
      claimExpiredSessions: async () => [
        {
          id: "s-evil",
          user_id: "u1",
          storage_bucket: "private-reels",
          object_path: "u1/s-evil/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u1/s-evil_reel_thumb_01.webp",
          tus_upload_id: "https://evil.example/steal-key",
          video_deleted_at: null,
          thumbnail_deleted_at: null,
        },
      ],
      failCleanupSession,
      reserveObjectForDeletion: async () => true,
      confirmObjectDeleted: async () => true,
      finalizeRelease: vi.fn(async () => ({ ok: true })),
      objectExists: async () => ({ data: false, error: { code: "NoSuchKey", status: 404 } }),
      removeObject: async () => ({ error: null }),
      deleteTusUpload,
      newUuid: () => "00000000-0000-4000-8000-000000000001",
    });

    expect(deleteTusUpload).not.toHaveBeenCalled();
    expect(failCleanupSession).toHaveBeenCalledTimes(1);
    expect(summary.errors.length).toBe(1);
  });

  it("F-6: verify-and-finalize-reel uses atomic commitPublication and handles 422 vs 503", async () => {
    const markCleanupPending = vi.fn(async () => {});
    const commitPublication = vi.fn(async () => ({ ok: true, reel_id: "s1", idempotent: false }));

    const resOk = await handleVerifyAndFinalizeReel(
      { userId: "u1", sessionId: "s1", caption: "hi" },
      {
        getSession: async () => ({
          id: "s1",
          user_id: "u1",
          status: "verified",
          expires_at: FUTURE,
          storage_bucket: "private-reels",
          object_path: "u1/s1/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u1/s1_reel_thumb_01.webp",
          expected_mime_type: "video/mp4",
        }),
        createSignedUrl: async () => "https://signed.example/obj",
        headObjectSize: async () => 1024,
        fetchRange: async () => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
        markVerified: vi.fn(),
        commitPublication,
        markCleanupPending,
      },
    );
    expect(resOk.status).toBe(200);
    expect(commitPublication).toHaveBeenCalledTimes(1);

    const res422 = await handleVerifyAndFinalizeReel(
      { userId: "u1", sessionId: "s1" },
      {
        getSession: async () => ({
          id: "s1",
          user_id: "u1",
          status: "reserved",
          expires_at: FUTURE,
          storage_bucket: "private-reels",
          object_path: "u1/s1/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u1/s1_reel_thumb_01.webp",
          expected_mime_type: "video/mp4",
        }),
        createSignedUrl: async () => "https://signed.example/obj",
        headObjectSize: async () => 1024,
        fetchRange: async () => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
        createVideoRangeReader: () => ({
          size: 1024,
          readRange: async () => {
            throw new MediaValidationError("MP4_ENCRYPTED", "Encrypted", true);
          },
        }),
        markVerified: vi.fn(),
        commitPublication,
        markCleanupPending,
      },
    );
    expect(res422.status).toBe(422);
    expect(markCleanupPending).toHaveBeenCalledTimes(1);
  });

  it("F-3: cleanup-reel-upload passes claimToken for lease-fenced release and uses TUS DELETE vs NULL fallback", async () => {
    const deleteTusUpload = vi.fn(async () => ({ ok: true, status: 204 }));
    const finalizeRelease = vi.fn(async () => ({ ok: true, released: true }));

    const summary = await runCleanupReelUploadBatch({
      supabaseUrl: "https://ddqmuztidkjnbfafmifh.supabase.co",
      claimExpiredSessions: async () => [
        {
          id: "s-tus",
          user_id: "u1",
          storage_bucket: "private-reels",
          object_path: "u1/s-tus/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u1/s-tus_reel_thumb_01.webp",
          tus_upload_id: "https://ddqmuztidkjnbfafmifh.supabase.co/storage/v1/upload/resumable/tus-1",
          video_deleted_at: null,
          thumbnail_deleted_at: null,
        },
        {
          id: "s-null",
          user_id: "u1",
          storage_bucket: "private-reels",
          object_path: "u1/s-null/video.mp4",
          thumbnail_bucket: "private-thumbnails",
          thumbnail_path: "u1/s-null_reel_thumb_01.webp",
          tus_upload_id: null,
          video_deleted_at: null,
          thumbnail_deleted_at: null,
        },
      ],
      failCleanupSession: vi.fn(async () => true),
      reserveObjectForDeletion: async () => true,
      confirmObjectDeleted: async () => true,
      finalizeRelease,
      objectExists: async () => ({ data: false, error: { code: "NoSuchKey", status: 404 } }),
      removeObject: async () => ({ error: null }),
      deleteTusUpload,
      newUuid: () => "00000000-0000-4000-8000-000000000001",
    });

    expect(summary.errors).toEqual([]);
    expect(deleteTusUpload).toHaveBeenCalledTimes(1);
    expect(finalizeRelease).toHaveBeenCalledWith("s-tus", "video", "00000000-0000-4000-8000-000000000001");
  });

  it("cleanup-published-reels fails item safely when object is still referenced or exists() returns 500", async () => {
    const failItem = vi.fn(async () => true);
    const completeItem = vi.fn(async () => true);

    const res = await runCleanupPublishedReelsBatch({
      claimItems: async () => [
        {
          id: "item-ref",
          reel_id: "r1",
          user_id: "u1",
          media_role: "video",
          storage_bucket: "private-reels",
          object_path: "u1/r1/video.mp4",
        },
        {
          id: "item-err",
          reel_id: "r2",
          user_id: "u1",
          media_role: "thumbnail",
          storage_bucket: "private-thumbnails",
          object_path: "u1/r2_reel_thumb_01.webp",
        },
      ],
      reserveObjectForDeletion: async (_b, p) => !p.includes("r1"),
      confirmObjectDeleted: async () => true,
      completeItem,
      failItem,
      objectExists: async () => ({ data: false, error: { status: 500, message: "Internal error" } }),
      removeObject: async () => ({ error: null }),
      newUuid: () => "00000000-0000-4000-8000-000000000002",
    });

    expect(res.completed).toBe(0);
    expect(res.failed).toBe(2);
    expect(completeItem).not.toHaveBeenCalled();
    expect(failItem).toHaveBeenCalledTimes(2);
  });
});

describe("Migration 15 static SQL & Revision 4 compliance checks", () => {
  const sqlPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql",
  );
  const sql = fs.readFileSync(sqlPath, "utf8");

  it("enforces SECURITY DEFINER, empty search_path, OWNER TO postgres, and service_role-only _internal_* grants", () => {
    const fnMatches = [...sql.matchAll(/CREATE OR REPLACE FUNCTION\s+([a-zA-Z0-9_.]+)\(/g)].map((m) => m[1]);
    expect(fnMatches.length).toBeGreaterThanOrEqual(19);

    const secDefCount = (sql.match(/SECURITY DEFINER/g) ?? []).length;
    const searchPathCount = (sql.match(/SET search_path = ''/g) ?? []).length;
    const ownerCount = (sql.match(/OWNER TO postgres;/g) ?? []).length;
    expect(secDefCount).toBe(fnMatches.length);
    expect(searchPathCount).toBe(fnMatches.length);
    expect(ownerCount).toBe(fnMatches.length);

    const internalFns = fnMatches.filter((f) => f.startsWith("public._internal_"));
    expect(internalFns.length).toBe(15);
    for (const fn of internalFns) {
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
      expect(sql).toContain("TO service_role;");
    }
  });

  it("F-2, F-3, F-5, F-6: uses canonical Revision 4 quota keys, SKIP LOCKED session cleanup, and required public RPC rules", () => {
    expect(sql).toContain("'reel_temp_upload_bytes'");
    expect(sql).toContain("'reel_upload_bytes'");
    expect(sql).not.toContain("'reel_temp_bytes'");
    expect(sql).not.toContain("'reel_finalized_bytes'");

    expect(sql).toContain("FOR UPDATE OF s SKIP LOCKED");
    expect(sql).toContain("s.cleanup_retry_count < 10");
    expect(sql).toContain("WHERE status IN ('reserved', 'verified', 'publishing', 'cleanup_pending')");

    expect(sql).toContain("FROM public.media_privacy_migrations m");
    expect(sql).toContain("IF v_owner_id = v_uid THEN");
    expect(sql).toContain("UPDATE public.comments");
    expect(sql).toContain("IF v_mode = 'trending' THEN");
    expect(sql).toContain("public._internal_commit_reel_publication(");
  });
});
