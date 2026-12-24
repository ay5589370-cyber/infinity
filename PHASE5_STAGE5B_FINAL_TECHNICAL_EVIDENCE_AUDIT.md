# Infinity Phase 5 — Stage 5B Final Technical Evidence Audit

**Workspace:** `D:\infinite`  
**Target:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Mode:** Strictly Read-Only Local Source & Migration SQL Inspection

> **Deployment Parity Note:** Migration 15 (`20261221222000`, `15/15`) and the 4 Stage 5B Edge Functions (`version: 1`, `verify_jwt: true`) were previously confirmed deployed on Staging in Gate B/C reports, **but** live functional execution of the upload/publish/cleanup flows on Staging is **NOT VERIFIED** here (no remote queries or live calls were run during this audit). All code evidence below reflects the exact local source files.

---

## 1. `public._internal_finalize_reel_upload_release`

- **File:** `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql`
- **Function:** `public._internal_finalize_reel_upload_release(uuid, text, uuid)`
- **Lines:** `1092–1165`
- **Verbatim Excerpt (`lines 1122–1155`):**
```sql
  IF v_session.status = 'released' THEN
    RETURN jsonb_build_object('ok', true, 'status', 'released', 'idempotent', true);
  END IF;

  IF v_session.status <> 'cleanup_pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_status', 'status', v_session.status);
  END IF;

  IF p_claim_token IS NOT NULL AND v_session.cleanup_claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'claim_mismatch');
  END IF;

  v_video_del := CASE WHEN p_media_role = 'video' THEN COALESCE(v_session.video_deleted_at, pg_catalog.now()) ELSE v_session.video_deleted_at END;
  v_thumb_del := CASE WHEN p_media_role = 'thumbnail' THEN COALESCE(v_session.thumbnail_deleted_at, pg_catalog.now()) ELSE v_session.thumbnail_deleted_at END;

  IF v_video_del IS NOT NULL AND v_thumb_del IS NOT NULL THEN
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_upload_bytes', v_session.window_start, -v_session.reserved_bytes, NULL);
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_finalized_count', v_session.window_start, -1, NULL);

    -- Refund temp budget only if no TUS upload resource was ever created
    IF v_session.tus_upload_id IS NULL AND v_session.temp_settled_at IS NULL THEN
      PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_temp_upload_bytes', v_session.window_start, -v_session.temp_reserved_bytes, NULL);
    END IF;

    UPDATE public.reel_upload_sessions
    SET
      video_deleted_at = v_video_del,
      thumbnail_deleted_at = v_thumb_del,
      cleanup_lease_expires_at = NULL,
      status = 'released'
    WHERE id = v_session.id;

    v_released := true;
```
- **Quota Deltas (when both `video_deleted_at` and `thumbnail_deleted_at` are non-NULL):**
  - `tus_upload_id IS NOT NULL`, `temp_settled_at IS NULL`: `reel_upload_bytes` `-36,700,160`, `reel_finalized_count` `-1`, `reel_temp_upload_bytes` `0` (retained).
  - `tus_upload_id IS NULL`, `temp_settled_at IS NULL`: `reel_upload_bytes` `-36,700,160`, `reel_finalized_count` `-1`, `reel_temp_upload_bytes` `-37,748,736` (refunded).
  - `temp_settled_at IS NOT NULL` (any `tus_upload_id`): `reel_upload_bytes` `-36,700,160`, `reel_finalized_count` `-1`, `reel_temp_upload_bytes` `0` (already settled at verification).
- **Idempotency:** Row is locked `FOR UPDATE` (`line 1116`); once `status = 'released'`, subsequent calls return `{ ok: true, status: 'released', idempotent: true }` at `lines 1122–1124` before any `adjust_reel_quota_counter` call (zero duplicate refund).
- **QA Plan Accuracy:** **MATCHES** (`QA-7`, `QA-8`, and Section 5 of `PHASE5_STAGE5B_LIVE_QA_TEST_PLAN.md`).

---

## 2. `public._internal_mark_reel_verified`

