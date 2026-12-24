# Infinity Phase 5 — Stage 5A: Migration 14 Backup Alternative Investigation Report

**Target:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`, PostgreSQL `17.12.0.002`)  
**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Previous Failure:** `npx supabase db dump --linked` -> `DockerRunError: docker: command not found (podman also not found)`  
**Mode:** Read-only local investigation (no software installed, no backup executed, no SQL executed, no secrets exposed)  
**Final Verdict:** **`DOCKER/PODMAN REQUIRED`** *(for `supabase db dump --linked`; installing native PostgreSQL 17 `pg_dump` is an available lightweight alternative)*

---

## 1. Investigation Findings

1. **Native `pg_dump` Availability:** **Not installed.** Neither `Get-Command pg_dump` nor `C:\Program Files\PostgreSQL\*\bin\pg_dump.exe` exists on this machine.
2. **PostgreSQL Compatibility Requirement:** `infinity-staging` runs **PostgreSQL `17.12.0.002`** (`postgres_engine: 17`). Any native `pg_dump` installed by the user must be **PostgreSQL 17 (`pg_dump` 17.x)** to match the server version cleanly.
3. **Direct Native `pg_dump` Support:** Supported by Supabase (`db.ddqmuztidkjnbfafmifh.supabase.co:5432` for IPv6 direct or Supabase Session Pooler `aws-0-ap-southeast-2.pooler.supabase.com:5432` for IPv4 networks).
4. **Safest Connection String / Credential Handling:**
   - Obtain the Session Pooler / Direct URI from **Supabase Dashboard -> Project Settings -> Database -> Connection string**.
   - Never pass the database password on the command line (`-p` / URI), in Git, in `.env.local`, or in chat. Use an interactive `PGPASSWORD` prompt in memory (`$env:PGPASSWORD = ...` cleared immediately after) or a restricted `%APPDATA%\postgresql\pgpass.conf` file outside the workspace.
5. **Logical Backup Coverage (`pg_dump` / `supabase db dump`):**
   - **Included:** `public` / `private` schemas, tables and row data, functions, triggers, RLS policies, `GRANT`/`REVOKE` permissions, and `CREATE EXTENSION` statements.
   - **Note on `storage` / `auth` schemas:** `supabase db dump --linked` dumps project schemas (`public`, etc.) and roles/data per Supabase CLI filters; dumping `auth` / `storage` metadata separately requires `--schema auth,storage` if needed, though Storage *binary objects* are never included.
6. **Supabase Dashboard Backup Availability:** On Supabase Free Plan, automated downloadable Dashboard backups and PITR are **not available** (Pro plan or higher required). Therefore, Dashboard backup is **not available / not verified** for this project.
7. **Limitations of Logical Backups:**
   - Does **not** back up binary Storage objects (`avatars`, `public-posts`, `private-posts`, `public-thumbnails`, `private-thumbnails`).
   - Does **not** back up Edge Function secrets (`SUPABASE_SERVICE_ROLE_KEY`, etc.), deployed Edge Function bundles, or Supabase Dashboard platform settings/Auth provider configs.
   - Not restore-tested until verified against a scratch/local Postgres instance.
8. **Safest Recovery Strategy if Migration 14 Fails:**
   - Migration 14 executes inside a **single PostgreSQL transaction** via `supabase migration up --linked`; any DDL/constraint failure rolls back automatically to `13/13`.
   - If Migration 14 succeeds and a post-apply regression is found, apply a **forward-fix migration** (never `supabase db reset`).

---

## 2. Available Backup Methods Comparison

| Method | Currently Ready? | Required Software | Pros | Cons |
|---|---|---|---|---|
| **`npx supabase db dump --linked`** | **No** | Docker Desktop or Podman | Official Supabase CLI workflow; handles auth/linking automatically | Requires Docker/Podman installed and running |
| **Native `pg_dump` (v17.x)** | **No** | PostgreSQL 17 CLI (`pg_dump.exe`) | No Docker/Podman needed; fast single-binary install | Requires manual connection string + `PGPASSWORD` prompt |
| **Supabase Dashboard Backups** | **No / Unverified** | None (Pro Plan+) | Zero local setup | Unavailable on Free Plan |

---

## 3. Exact Commands (Once Prerequisite Is Installed)

### Option A — Recommended: `supabase db dump --linked` (after installing Docker Desktop or Podman)
```powershell
npx supabase db dump --linked --file "$env:TEMP\infinity_staging_pre_m14_schema.sql"
npx supabase db dump --linked --data-only --use-copy --file "$env:TEMP\infinity_staging_pre_m14_data.sql"
```

### Option B — Lightweight Alternative: Native `pg_dump` 17.x (no Docker)
```powershell
# Prompt securely for Staging DB password in memory (never echo or save to repo)
$sec = Read-Host -AsSecureString "Staging DB Password"
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$env:PGPASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
try {
  pg_dump --host="aws-0-ap-southeast-2.pooler.supabase.com" --port=5432 --username="postgres.ddqmuztidkjnbfafmifh" --dbname="postgres" --format=plain --no-owner --no-acl --file="$env:TEMP\infinity_staging_pre_m14_backup.sql"
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
```

---

## 4. Security Precautions & Verification Procedure

- **Security Precautions:** Store dump files only in `$env:TEMP` or the conversation scratch directory (never inside `D:\infinite`); never log passwords or connection strings; clear `$env:PGPASSWORD` immediately in a `finally` block.
- **Backup Verification Procedure (after running):**
  1. Confirm exit code `0`.
  2. Confirm non-zero file size (`Get-Item <file> | Select-Object Length`).
  3. Record SHA-256 (`Get-FileHash -Algorithm SHA256 <file>`).
  4. Inspect first/last 20 lines (excluding data rows if sensitive) to confirm `-- PostgreSQL database dump` header and `-- PostgreSQL database dump complete` footer.

---

## 5. Recommended Option

1. **Recommended:** Install/start **Docker Desktop** (or Podman) so the standard `npx supabase db dump --linked` workflow works cleanly for Stage 5A and future Stage 5B/5C operations.
2. **Alternative:** If you prefer not to install Docker, install **PostgreSQL 17 client tools (`pg_dump` 17.x)** and take a native `pg_dump` backup using the secure `Read-Host -AsSecureString` flow above before re-authorizing Migration 14 execution.
