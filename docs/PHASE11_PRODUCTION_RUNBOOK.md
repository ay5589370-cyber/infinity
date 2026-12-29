# Infinity — Phase 11 Production Promotion & Recovery Runbook

**Staging Project:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production Project:** `infinity-love` (`izywmfqcqzxrbuklorgb`)

> **Rule:** Never run any Production command without explicit authorization. Always verify `supabase/.temp/project-ref` and `VITE_SUPABASE_URL` before every operation.

---

## 1. Pre-Promotion Readiness Checklist
1. Confirm `main` includes Phase 9 (`1b8fd78`), Phase 10 (`dc39c1a`), and Phase 11 Stage 11B (`20261229171430_phase11_stage11b_rls_and_fk_indexes.sql`).
2. Confirm all 28 migrations are applied and healthy on Staging (`ddqmuztidkjnbfafmifh`):
   - Note local vs Staging timestamp on Migration 27 (`20261227150000` local vs `20261227162038` Staging); Migration 28 (`20261229171430`) is synchronized. Production applies all 28 cleanly from scratch.
3. Confirm Staging advisors show `0` `rls_disabled` and `0` `unindexed_foreign_keys`.
4. Confirm CI/local gates pass: `npx vitest run`, `npx eslint src/`, `npm run build`.

---

## 2. Production Promotion Sequence (Authorized Window Only)

### Step A — Database Migrations (All 28)
1. Link to Production (`izywmfqcqzxrbuklorgb`) or pass `--project-ref izywmfqcqzxrbuklorgb`.
2. Preview pending migrations with `npx supabase db push --dry-run`.
3. Apply migrations 1–28 (`npx supabase db push`).
4. Verify `list_migrations` count = `28`, `rls_disabled` = `0`, and `unindexed_foreign_keys` = `0`.

### Step B — Edge Functions (All 6, `verify_jwt: true`)
Deploy all 6 functions to `izywmfqcqzxrbuklorgb`:
- `cleanup-expired-stories`
- `cleanup-reel-upload`
- `cleanup-published-reels`
- `sync-account-media-privacy`
- `init-reel-tus-upload`
- `verify-and-finalize-reel`

### Step C — Storage Buckets & CC0 Audio Assets
1. Verify all 9 buckets (`audio-assets`, `avatars`, `public-posts`, `public-thumbnails`, `private-posts`, `private-reels`, `private-thumbnails`, `stories`, `message-attachments`) exist with matching `public`, `file_size_limit`, and `allowed_mime_types`.
2. Upload the 5 verified CC0 MP3 tracks (`catalog/*.mp3`) into Production `audio-assets`.

### Step D — Auth Security & Initial Permanent Admin Bootstrap
1. Enable `auth_leaked_password_protection` (HaveIBeenPwned) in Production Auth settings once on a supporting Supabase plan.
2. Create/verify the Production Auth user for `ay5589370@gmail.com` (`Amit_yadav`) and execute the single-row `public.user_roles` `admin` bootstrap transaction using the Production Auth UUID.

### Step E — Frontend Deployment (Vercel)
1. Configure Production environment variables (`VITE_APP_ENV=production`, Production `VITE_SUPABASE_URL`, Production `VITE_SUPABASE_PUBLISHABLE_KEY`).
2. Deploy `main` and smoke-test `/login`, `/`, `/explore`, `/reels`, `/messages`, `/notifications`, and `/admin`.

---

## 3. Backup, PITR & Rollback Procedures
- **Database Backup / PITR:** Verify Supabase daily backups / Point-in-Time Recovery (PITR) are enabled on `infinity-love` before opening Production traffic.
- **SQL Rollback:** Forward-only corrective migrations are preferred over destructive `DROP`s; for emergency PITR restore, halt Edge Functions/Vercel traffic and restore to the pre-promotion timestamp.
- **Frontend Rollback:** Instant rollback to the previous immutable Vercel deployment in the Vercel dashboard.
- **Edge Function Rollback:** Redeploy the previous tagged commit of any affected function via `supabase functions deploy <slug> --project-ref izywmfqcqzxrbuklorgb`.
