# Infinity — Phase 4 Stage 3: Staging Migration Preflight & Deployment Readiness Report

**Preflight Date:** 2026-12-19  
**Workspace:** `D:\infinite` (branch `main`, last committed checkpoint `815669a`)  
**Target Supabase Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production Environment (`infinity-love` / `izywmfqcqzxrbuklorgb`):** Completely untouched and never accessed.

---

## 1. Executive Summary

- **Final Deployment-Readiness Decision:** **CONDITIONALLY READY — ISSUES REQUIRE REVIEW** *(this report authorizes no database changes or Edge Function deployments)*
- **Read-Only Preflight Outcome:** Live read-only inspection of `infinity-staging` (`ddqmuztidkjnbfafmifh`) confirms an exact `9/9` Phase 2–3 baseline with zero conflicting tables, indexes, constraints, triggers, policies, or Storage buckets. All four local Phase 4 migrations (`10`–`13`) align cleanly with Staging schemas, extensions (`extensions.pg_trgm`), `storage.foldername`, `private.*` helpers, and explicit `profiles` column privileges, and passed the Stage 2D security re-audit ([PHASE4_STAGE2D_INDEPENDENT_REAUDIT_REPORT.md](file:///D:/infinite/docs/PHASE4_STAGE2D_INDEPENDENT_REAUDIT_REPORT.md)).
- **Why Conditionally Ready (Review Items Before Execution):**
  1. **CLI Dry-Run `UNVERIFIED`:** The `supabase` CLI binary is not currently available on this host (`SUPABASE_CLI_NOT_FOUND` on PATH/WinGet/Scoop, and `npx --no-install supabase` failed offline), so `supabase db push --dry-run --linked --skip-vault` could not be executed. Approval must account for applying Migrations 10–13 either after restoring the CLI or sequentially via authenticated Supabase MCP `apply_migration`.
  2. **New Platform Setting (`rate_limit_shares_per_min`):** Migration 10 seeds `'rate_limit_shares_per_min': 60` in `public.platform_settings` (`ON CONFLICT DO NOTHING`), which was previously marked pending owner confirmation.
  3. **Paired Edge Function Deployment & Live Verification Required Post-Apply:** Toggling `is_private` with posts relies on `sync-account-media-privacy` ([index.ts](file:///D:/infinite/supabase/functions/sync-account-media-privacy/index.ts), [worker.ts](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts)), which must be deployed to Staging before live privacy-sync QA, followed by running [phase4_stage2b_staging_verification.sql](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) and live Storage/concurrency tests.

---

## 2. Environment Identity Confirmation

Verified live via `get_project` (read-only) and local `supabase/.temp/project-ref`:

| Property | Observed Staging Value | Verified Match |
| :--- | :--- | :---: |
| **Project Name** | `infinity-staging` | Yes |
| **Project Ref** | `ddqmuztidkjnbfafmifh` (`supabase/.temp/project-ref` = `ddqmuztidkjnbfafmifh`) | Yes |
| **Region** | `ap-southeast-2` | Yes |
| **Status** | `ACTIVE_HEALTHY` | Yes |
| **Database Engine** | PostgreSQL `17.12.0.002` (`release_channel: ga`) | Yes |
| **Production Ref (`izywmfqcqzxrbuklorgb`)** | Never queried, connected, or referenced | Isolated |

---

## 3. Migration History Comparison

Verified via MCP `list_migrations`, `SELECT version, name FROM supabase_migrations.schema_migrations`, and local `supabase/migrations/`:

| # | Version | Name | Remote (`ddqmuztidkjnbfafmifh`) | Local (`supabase/migrations/`) | Diff vs `HEAD` |
| :---: | :--- | :--- | :---: | :---: | :---: |
| 1 | `20261215225000` | `phase2_core_schemas_and_tables` | Applied | Present (`5,508` B) | Clean |
| 2 | `20261215225100` | `phase2_security_helpers_rls_and_rpcs` | Applied | Present (`7,632` B) | Clean |
| 3 | `20261215225200` | `phase2_avatars_storage_bucket` | Applied | Present (`2,315` B) | Clean |
| 4 | `20261215225300` | `phase2_fk_indexes` | Applied | Present (`358` B) | Clean |
| 5 | `20261215230400` | `phase2_table_grants` | Applied | Present (`1,417` B) | Clean |
| 6 | `20261216095148` | `phase2_security_remediation` | Applied | Present (`2,271` B) | Clean |
| 7 | `20261216100612` | `phase3_social_graph_tables` | Applied | Present (`2,347` B) | Clean |
| 8 | `20261216102727` | `phase3_social_security_triggers_and_rpcs` | Applied | Present (`15,766` B) | Clean |
| 9 | `20261219053029` | `fix_phase3_greatest_least_expressions` | Applied | Present (`3,752` B) | Clean |
| 10 | `20261219065835` | `phase4_rate_limits_and_privacy_migrations` | **Pending** | Present (`8,105` B) | Local Phase 4 |
| 11 | `20261219070229` | `phase4_posts_media_interactions_and_hashtags` | **Pending** | Present (`26,325` B) | Local Phase 4 |
| 12 | `20261219070236` | `phase4_posts_storage_foundation` | **Pending** | Present (`8,216` B) | Local Phase 4 |
| 13 | `20261219070243` | `phase4_posts_feed_and_action_rpcs` | **Pending** | Present (`28,872` B) | Local Phase 4 |

- **Result:** Exactly `9` remote migrations exist; zero Phase 4 migrations are applied; zero duplicate versions, zero empty files, strict chronological timestamps, and zero unexpected changes to Migrations 1–9.

---

## 4. Local Migration Inventory

1. [`20261219065835_phase4_rate_limits_and_privacy_migrations.sql`](file:///D:/infinite/supabase/migrations/20261219065835_phase4_rate_limits_and_privacy_migrations.sql) (`8,105` bytes, `212` lines)
2. [`20261219070229_phase4_posts_media_interactions_and_hashtags.sql`](file:///D:/infinite/supabase/migrations/20261219070229_phase4_posts_media_interactions_and_hashtags.sql) (`26,325` bytes, `788` lines)
3. [`20261219070236_phase4_posts_storage_foundation.sql`](file:///D:/infinite/supabase/migrations/20261219070236_phase4_posts_storage_foundation.sql) (`8,216` bytes, `251` lines)
4. [`20261219070243_phase4_posts_feed_and_action_rpcs.sql`](file:///D:/infinite/supabase/migrations/20261219070243_phase4_posts_feed_and_action_rpcs.sql) (`28,872` bytes, `992` lines)

All four files match the audited Stage 2C/2D state and are the only new Phase 4 migrations in `supabase/migrations/`.

---

## 5. Migration-by-Migration Review

| Migration | Purpose | Dependencies | Objects Created / Modified | Risk |
| :--- | :--- | :--- | :--- | :---: |
| **10** (`20261219065835`) | Atomic rate limiting, cleanup pruning, privacy migration & durable cleanup state | `private` schema, `public.profiles(id)`, `public.platform_settings`, `public.set_updated_at()`, `private.is_active_user()`, `private.is_admin()` | Tables: `private.rate_limits`, `public.media_privacy_migrations`, `public.media_privacy_cleanup_items`; Functions: `private.check_rate_limit`, `private.cleanup_expired_rate_limits`; Unique index `uidx_media_privacy_migrations_active_user` (`pending\|processing\|cleanup_pending\|failed`); Seed: `rate_limit_shares_per_min` | **Low** |
| **11** (`20261219070229`) | Photo post domain tables, counters, hashtag sync, comment guards, privacy transition triggers | `Migration 10` (`media_privacy_migrations`, `private.check_rate_limit`), `extensions.pg_trgm` (`gin_trgm_ops`), `public.profiles`, `private.*` helpers | Tables: `posts`, `post_media`, `post_likes`, `comments`, `saved_posts`, `hashtags`, `post_hashtags`; Functions & Triggers: `sync_profile_posts_count`, `sync_post_likes_count`, `validate_comment_insert`, `sync_post_comments_count`, `sync_post_hashtags`, `guard_profile_privacy_transition`, `enqueue_profile_privacy_migration` | **Medium** |
| **12** (`20261219070236`) | Photo & thumbnail Storage buckets and hybrid public/private RLS policies | `Migration 11` (`posts`, `post_media`), `storage.buckets`, `storage.objects`, `storage.foldername`, `private.*` helpers | Buckets (`DO` validated create): `public-posts`, `public-thumbnails`, `private-posts`, `private-thumbnails`; Functions: `private.can_view_post_storage_object`, `private.can_upload_post_media`; `storage.objects` policies (SELECT/INSERT/DELETE) | **Medium** |
| **13** (`20261219070243`) | Photo post creation, feeds, comments, bookmarks, suggestions, soft delete, share RPCs | `Migrations 10–12`, `storage.objects`, `follows`, `follow_requests`, `private.*` helpers | Functions: `create_photo_post` (`SECURITY DEFINER`, locks `profiles FOR UPDATE`), `get_home_feed`, `get_profile_posts`, `get_saved_posts`, `get_post_detail`, `get_post_comments`, `get_suggested_accounts` (`SECURITY INVOKER`), `soft_delete_content`, `record_content_share` (`SECURITY DEFINER`) | **Low–Medium** |

### Detailed Notes
- **Migration 10:** `private.rate_limits` revokes all privileges from `PUBLIC`, `anon`, `authenticated`. `cleanup_expired_rate_limits` is `service_role`-executable only, clamps batch `1..50000`, enforces `>= 48h` retention, and uses `ctid` subselect cleanly. `media_privacy_migrations` and `media_privacy_cleanup_items` have RLS enabled (`SELECT` only for active owner/admin). Note: `platform_settings` insert adds key `rate_limit_shares_per_min` (`60`), pending explicit owner sign-off.
- **Migration 11:** Enforces strict client column grants (`posts` `UPDATE(caption, location, comments_disabled)`; `comments` `INSERT(post_id, parent_id, body)` and `UPDATE(body)`; `post_media` and `hashtags` read-only for `authenticated`). Adds `BEFORE UPDATE OF is_private` (`guard_profile_privacy_transition`) and `AFTER UPDATE OF is_private` (`enqueue_profile_privacy_migration`) on `public.profiles`. All triggers (`SECURITY DEFINER`, `OWNER postgres`, `SET search_path = ''`) safely update counters/sync status regardless of caller column restrictions.
- **Migration 12:** Validates exact bucket settings (`public`, `file_size_limit`, lexicographically sorted `allowed_mime_types`) in a `DO $$` block without silently overwriting existing configs and without touching `avatars`. `can_upload_post_media` restricts uploads by caller `auth.uid()`, active status, folder ownership, path regex, and `profiles.is_private` match. No `UPDATE`/upsert policies are created for post/thumbnail buckets.
- **Migration 13:** `create_photo_post` locks caller `public.profiles(id) FOR UPDATE` first (matching `UPDATE public.profiles` lock order), checks active status, `client_upload_id`, unresolved migrations, `storage.objects.metadata` size/MIME, and writes `posts` + `post_media` atomically. All 9 functions pin `SET search_path = ''`, revoke `PUBLIC`/`anon`, and grant `EXECUTE` strictly to `authenticated`.

---

## 6. Existing Schema Compatibility

Read-only inspection of Staging (`ddqmuztidkjnbfafmifh`) confirms 100% schema & data compatibility:

- **Schemas (`10`):** `auth`, `extensions`, `graphql`, `graphql_public`, `private`, `public`, `realtime`, `storage`, `supabase_migrations`, `vault`. `private` schema has `USAGE` for `authenticated` and `CREATE, USAGE` for `postgres`.
- **Extensions:** `pg_trgm` `1.6` is installed in `extensions` (matches `extensions.gin_trgm_ops` in `Migration 11` line 380).
- **Existing Tables & Non-PII Row Counts:**
  - `public.profiles`: `5` rows (`5` `active`, `is_private = false`, `privacy_sync_status = 'idle'`). Column privileges on `authenticated`: `SELECT` (`17` cols, excluding `auth_sync_status`, `privacy_sync_status`, `last_seen_at`), `INSERT` (`8` cols), `UPDATE` (`8` cols including `is_private`).
  - `public.user_roles`: `5` rows.
  - `public.platform_settings`: `10` rows (`max_post_images: 5`, `rate_limit_comments_per_min: 30`, etc.; `rate_limit_shares_per_min` absent so `ON CONFLICT DO NOTHING` will seed cleanly).
  - `public.follows`: `1` row; `public.follow_requests`: `1` row; `public.blocks`: `0` rows.
  - `private` tables: `0` existing tables (`private.rate_limits` has zero conflict).
- **Existing Triggers & Helpers:** Existing triggers (`trg_profiles_updated_at`, `trg_follows_*`, `trg_blocks_*`) and Phase 2–3 helpers (`private.is_active_user`, `private.is_admin`, `private.is_blocked_between`, `private.can_view_user_content`, `public.set_updated_at`, `storage.foldername(text)`) exist on Staging with `OWNER postgres`, `SET search_path TO ''`, and expected grants.
- **Name Collision Check:** Verified `pg_indexes`, `pg_constraint`, `pg_trigger`, and `pg_policies` on Staging—zero collisions with any object name in Migrations 10–13.

---

## 7. Storage Compatibility

- **Existing Bucket:** Only `avatars` exists (`public = true`, `file_size_limit = 2097152`, `allowed_mime_types = ['image/jpeg', 'image/png', 'image/webp']`, `1` object stored).
- **Existing `storage.objects` Policies:** Only `avatars_owner_delete`, `avatars_owner_insert`, `avatars_owner_update`, `avatars_public_select`.
- **Conflict Analysis:** `public-posts`, `public-thumbnails`, `private-posts`, and `private-thumbnails` do not exist on Staging; creating them via Migration 12 `DO $$` block and attaching `public_posts_*` / `private_posts_*` policies introduces zero bucket, object, or policy collisions and preserves `avatars` untouched.

---

## 8. Dependency and Ordering Analysis

Migrations execute cleanly in exact timestamp order with zero circular dependencies:
1. **`10` (`20261219065835`)** -> depends only on Phase 2–3 `profiles`, `platform_settings`, `set_updated_at`, `private.is_active_user`, `private.is_admin`.
2. **`11` (`20261219070229`)** -> depends on `10` (`media_privacy_migrations`, `private.check_rate_limit`) and `extensions.pg_trgm`.
3. **`12` (`20261219070236`)** -> depends on `11` (`posts`, `post_media` referenced inside `private.can_view_post_storage_object`) and `storage.buckets` / `storage.objects`.
4. **`13` (`20261219070243`)** -> depends on `10`–`12` and Phase 3 `follows` / `follow_requests`.

Notice all four migrations execute as separate migration units (each wraps cleanly in a single PostgreSQL transaction). If Migration `N` fails, PostgreSQL rolls back Migration `N` cleanly while `1..(N-1)` remain recorded in `supabase_migrations.schema_migrations`.

---

## 9. Dry-Run Evidence

- **Status:** **`UNVERIFIED`** *(CLI dry-run could not be executed locally)*
- **Attempted Commands & Observed Errors:**
  1. Sandboxed & Host PATH/Scoop/WinGet check (`Get-Command supabase`, `C:\Users\amity\scoop`, `C:\Users\amity\AppData\Local\Microsoft\WinGet`): returned `SUPABASE_CLI_NOT_FOUND`.
  2. Local `npx --no-install supabase --version`: failed (`npm error code ENOTFOUND` / not cached locally).
- **Assessment:** Local PostgreSQL execution of DDL (`Migrations 10–13`) has not been dry-run against `db.ddqmuztidkjnbfafmifh.supabase.co` via CLI.

---

## 10. Risk Register

| ID | Risk Description | Severity | Mitigation / Notes |
| :---: | :--- | :---: | :--- |
| **R-1** | Remote CLI `--dry-run` is `UNVERIFIED` because `supabase` CLI is unavailable locally | **Medium** | Reinstall/restore `supabase` CLI for `--dry-run --linked --skip-vault`, OR apply Migrations 10–13 sequentially via MCP `apply_migration` (each wrapped transactionally by Postgres) when approved. |
| **R-2** | Privacy toggles on accounts with existing posts create `'pending'` jobs until `sync-account-media-privacy` Edge Function is deployed | **Medium** | Deploy `sync-account-media-privacy` immediately after Migrations 10–13 are applied; `5` existing Staging profiles have `0` posts right now, minimizing initial risk. |
| **R-3** | Live Postgres `FOR UPDATE` contention, `storage.objects.metadata` keys (`size`, `mimetype`), and hosted Storage SDK `/object/info/` + `.exists()` behavior remain unexecuted | **Medium** | Run [phase4_stage2b_staging_verification.sql](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) and live Storage SDK/concurrency tests immediately after Staging apply/deploy. |
| **R-4** | New setting `rate_limit_shares_per_min: 60` in `platform_settings` awaits explicit confirmation | **Low** | Confirm value `60` during migration approval review. |

---

## 11. Backup and Recovery Plan

### Pre-Deployment Backup Checklist (Before Applying Migrations 10–13)
1. Confirm Staging Supabase project backup/snapshot state (Free-plan projects lack automated PITR; capture read-only schema/table row export of `public.profiles`, `public.user_roles`, `public.platform_settings`, `public.follows`, `public.follow_requests`, `public.blocks`, and `supabase_migrations.schema_migrations` locally if desired before applying).
2. Confirm `5` existing accounts (`Amit_prerna` + `4` `qa_*`) and `1` avatar object are intact (`storage.objects` count = `1`).

### Failure & Recovery Scenarios
- **Migration 10–13 SQL Failure During Apply:**
  - Each migration executes inside a PostgreSQL transaction (`DDL` is transactional in Postgres 17). On error, Postgres rolls back the failing file automatically without partial tables, partial triggers, or partial `schema_migrations` entries (`9/9` + clean `1..(N-1)`). Fix in a reviewed local change (or forward-fix migration if a later file failed after `N-1` succeeded) — never manually delete `schema_migrations` rows blindly.
- **Migration 12 Partial Storage Bucket Creation Failure:**
  - Because `storage.buckets` rows live in Postgres, a failure inside the Migration 12 `DO $$` block or policy creation rolls back all 4 bucket inserts transactionally. If a manual pre-existing bucket mismatch caused the `DO $$` exception, inspect `storage.buckets` via read-only SQL rather than forcing `DO UPDATE`, then fix via reviewed forward-fix migration. (`avatars` is never touched.)
- **Post-Apply RLS Policy, Function, or Trigger Bug Discovered on Staging:**
  - Do **not** edit applied migration files in place once recorded in `schema_migrations`. Author and review a minimal **Migration 14+ forward-fix SQL migration** (`CREATE OR REPLACE FUNCTION`, `ALTER POLICY` / `DROP POLICY IF EXISTS` + `CREATE POLICY`) to preserve linear Staging migration history.
- **Data & Storage Object Recovery During Privacy Migration Testing:**
  - `sync-account-media-privacy` copies and verifies destination objects via `.info()` and persists `public.media_privacy_cleanup_items` *before* mutating `post_media` or calling `.remove()`, and Staging QA scripts wrap SQL verification inside `BEGIN; ... ROLLBACK;` so baseline data stays clean.

---

## 12. Checks Requiring Post-Migration Staging Verification

*(None executed yet; must run only after explicit approval & Staging deployment)*:
1. Verify `13/13` applied migrations on `ddqmuztidkjnbfafmifh` and zero Supabase Security Advisor errors.
2. Execute transactional SQL verification [phase4_stage2b_staging_verification.sql](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql).
3. Test `INSERT`/`SELECT`/`DELETE` on `public-posts`, `public-thumbnails`, `private-posts`, `private-thumbnails` via real `authenticated` sessions against Supabase Storage API (`can_upload_post_media`, `can_view_post_storage_object`, non-upsert `UPDATE` denial, `avatars` unaffected).
4. Test `create_photo_post` (`storage.objects.metadata` keys, `FOR UPDATE` serialization under concurrent privacy toggle, `client_upload_id` idempotency, `'!_thumb!_%'` prefix validation).
5. Deploy `sync-account-media-privacy` Edge Function and verify real `.info()` / `.exists()` / `cleanup_pending` retry recovery against hosted Supabase Storage.
6. Confirm existing `5` Staging profiles and `1` `avatars` object remain undamaged.

---

## 13. Final Deployment-Readiness Decision

**CONDITIONALLY READY — ISSUES REQUIRE REVIEW**

*(Local Phase 4 Migrations 10–13 are schema-compatible with Staging baseline `9/9`, non-conflicting, and Stage 2D security-re-audited. Review is required for: (1) `UNVERIFIED` CLI `--dry-run` due to missing local `supabase` binary, (2) confirmation of `rate_limit_shares_per_min: 60` in `platform_settings`, and (3) paired deployment of `sync-account-media-privacy` and post-apply Staging verification plan before authorizing execution.)*
