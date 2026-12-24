# Infinity Phase 5 — Stage 5B: TUS Orphan Recovery Final Architecture Clarification

**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Target:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Mode:** Strict read-only investigation (no files edited, no SQL executed, no remote access)  
**Final Verdict:** **`BLOCKED — ORPHAN RECOVERY MECHANISM UNSUPPORTED`**

---

## 1. Investigation Scope & Sources Inspected
- `PHASE5_STAGE5B_IMPLEMENTATION_PLAN.md` (Revision 3, Section 11: *TUS Security & Recovery*)
- `PHASE5_STAGE5B_FINAL_INDEPENDENT_ARCHITECTURE_VERIFICATION_REPORT.md` (Section 5: `AUD-5B-02`)
- `node_modules/@supabase/storage-js/dist/umd/supabase.js` (`@supabase/storage-js@2.120.1`, `info`, `exists`, `remove`, and search for `resumable`)
- `supabase/migrations/20261220162000_phase5_reels_database_and_storage_foundation.sql` (Migration 14, `private_reels_*` policies)

---

## 2. Technical Truth: Verified Facts vs. Unsupported Proposals

### A. `@supabase/storage-js@2.120.1` Has No TUS Support (Verified Fact)
- Searching `node_modules/@supabase/storage-js/dist/umd/supabase.js` for `resumable` returns `False`. The official `@supabase/storage-js` SDK does **not** implement TUS upload creation, resumption, or TUS resource termination.

### B. Exact Behavior of `.remove()` and `.exists()` (Verified Fact)
From `node_modules/@supabase/storage-js/dist/umd/supabase.js`:
- `.remove([objectPath])`: sends `DELETE ${this.url}/object/${this.bucketId}` with `{ prefixes: [objectPath] }`, operating only on **finalized** objects registered in `storage.objects`.
- `.exists(objectPath)`: calls `this.info(objectPath)` (`GET .../object/info/...`), returning `{ data: true, error: null }` if a finalized `storage.objects` row exists, or `{ data: false, error }` on `NoSuchKey`/`404`.
- **Critical Consequence:** When a TUS `POST` (and optional partial `PATCH`es) creates an **incomplete** upload without completing all bytes, **no finalized object exists in `storage.objects`**. Therefore:
  1. `.exists(session.object_path)` already returns `{ data: false, error: 404/NoSuchKey }` even while the incomplete TUS upload resource and partial multipart data still exist.
  2. `.remove([session.object_path])` and `.exists(session.object_path)` provide **zero guarantee** that an incomplete TUS upload resource was deleted.

### C. Deterministic `<bucket>/<object_path>` TUS Key Is Unsupported (Merely Proposed)
- `PHASE5_STAGE5B_IMPLEMENTATION_PLAN.md` (Section 11, item 3) proposes that when `tus_upload_id IS NULL`, `cleanup-reel-upload` can terminate the incomplete TUS upload using a *"deterministic `<bucket>/<object_path>` TUS key derived server-side"*.
- **Status:** **Unsupported / Unverified.** The Supabase `storage-api` server source is not present in this workspace, and `@supabase/storage-js` documents no stable deterministic TUS upload ID formula. Standard Supabase TUS `POST /storage/v1/upload/resumable` returns an opaque server-generated `Location` upload ID (typically containing a bucket/path/version token) that cannot be reliably reconstructed client- or server-side if `register_reel_tus_upload` never persisted it.

---

## 3. Impact on the `tus_upload_id IS NULL` Crash Scenario
If:
1. TUS `POST` succeeds and returns `Location: .../resumable/<id>`,
2. Client crashes before `register_reel_tus_upload` persists `<id>` (`tus_upload_id IS NULL`), and
3. `cleanup-reel-upload` later processes the expired `cleanup_pending` session:
- `cleanup-reel-upload` **cannot** reliably construct `DELETE .../upload/resumable/<id>` from `session.object_path` alone.
- Calling `.remove([session.object_path])` + `.exists(session.object_path)` only checks/deletes a finalized `storage.objects` row—it does **not** guarantee termination of the incomplete TUS upload resource.
- Note that `cleanup_pending` + `expires_at <= now()` **does** still block further `POST`/`PATCH` attempts via `private.can_upload_reel_media`, so the orphaned TUS upload cannot be completed or published into `public.reels`.

---

## 4. Minimum Architecture Correction Required

To resolve this cleanly without changing Migration 14 or Stage 2 limits:

1. **Eliminate the `tus_upload_id IS NULL` crash window via Server-Side TUS `POST` Initialization:**
   - Move the initial TUS `POST` (`Creation-With-Upload` omitted, `Upload-Length` + metadata only) into an authenticated Edge Function (or `init-reel-tus-upload` called right after `reserve_reel_upload`, forwarding the user's JWT to `<project-ref>.storage.supabase.co/storage/v1/upload/resumable`).
   - Persist the returned `tus_upload_id` into `public.reel_upload_sessions` **server-side in the same flow** before returning the upload URL/ID to `tus-js-client` (which then only performs `PATCH` chunks against the already-registered `tus_upload_id`).
   - Because `tus-js-client` never calls `POST` directly, no incomplete TUS upload can exist without a persisted `tus_upload_id`.
2. **Remove the Unsupported Deterministic TUS Key Claim:**
   - Remove the claim that `<bucket>/<object_path>` reconstructs a TUS upload ID or that `.remove()`/`.exists()` deletes incomplete TUS resources.
3. **Safe Fallback for Any Legacy / Unregistered `tus_upload_id IS NULL` Session:**
   - Transition session to `cleanup_pending` (blocking all `POST`/`PATCH` via `can_upload_reel_media`).
   - Wait until `expires_at <= now()` (`2h`), run `.remove([session.object_path])` + `.exists(session.object_path)` to ensure no **finalized** object exists, retain `temp_settled_bytes = 37,748,736` permanently on `session.window_start` (never refunded, per Stage 2 interrupted-upload policy), and refund `reel_upload_bytes` (`36,700,160`) only after `expires_at <= now()` + finalized absence check (relying on Storage's built-in S3 multipart/TUS expiration for any unfinalized orphan bytes).

---

## 5. Safety Confirmations
- Strict read-only investigation: no files were edited (only this report was created), no SQL was executed, neither Staging nor Production was accessed, no dependencies were installed, and no Git commits or pushes occurred.
