# Infinity — Phase 4 Stage 3C: Final Migration Transaction-Safety Verification Report

**Date:** 2026-12-19  
**Workspace:** `D:\infinite` (branch `main`, base checkpoint `815669a`)  
**Staging Project:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production Project (`izywmfqcqzxrbuklorgb`):** Never accessed or modified.  
**Remote State:** Staging remains untouched at `9/9` applied migrations; zero migrations applied, zero Edge Functions deployed, zero SQL migration files modified, and zero Git commits/pushes created.

---

## 1. MCP `apply_migration` Transaction Semantics

### Sources Inspected
- Local MCP tool schema: [`apply_migration.json`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/apply_migration.json)
- Local MCP usage guide: [`instructions.md`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/instructions.md)
- Staging migration history table schema & rows: `supabase_migrations.schema_migrations` (`version`, `statements`, `name`, `created_by`, `idempotency_key`, `rollback`) on `ddqmuztidkjnbfafmifh`
- Official Supabase MCP documentation lookup (`search_docs` GraphQL + web documentation review)

### Evidence-Based Findings

| Question | Determination | Evidence / Basis |
| :--- | :---: | :--- |
| Does `apply_migration` execute the complete SQL body atomically in one transaction? | **`UNVERIFIED`** | Neither [`apply_migration.json`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/apply_migration.json) nor [`instructions.md`](file:///C:/Users/amity/.gemini/antigravity/mcp/supabase_mcp/instructions.md) specifies whether the hosted MCP server wraps multi-statement `query` payloads in `BEGIN; ... COMMIT;`. The MCP server implementation is external to this workspace and cannot be inspected locally. |
| Does a SQL error roll back all statements executed during that invocation? | **`UNVERIFIED`** | Cannot be established without inspecting the closed-source MCP/Management API runner. If `apply_migration` submits multi-statement SQL without an explicit `BEGIN ... COMMIT` wrapper, PostgreSQL simple-query execution commits each top-level statement independently on success and would leave earlier statements committed if a later statement failed. *(Migrations 10–13 contain no outer `BEGIN;`/`COMMIT;` and contain zero non-transactional DDL such as `CONCURRENTLY` or `VACUUM`.)* |
| Is the `schema_migrations` insert part of the same transaction? | **`UNVERIFIED`** | Staging rows for MCP-applied Migrations 6–7 store `stmt_count = 1` and `created_by`, confirming history recording occurs, **but** whether the Management API/MCP inserts into `supabase_migrations.schema_migrations` inside the same database transaction or in a post-query API step is not observable locally. |
| Is partial execution possible on failure? | **POSSIBLE / `UNVERIFIED`** | Because implicit single-transaction wrapping by MCP `apply_migration` is **`UNVERIFIED`**, partial execution (earlier DDL statements succeeding before a later statement fails) **must be treated as possible** if `apply_migration` is invoked without explicit `BEGIN; ... COMMIT;` or without CLI transaction management. |
| Is blindly retrying a failed migration safe? | **NO (Conditional)** | Retrying after an error is **only** safe after inspecting `list_migrations` + target catalog objects (`tables`, `functions`, `triggers`, `buckets`, `policies`) to confirm zero partial state exists. Note: Migration 12 (`public_posts_*` / `private_posts_*` policies) and Migration 11 triggers use `CREATE POLICY` (not `IF NOT EXISTS`) and `CREATE TABLE IF NOT EXISTS` — a partial failure midway through `CREATE POLICY` statements would fail on retry with `policy already exists` unless verified/remediated cleanly. |

---

## 2. Supabase CLI Alternative Verification

- **CLI Availability Check:** `SUPABASE_CLI_NOT_FOUND` on host `PATH`, `C:\Users\amity\scoop`, and `C:\Users\amity\AppData\Local\Microsoft\WinGet`; `npx --no-install supabase --version` failed offline (`ENOTFOUND registry.npmjs.org`).
- **Verification Status:** **`UNVERIFIED`** — Because the `supabase` CLI binary is not currently installed in this environment, its live `--version` and supported flags for `supabase db push --dry-run --linked --skip-vault` and `supabase db push --linked --skip-vault` cannot be confirmed from the binary today.
- **Assessment:** Until `supabase` CLI is installed/restored on the host, CLI-based transactional `db push` and `--dry-run` remain unavailable here. *(If restored later, verify `supabase --version`, `supabase migration list --linked`, and `supabase db push --dry-run --linked --skip-vault` against `ddqmuztidkjnbfafmifh` before any push.)*

---

## 3. Staging Migration Execution Checklist (Pre-Approved Steps Only — Not Yet Authorized)

1. **Staging Project Identity Verification:**
   - Run `get_project(id: "ddqmuztidkjnbfafmifh")` -> confirm `name = "infinity-staging"`, `region = "ap-southeast-2"`, `status = "ACTIVE_HEALTHY"`, `postgres = 17.12.0.002`.
   - Confirm `supabase/.temp/project-ref` = `ddqmuztidkjnbfafmifh`.
   - Confirm `izywmfqcqzxrbuklorgb` (Production) is never referenced or accessed.
   - Run `list_migrations(project_id: "ddqmuztidkjnbfafmifh")` -> confirm exact `9/9` baseline (`20261215225000`–`20261219053029`).
2. **Pre-Apply Backup / Snapshot Verification:**
   - Note Supabase Free-plan lacks automated daily backups & PITR, and Postgres backups exclude binary Storage objects (`1` `avatars` object untouched by Phase 4).
   - Capture read-only baseline row counts (`profiles` = 5, `user_roles` = 5, `platform_settings` = 10, `follows` = 1, `follow_requests` = 1, `blocks` = 0, `storage.objects` = 1 in `avatars`) and optionally export Dashboard backup before apply.
3. **Migration Execution Order (`10` → `11` → `12` → `13`):**
   - **Preferred if CLI restored:** `supabase db push --dry-run --linked --skip-vault` followed by `supabase db push --linked --skip-vault`.
   - **If using MCP `apply_migration`:** Execute one migration at a time (`10` -> `11` -> `12` -> `13`), confirming completion before advancing. *(Note: MCP `apply_migration` omits local timestamps and may trigger destructive-SQL confirmation on `DELETE` inside function bodies.)*
4. **Per-Migration History Verification (After Each Migration):**
   - Run `list_migrations(project_id: "ddqmuztidkjnbfafmifh")` after **each** migration and verify history count advances cleanly (`10/10`, `11/11`, `12/12`, `13/13`) with expected `name`.
5. **Per-Migration Schema Verification (After Each Migration):**
   - **After 10:** Verify `private.rate_limits`, `public.media_privacy_migrations`, `public.media_privacy_cleanup_items`, `uidx_media_privacy_migrations_active_user` (`pending|processing|cleanup_pending|failed`), `private.check_rate_limit`, `private.cleanup_expired_rate_limits`, and `platform_settings` (`rate_limit_shares_per_min = 60`).
   - **After 11:** Verify `posts`, `post_media`, `post_likes`, `comments`, `saved_posts`, `hashtags`, `post_hashtags`, and all `7` Phase 4 triggers (`trg_posts_sync_count`, `trg_post_likes_sync_count`, `trg_comments_validate_insert`, `trg_comments_sync_count`, `trg_posts_sync_hashtags`, `trg_profiles_guard_privacy_transition`, `trg_profiles_enqueue_privacy_migration`).
   - **After 12:** Verify `storage.buckets` has `5` buckets (`avatars` untouched + `4` Phase 4 buckets), `private.can_view_post_storage_object`, `private.can_upload_post_media`, and `6` `storage.objects` policies.
   - **After 13:** Verify all `9` Phase 4 RPCs exist (`SET search_path = ''`, `authenticated`-only grants) and run `get_advisors` (`security`).
6. **Local Filename Alignment (If MCP Generated Server Timestamps):**
   - If `apply_migration` recorded server-generated UTC timestamps rather than `20261219065835`–`20261219070243`, rename the 4 local `.sql` files in `supabase/migrations/` without altering SQL contents so local and remote histories align `13/13`.
7. **Stop Conditions After Any Failure or Partial Application:**
   - **STOP immediately** if any migration errors, times out, or leaves mismatched `list_migrations` / catalog state.
   - Do **not** blindly retry or delete `supabase_migrations.schema_migrations` rows. Inspect `pg_tables`, `pg_proc`, `pg_policies`, and `storage.buckets` read-only, determine whether full rollback occurred or partial objects exist, and author a reviewed corrective plan / forward-fix migration.
8. **Edge Function Deployment (Strictly Post-Migration):**
   - Only after `13/13` migrations are verified clean on Staging, deploy `sync-account-media-privacy` (`index.ts`, `worker.ts`, `deno.json`, `verify_jwt = true`) to `ddqmuztidkjnbfafmifh`.
9. **Post-Deployment Live Staging QA:**
   - Run [phase4_stage2b_staging_verification.sql](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) (`BEGIN ... ROLLBACK`).
   - Execute live Storage API RLS tests (`public` vs `private` upload/read/delete, `avatars` intact), concurrent `create_photo_post` vs `is_private` lock tests, and real `sync-account-media-privacy` `.info()`/`.exists()`/`cleanup_pending` retry tests against hosted Storage.

---

## 4. Unresolved Limitations & Final Recommendation

- **Unresolved Limitations:**
  1. MCP `apply_migration` implicit transaction atomicity and `schema_migrations` rollback coupling remain **`UNVERIFIED`** from local artifacts.
  2. Supabase CLI (`--dry-run --linked --skip-vault`) remains **`UNVERIFIED`** because `supabase` CLI is not installed on this machine.
- **Final Recommendation:**
  - **Install/restore `supabase` CLI v2.121.0+ on the host** before Staging execution so `supabase db push --dry-run --linked --skip-vault` and `supabase db push --linked --skip-vault` can be used cleanly (preserving exact local migration timestamps and CLI transaction handling without MCP `DELETE` body interruptions).
  - **Fallback if proceeding without CLI:** Apply Migrations 10–13 one-by-one via MCP `apply_migration` (confirming `BEGIN; ... COMMIT;` atomicity or verifying catalog state after every single file), sync local filenames to remote timestamps, then deploy `sync-account-media-privacy` and execute live Staging QA.
