# Infinity — Phase 4 Stage 3B: Pre-Execution Clarifications Report

**Date:** 2026-12-19  
**Workspace:** `D:\infinite` (branch `main`, base checkpoint `815669a`)  
**Target Staging Project:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`, PostgreSQL `17.12.0.002`)  
**Restrictions Honored:** Strictly read-only remote inspection; zero migrations executed, zero Edge Functions deployed, Production (`izywmfqcqzxrbuklorgb`) untouched, zero source/migration/test modifications.

---

## 1. Verification of Exact Remote Migration 4 Version

Inspected both remotely via `supabase_migrations.schema_migrations` (`ddqmuztidkjnbfafmifh`) + MCP `list_migrations`, and locally in `supabase/migrations/`:

- **Is `20261215225300` the applied version?** **Yes.** Both `list_migrations` and `SELECT version, name FROM supabase_migrations.schema_migrations` report version `20261215225300`, name `phase2_fk_indexes`.
- **Does `20261215230000` exist remotely or locally?** **No.** It does not exist in remote `supabase_migrations.schema_migrations` or in local `supabase/migrations/` (local file is [`20261215225300_phase2_fk_indexes.sql`](file:///D:/infinite/supabase/migrations/20261215225300_phase2_fk_indexes.sql)).
- **Typo Correction Applied:** Corrected line 45 of [PHASE4_STAGE3_STAGING_MIGRATION_PREFLIGHT_REPORT.md](file:///D:/infinite/docs/PHASE4_STAGE3_STAGING_MIGRATION_PREFLIGHT_REPORT.md#L45) from `` `20261215230000` / `20261215225300` `` to `` `20261215225300` ``. No migration history was altered.

---

## 2. Inspection of Staging Migration Execution Method (`supabase_mcp` `apply_migration`)

Inspected the installed MCP tool schemas ([`apply_migration.json`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/apply_migration.json) & [`deploy_edge_function.json`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/deploy_edge_function.json)) and `supabase_migrations.schema_migrations` table schema on `ddqmuztidkjnbfafmifh` (`version`, `statements`, `name`, `created_by`, `idempotency_key`, `rollback`):

- **Is `apply_migration` migration-history-aware?** **Yes.** `apply_migration` records applied migrations in `supabase_migrations.schema_migrations` (observable on Migrations 6 and 7 in Staging, which store `statements` and `created_by`).
  - **Important Version Timestamp Behavior:** `apply_migration` accepts `{ project_id, name, query }` only—not a local timestamp `version`. The Supabase MCP backend assigns a server UTC timestamp at apply time (matching what happened on Phase 2 Migration 6: local `20261216083144` became remote `20261216095148`, requiring local filename alignment afterward).
- **Query Size Limit:** `apply_migration` rejects `query` payloads over ~`1 MB`. Migrations 10–13 are `8.1 KB`, `26.3 KB`, `8.2 KB`, and `28.9 KB` respectively—all well within limit.
- **Transactional Execution & Failure Handling:**
  - In PostgreSQL 17, DDL/DML inside a single migration batch runs transactionally so a failing migration rolls back its DDL/DML changes without recording a new row in `supabase_migrations.schema_migrations`. *(Exact server-side MCP wrapper implementation is external to the workspace and not directly readable locally; therefore, verification after every single migration call is mandatory.)*
  - **Operational Confirmation Caveat:** `apply_migration` notes *"Destructive statements may require the user to confirm before they run"*, which previously triggered automatic confirmation interruptions on SQL bodies containing `DELETE` statements inside functions/triggers (e.g., Phase 3 Migration 8). Migrations 10 and 11 contain `DELETE` statements inside `private.cleanup_expired_rate_limits()` and `private.sync_post_hashtags()`, and Migration 12 creates Storage `DELETE` policies. If CLI (`supabase db push`) is unavailable and MCP confirmation cancels a call, execution stops cleanly before any DB change and would require either CLI execution or explicit approval/CLI install.

---

## 3. Recommended Execution Method for Migrations 10–13

Two supported paths exist when Staging execution is explicitly approved:

1. **Preferred if `supabase` CLI is installed on the host:** Run `supabase migration list --linked`, `supabase db push --dry-run --linked --skip-vault`, and `supabase db push --linked --skip-vault` against `ddqmuztidkjnbfafmifh`. This preserves exact local timestamps (`20261219065835`–`20261219070243`) and applies 10–13 sequentially without MCP SQL-text confirmation prompts.
2. **Sequential MCP `apply_migration` Path (when CLI is unavailable):** Apply one migration at a time to `project_id = "ddqmuztidkjnbfafmifh"`, running read-only verification after **each** step before advancing:
   - **Pre-step:** Confirm `get_project` (`ddqmuztidkjnbfafmifh`, `ACTIVE_HEALTHY`) and `list_migrations` (`9/9`).
   - **Step 1 — Migration 10 (`phase4_rate_limits_and_privacy_migrations`):** Apply exact SQL from `20261219065835_...sql`. Verify via `list_migrations` (`10/10`) + `execute_sql` checking `private.rate_limits`, `public.media_privacy_migrations`, `public.media_privacy_cleanup_items`, `private.check_rate_limit`, `private.cleanup_expired_rate_limits`, and `platform_settings` (`rate_limit_shares_per_min`). Record exact remote `version`.
   - **Step 2 — Migration 11 (`phase4_posts_media_interactions_and_hashtags`):** Apply exact SQL from `20261219070229_...sql`. Verify `list_migrations` (`11/11`) + `execute_sql` confirming all `7` Phase 4 tables (`posts`, `post_media`, `post_likes`, `comments`, `saved_posts`, `hashtags`, `post_hashtags`) and all `7` triggers (`trg_posts_sync_count`, `trg_post_likes_sync_count`, `trg_comments_validate_insert`, `trg_comments_sync_count`, `trg_posts_sync_hashtags`, `trg_profiles_guard_privacy_transition`, `trg_profiles_enqueue_privacy_migration`). Record exact remote `version`.
   - **Step 3 — Migration 12 (`phase4_posts_storage_foundation`):** Apply exact SQL from `20261219070236_...sql`. Verify `list_migrations` (`12/12`) + `execute_sql` confirming `5` buckets (`avatars` preserved + `4` Phase 4 buckets), `private.can_view_post_storage_object`, `private.can_upload_post_media`, and `6` `storage.objects` policies. Record exact remote `version`.
   - **Step 4 — Migration 13 (`phase4_posts_feed_and_action_rpcs`):** Apply exact SQL from `20261219070243_...sql`. Verify `list_migrations` (`13/13`) + `execute_sql` confirming all `9` Phase 4 RPCs and `get_advisors` (`security`). Record exact remote `version`.
   - **Step 5 — Local Filename Alignment (no SQL content edits):** If MCP assigned new remote timestamps, rename the 4 local files (`20261219...`) to match the exact recorded remote `version` timestamps so local and remote histories align `13/13`.

---

## 4. Backup Limitations & Failure Recovery

- **Database Schema/Data Backup:** Staging currently holds `5` active public profiles, `5` `user_roles`, `10` `platform_settings`, `1` `follows`, `1` `follow_requests`, `0` `blocks` (`0` posts/media). Because `supabase` CLI / `pg_dump` is not installed locally, a full local binary DB dump is unavailable from this shell; non-secret schema/row snapshots can be captured via Supabase Dashboard or read-only SQL before apply.
- **Existing Storage Object Backup/Recovery:** Only `1` object exists in `storage.objects` (`bucket_id = 'avatars'`). PostgreSQL SQL backups do **not** back up binary Storage files (only `storage.buckets`/`storage.objects` catalog metadata). None of Migrations 10–13 alter `avatars` or any row in `storage.objects`.
- **Supabase Free-Plan Backup/PITR Limitations:** Automated daily backups and Point-in-Time Recovery (PITR) are unavailable on Supabase Free Plan.
- **Recovery Steps if a Later Migration Fails:**
  - If Migration `N` (`10..13`) errors during application and rolls back cleanly, Migrations `1..(N-1)` stay intact and recorded in `supabase_migrations.schema_migrations`. Diagnose the error, fix Migration `N` locally (never blindly delete prior `schema_migrations` rows or drop Phase 2–3 tables), re-review, and re-run from Migration `N`.
  - If a defect is discovered *after* Migration `N` succeeded and recorded in `schema_migrations`, leave `1..N` immutable and apply a reviewed **Migration `N+1` forward-fix** (`CREATE OR REPLACE FUNCTION`, `ALTER POLICY`, etc.).

---

## 5. Edge Function Deployment Sequencing (`sync-account-media-privacy`)

- **Current Remote State (`ddqmuztidkjnbfafmifh`):** Verified via MCP `list_edge_functions`: `0` Edge Functions deployed (`{"functions": []}`).
- **Confirmed Safe Sequencing:** Deploying `sync-account-media-privacy` (`index.ts`, `worker.ts`, `deno.json`, `verify_jwt = true` via MCP `deploy_edge_function` or CLI) **after** Migrations 10–13 apply and **before** privacy-migration QA is **safe and required in that order**:
  - Migrations 10–12 create `media_privacy_migrations`, `media_privacy_cleanup_items`, `post_media`, `posts`, and the 4 `public-*`/`private-*` buckets that `worker.ts` depends on.
  - Current Staging profiles (`5`) have `0` posts, so applying Migrations 10–13 will not enqueue any active privacy migrations prematurely, while deploying the Edge Function immediately afterward ensures privacy-toggle QA runs against a live worker.
