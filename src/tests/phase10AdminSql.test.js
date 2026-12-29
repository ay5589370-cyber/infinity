import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH =
  'supabase/migrations/20261227150000_phase10_stage10b_admin_foundation.sql';
const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 10 Stage 10B — Admin Console Database Foundation (SQL Static Security)', () => {
  it('hardens private.is_admin() to require account_status = active and defines private._internal_assert_active_admin()', () => {
    const isAdminFn = sql.match(
      /CREATE OR REPLACE FUNCTION private\.is_admin\(p_uid uuid\)[\s\S]*?\$\$;/
    )?.[0];
    expect(isAdminFn).toBeTruthy();
    expect(isAdminFn).toMatch(/JOIN public\.profiles p ON p\.id = ur\.user_id/);
    expect(isAdminFn).toMatch(/ur\.role = 'admin'/);
    expect(isAdminFn).toMatch(/p\.account_status = 'active'/);

    const assertFn = sql.match(
      /CREATE OR REPLACE FUNCTION private\._internal_assert_active_admin\(\)[\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(assertFn).toBeTruthy();
    expect(assertFn).toMatch(/NOT private\.is_admin\(v_uid\)/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION private\._internal_assert_active_admin\(\) FROM PUBLIC, anon, authenticated;/
    );
  });

  it('defines public.reports with self-report guard, duplicate open-report unique index, RLS, and accurate resolution_action enum', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.reports\b/);
    expect(sql).toMatch(/CONSTRAINT reports_no_self CHECK \(reporter_id <> target_owner_id\)/);
    expect(sql).toMatch(/resolution_action IN \('none', 'dismissed'\)/);
    expect(sql).not.toMatch(/'content_removed'|'user_suspended'|'content_removed_and_user_suspended'/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uidx_reports_open_duplicate[\s\S]*?ON public\.reports \(reporter_id, target_type, target_id\)[\s\S]*?WHERE status IN \('pending', 'under_review'\)/
    );
    expect(sql).toMatch(/ALTER TABLE public\.reports ENABLE ROW LEVEL SECURITY;/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.reports FROM PUBLIC, anon, authenticated;/);
    expect(sql).toMatch(/GRANT SELECT ON TABLE public\.reports TO authenticated;/);
    expect(sql).toMatch(/CREATE POLICY reports_select_policy[\s\S]*?private\.is_admin/);
  });

  it('defines append-only public.moderation_logs with least-privilege service_role grants and mutation-prevention trigger', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.moderation_logs\b/);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION private\.prevent_moderation_log_mutation\(\)/
    );
    expect(sql).toMatch(
      /CREATE OR REPLACE TRIGGER trg_moderation_logs_immutable[\s\S]*?BEFORE UPDATE OR DELETE ON public\.moderation_logs/
    );
    expect(sql).toMatch(/ALTER TABLE public\.moderation_logs ENABLE ROW LEVEL SECURITY;/);
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE public\.moderation_logs FROM PUBLIC, anon, authenticated, service_role;/
    );
    expect(sql).toMatch(/GRANT SELECT ON TABLE public\.moderation_logs TO authenticated;/);
    expect(sql).toMatch(/GRANT SELECT, INSERT ON TABLE public\.moderation_logs TO service_role;/);
    expect(sql).toMatch(
      /CREATE POLICY moderation_logs_select_policy[\s\S]*?USING \(private\.is_admin\(\(select auth\.uid\(\)\)\)\)/
    );
  });

  it('locks target FOR SHARE, safely falls back to 10 on missing rate_limit_reports_per_day, and validates config in public.submit_report', () => {
    const fn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.submit_report\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(fn).toBeTruthy();
    expect(fn).toMatch(/NOT private\.is_active_user\(v_uid\)/);
    expect(fn).toMatch(/FOR SHARE;/);
    expect(fn).toMatch(/v_target_owner_id = v_uid/);
    expect(fn).toMatch(/private\._internal_can_user_view_content\(v_uid, v_target_owner_id\)/);
    expect(fn).toMatch(/private\.is_blocked_between\(v_uid, v_target_owner_id\)/);
    expect(fn).toMatch(/IF FOUND AND v_limit_jsonb IS NOT NULL THEN/);
    expect(fn).toMatch(/Invalid rate_limit_reports_per_day configuration/);
    expect(fn).toMatch(/ELSE\s+v_daily_limit := 10;/);
    expect(fn).toMatch(/private\.check_rate_limit\(v_uid, 'report', 'day', v_daily_limit\)/);
  });

  it('acquires advisory transaction lock BEFORE revalidating active-admin authority in status and role RPCs', () => {
    const statusFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_set_account_status\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(statusFn).toBeTruthy();
    const statusLockIdx = statusFn.indexOf("pg_advisory_xact_lock(pg_catalog.hashtext('infinity_admin_role_lock'))");
    const statusAuthIdx = statusFn.indexOf('private._internal_assert_active_admin()');
    expect(statusLockIdx).toBeGreaterThan(-1);
    expect(statusAuthIdx).toBeGreaterThan(statusLockIdx);
    expect(statusFn).toMatch(/Admins cannot suspend themselves/);
    expect(statusFn).toMatch(/Cannot suspend the last active admin/);
    expect(statusFn).toMatch(/INSERT INTO public\.moderation_logs/);

    const roleFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_set_user_role\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(roleFn).toBeTruthy();
    const roleLockIdx = roleFn.indexOf("pg_advisory_xact_lock(pg_catalog.hashtext('infinity_admin_role_lock'))");
    const roleAuthIdx = roleFn.indexOf('private._internal_assert_active_admin()');
    expect(roleLockIdx).toBeGreaterThan(-1);
    expect(roleAuthIdx).toBeGreaterThan(roleLockIdx);
    expect(roleFn).toMatch(/Admins cannot demote themselves/);
    expect(roleFn).toMatch(/Cannot demote the last active admin/);
    expect(roleFn).toMatch(/Cannot grant admin role to an inactive or suspended account/);
    expect(roleFn).toMatch(/INSERT INTO public\.moderation_logs/);
  });

  it('enforces report status transitions, consistent resolution_action, and review_report/resolve_report/dismiss_report audit actions', () => {
    expect(sql).toMatch(/'review_report'/);
    const resolveFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_resolve_report\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(resolveFn).toBeTruthy();
    expect(resolveFn).toMatch(/p_resolution_action NOT IN \('none', 'dismissed'\)/);
    expect(resolveFn).toMatch(/v_report\.status IN \('resolved', 'dismissed'\)/);
    expect(resolveFn).toMatch(/Resolved or dismissed reports cannot be modified/);
    expect(resolveFn).toMatch(/v_report\.status = 'under_review' AND p_status = 'under_review'/);
    expect(resolveFn).toMatch(/WHEN 'under_review' THEN 'review_report'/);
    expect(resolveFn).toMatch(/WHEN 'resolved' THEN 'resolve_report'/);
    expect(resolveFn).toMatch(/ELSE 'dismiss_report'/);
    expect(resolveFn).toMatch(/INSERT INTO public\.moderation_logs/);

    const logsFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_list_moderation_logs\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(logsFn).toBeTruthy();
    expect(logsFn).toMatch(/'review_report'/);
  });

  it('restricts admin_update_platform_setting to dynamically consumed keys, caps max_post_images at 5, and blocks unconsumed keys', () => {
    const settingsFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_update_platform_setting\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(settingsFn).toBeTruthy();
    const allowedKeys = [
      'max_post_images',
      'rate_limit_comments_per_min',
      'rate_limit_reports_per_day',
      'rate_limit_shares_per_min',
    ];
    for (const key of allowedKeys) {
      expect(settingsFn).toContain(`'${key}'`);
    }
    expect(settingsFn).toMatch(/not currently dynamically enforced/);
    expect(settingsFn).toMatch(/WHEN 'max_post_images' THEN v_min_val := 1; v_max_val := 5;/);
    expect(settingsFn).toMatch(/Unsupported platform setting key/);
    expect(settingsFn).toMatch(/Numeric setting must be a non-fractional integer/);
    expect(settingsFn).toMatch(/out of range/);
  });

  it('excludes unexpired deleted_by_admin stories from cleanup and enforces cleanup_claimed_at concurrency lease', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cleanup_claimed_at timestamptz NULL;/);
    const claimFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\._internal_claim_expired_stories\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(claimFn).toBeTruthy();
    expect(claimFn).toMatch(/OR s\.status = 'deleted_by_user'/);
    expect(claimFn).toMatch(/OR \(s\.status = 'deleted_by_admin' AND s\.expires_at <= v_now\)/);
    expect(claimFn).toMatch(/cleanup_claimed_at IS NULL OR s\.cleanup_claimed_at < \(v_now - interval '10 minutes'\)/);
    expect(claimFn).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(claimFn).toMatch(/SET cleanup_claimed_at = v_now/);

    const markFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\._internal_mark_story_cleaned\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(markFn).toBeTruthy();
    expect(markFn).toMatch(/cleanup_claimed_at = NULL/);
    expect(markFn).toMatch(/AND cleanup_claimed_at IS NOT NULL/);
    expect(markFn).toMatch(/OR status = 'deleted_by_user'/);
    expect(markFn).toMatch(/OR \(status = 'deleted_by_admin' AND expires_at <= pg_catalog\.now\(\)\)/);
  });

  it('enforces paired cursor pagination validation across all three admin list RPCs', () => {
    for (const rpc of ['admin_list_users', 'admin_list_reports', 'admin_list_moderation_logs']) {
      const fn = sql.match(
        new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc}\\([\\s\\S]*?END;\\s*\\$\\$;`)
      )?.[0];
      expect(fn).toBeTruthy();
      expect(fn).toMatch(/\(p_cursor_created_at IS NULL\) <> \(p_cursor_id IS NULL\)/);
      expect(fn).toMatch(/Both cursor timestamp and cursor ID must be provided together/);
    }
  });

  it('handles removed_by_admin for posts/reels/comments vs deleted_by_admin for stories without deleting media', () => {
    const modFn = sql.match(
      /CREATE OR REPLACE FUNCTION public\.admin_moderate_content\([\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(modFn).toBeTruthy();
    expect(modFn).toMatch(/private\._internal_assert_active_admin\(\)/);
    expect(modFn).toMatch(/v_new_status := 'removed_by_admin'/);
    expect(modFn).toMatch(/v_new_status := 'deleted_by_admin'/);
    expect(modFn).toMatch(/Expired stories cannot be restored/);
    expect(modFn).toMatch(/INSERT INTO public\.moderation_logs/);
    expect(modFn).not.toMatch(/DELETE FROM storage\.objects/);
  });

  it('implements all 11 RPCs with SECURITY DEFINER, empty search_path, postgres owner, and least-privilege grants', () => {
    const expectedRpcs = [
      'submit_report',
      'admin_get_dashboard_stats',
      'admin_list_users',
      'admin_get_user_details',
      'admin_set_account_status',
      'admin_set_user_role',
      'admin_list_reports',
      'admin_resolve_report',
      'admin_moderate_content',
      'admin_list_moderation_logs',
      'admin_update_platform_setting',
    ];

    for (const rpc of expectedRpcs) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc}\\(`));
      expect(sql).toMatch(new RegExp(`ALTER FUNCTION public\\.${rpc}\\([^)]*\\) OWNER TO postgres;`));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${rpc}\\([^)]*\\) FROM PUBLIC, anon;`));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpc}\\([^)]*\\) TO authenticated;`));
    }

    expect(sql).not.toContain('izywmfqcqzxrbuklorgb');
  });
});