- **File:** `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql`
- **Function:** `public._internal_mark_reel_verified(uuid, uuid, bigint, bigint, integer, integer, numeric, text)`
- **Lines:** `800–863`
- **Verbatim Excerpt (`lines 839–861`):**
```sql
  v_actual_temp := LEAST(37748736, GREATEST(0, COALESCE(p_actual_video_bytes, 0) + COALESCE(p_actual_thumb_bytes, 0)));

  IF v_session.temp_settled_at IS NULL THEN
    v_refund := GREATEST(0, v_session.temp_reserved_bytes - v_actual_temp);
    IF v_refund > 0 THEN
      PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_temp_upload_bytes', v_session.window_start, -v_refund, NULL);
    END IF;
  END IF;

  UPDATE public.reel_upload_sessions
  SET
    verified_video_bytes = p_actual_video_bytes,
    verified_thumb_bytes = p_actual_thumb_bytes,
    verified_width = p_width,
    verified_height = p_height,
    verified_duration_seconds = p_duration_seconds,
    verified_codec_info = p_codec_info,
    temp_settled_at = COALESCE(temp_settled_at, pg_catalog.now()),
    temp_settled_bytes = COALESCE(temp_settled_bytes, v_actual_temp),
    status = 'verified'
  WHERE id = v_session.id;

  RETURN jsonb_build_object('ok', true, 'status', 'verified', 'idempotent', false);
```
- **Quota Delta:** Sets `temp_settled_at = now()`, `temp_settled_bytes = LEAST(37748736, p_actual_video_bytes + p_actual_thumb_bytes)`, and adjusts `reel_temp_upload_bytes` on `v_session.window_start` by `-(37,748,736 - v_actual_temp)` (net temp consumption = `v_actual_temp`).
- **QA Plan Accuracy:** **MATCHES** (`QA-5` and `QA-7` note that `422` permanent failures never call `_internal_mark_reel_verified`).

---

## 3. `public._internal_commit_reel_publication`

- **File:** `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql`
- **Function:** `public._internal_commit_reel_publication(uuid, uuid, text, text, boolean)`
- **Lines:** `873–968`
- **Verbatim Excerpt (`lines 908–966`):**
```sql
  -- Atomic transition verified -> publishing -> active inside one transaction
  UPDATE public.reel_upload_sessions
  SET status = 'publishing'
  WHERE id = v_session.id;

  -- Lock storage objects in sorted (bucket, path) order: private-reels < private-thumbnails
  PERFORM private.ensure_and_lock_storage_object(v_session.storage_bucket, v_session.object_path);
  PERFORM private.ensure_and_lock_storage_object(v_session.thumbnail_bucket, v_session.thumbnail_path);

  INSERT INTO public.reels ( ... ) VALUES ( ... 'active' ) ON CONFLICT (id) DO NOTHING;

  v_refund := GREATEST(0, v_session.reserved_bytes - COALESCE(v_session.verified_video_bytes, v_session.reserved_bytes));
  IF v_refund > 0 THEN
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_upload_bytes', v_session.window_start, -v_refund, NULL);
  END IF;

  UPDATE public.reel_upload_sessions
  SET status = 'active'
  WHERE id = v_session.id;

  RETURN jsonb_build_object('ok', true, 'reel_id', v_session.id, 'idempotent', false);
```
- **Quota & Status:** Atomically transitions `verified -> publishing -> active` in one transaction, adjusts `reel_upload_bytes` by `-(36,700,160 - verified_video_bytes)` (net finalized consumption = `verified_video_bytes`), and leaves `reel_finalized_count` at `+1` (reserved in `reserve_reel_upload`).
- **QA Plan Accuracy:** **MATCHES** (`QA-5`).

---

## 4. `cleanup-reel-upload` Edge Function

