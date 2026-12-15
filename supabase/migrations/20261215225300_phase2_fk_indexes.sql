-- Phase 2 Migration 4: Covering Indexes for Audit Foreign Keys
-- Target: infinity-staging ONLY

CREATE INDEX IF NOT EXISTS idx_platform_settings_updated_by
  ON public.platform_settings (updated_by)
  WHERE updated_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_roles_assigned_by
  ON public.user_roles (assigned_by)
  WHERE assigned_by IS NOT NULL;