- **File:** `supabase/functions/cleanup-reel-upload/worker.ts`
- **Functions:** `cleanupSingleSession` (`lines 49–106`), `runCleanupReelUploadBatch` (`lines 108–130`), `handleCleanupReelUploadHttp` (`lines 132–171`)
- **Verbatim Excerpt (`lines 60–82, 117–126`):**
```ts
      const existsBefore = await deps.objectExists(s.storage_bucket, s.object_path);
      const absentBefore = assertObjectConfirmedAbsent(existsBefore, s.storage_bucket, s.object_path);

      if (!absentBefore) {
        const rem = await deps.removeObject(s.storage_bucket, s.object_path);
        if (rem.error) throw new Error(rem.error.message);
        const existsAfter = await deps.objectExists(s.storage_bucket, s.object_path);
        if (!assertObjectConfirmedAbsent(existsAfter, s.storage_bucket, s.object_path)) {
          throw new Error(`Video object still exists after remove: ${s.object_path}`);
        }
      } else if (s.tus_upload_id) {
        if (!isTrustedTusUploadUrl(s.tus_upload_id, deps.supabaseUrl)) {
          throw new Error(`Refusing TUS DELETE for untrusted URL on session ${s.id}`);
        }
        const tusRes = await deps.deleteTusUpload(s.tus_upload_id);
        if (!tusRes.ok && tusRes.status !== 404 && tusRes.status !== 410) {
          throw new Error(`TUS DELETE failed with status ${tusRes.status}`);
        }
      }

      await deps.confirmObjectDeleted(s.storage_bucket, s.object_path, objClaimToken);
      const res = await deps.finalizeRelease(s.id, "video", sessionClaimToken);
```
```ts
  for (const s of sessions) {
    try {
      if (await cleanupSingleSession(s, sessionClaimToken, deps)) {
        released += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await deps.failCleanupSession(s.id, sessionClaimToken, msg).catch(() => false);
      errors.push(`${s.id}: ${msg}`);
    }
  }
```
- **Behavior:** Checks `.exists()` (`NoSuchKey`/`404` only); if present, calls `.remove()` and re-verifies `.exists()`; if absent and `tus_upload_id` is non-null, validates `isTrustedTusUploadUrl` and calls `TUS DELETE` (accepting `2xx`/`404`/`410`); if `tus_upload_id IS NULL`, proceeds directly to `confirmObjectDeleted` and `finalizeRelease` without `.remove()`/`TUS DELETE`. Any thrown error invokes `failCleanupSession` (`_internal_fail_reel_cleanup_session`), preserving `cleanup_pending` and performing zero quota refund.
- **QA Plan Accuracy:** **MATCHES** (`QA-7`, `QA-8`, `QA-9`).

---

## 5. Published Reel Cleanup Failure Helper

- **File:** `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql`
- **Function:** `public._internal_fail_published_reel_cleanup_item(uuid, uuid, text)`
- **Lines:** `1285–1313`
- **Verbatim Excerpt (`lines 1295–1308`):**
```sql
BEGIN
  UPDATE public.published_reel_cleanup_items
  SET
    status = 'failed',
    lease_expires_at = NULL,
    retry_count = retry_count + 1,
    next_retry_at = pg_catalog.now() + (interval '1 minute' * pg_catalog.power(2, LEAST(retry_count, 6))),
    last_error = pg_catalog.left(COALESCE(p_error, ''), 300)
  WHERE id = p_item_id
    AND claim_token = p_claim_token
    AND status = 'processing';

  RETURN FOUND;
END;
```
- **Behavior:** Increments `retry_count`, sets exponential backoff `next_retry_at` (`1m * 2^min(retry_count, 6)`), clears `lease_expires_at`, fences by `claim_token = p_claim_token AND status = 'processing'` (idempotent: a second call returns `false` because `status` is no longer `'processing'`), and performs **zero quota refund** (neither on failure nor on `cleanup-published-reels` completion).
- **QA Plan Accuracy:** **MATCHES** (`QA-9` and `QA-10`).

---

## 6. Final Verdict

All five inspected components match `PHASE5_STAGE5B_LIVE_QA_TEST_PLAN.md` verbatim. Live Staging functional execution remains **NOT VERIFIED** until separate Live Staging QA authorization is granted.
