-- ============================================================================
-- INFINITY PHASE 4 STAGE 2B/2C — STAGING-ONLY VERIFICATION SUITE
-- Status: PREPARED LOCALLY — NOT YET EXECUTED ON STAGING OR PRODUCTION
-- Target: infinity-staging (ddqmuztidkjnbfafmifh) ONLY. NEVER run on Production.
-- Wraps all checks in BEGIN ... ROLLBACK so QA state returns untouched.
-- ============================================================================

BEGIN;

-- 1. Verify Storage buckets match expected limits, privacy flags, and MIME rules,
--    and confirm Phase 2 `avatars` bucket was NOT altered.
DO $$
DECLARE
  v_count integer;
  v_avatars_public boolean;
BEGIN
  SELECT pg_catalog.count(*) INTO v_count
  FROM storage.buckets
  WHERE id IN ('public-posts', 'public-thumbnails', 'private-posts', 'private-thumbnails');

  IF v_count <> 4 THEN
    RAISE EXCEPTION 'Expected 4 Phase 4 buckets, found %', v_count;
  END IF;

  IF EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE (id = 'public-posts' AND (public IS DISTINCT FROM true OR file_size_limit <> 31457280))
       OR (id = 'public-thumbnails' AND (public IS DISTINCT FROM true OR file_size_limit <> 1048576))
       OR (id = 'private-posts' AND (public IS DISTINCT FROM false OR file_size_limit <> 31457280))
       OR (id = 'private-thumbnails' AND (public IS DISTINCT FROM false OR file_size_limit <> 1048576))
  ) THEN
    RAISE EXCEPTION 'Phase 4 storage bucket policy invariant mismatch';
  END IF;

  SELECT public INTO v_avatars_public FROM storage.buckets WHERE id = 'avatars';
  IF v_avatars_public IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'avatars bucket unexpected state: %', v_avatars_public;
  END IF;
END;
$$;

-- 2. Verify SECURITY DEFINER search_path & private schema non-exposure invariants
DO $$
DECLARE
  v_bad_fn text;
BEGIN
  SELECT n.nspname || '.' || p.proname
  INTO v_bad_fn
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'private')
    AND p.prosecdef = true
    AND (
      p.proconfig IS NULL
      OR NOT ('search_path=' = ANY(p.proconfig))
    )
  LIMIT 1;

  IF v_bad_fn IS NOT NULL THEN
    RAISE EXCEPTION 'SECURITY DEFINER function missing fixed search_path='''': %', v_bad_fn;
  END IF;
END;
$$;

-- 3. Verify Storage upload privacy helper (`private.can_upload_post_media`)
--    and `guard_profile_privacy_transition` blocking `'failed'` reversal (all changes rolled back).
DO $$
DECLARE
  v_pub_uid uuid := '637ccd85-80ef-4deb-9971-173295be7784';  -- Staging qa_public_a
  v_priv_uid uuid := 'cd2fea46-e66c-4d0d-90ce-898a2f06e360'; -- Staging qa_private_c
  v_susp_uid uuid := '40b02a29-4c12-4f99-a6d6-ecb32f0d9ae2'; -- Staging qa_suspended_d
  v_post_id uuid := gen_random_uuid();
  v_blocked boolean := false;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_pub_uid)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_priv_uid)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_susp_uid) THEN
    RAISE EXCEPTION 'Expected Staging QA profiles not found; aborting verification';
  END IF;

  -- Setup ephemeral test states inside rolled-back transaction
  UPDATE public.profiles SET is_private = false, account_status = 'active' WHERE id = v_pub_uid;
  UPDATE public.profiles SET is_private = true, account_status = 'active' WHERE id = v_priv_uid;
  UPDATE public.profiles SET account_status = 'suspended' WHERE id = v_susp_uid;

  -- a/b) Public QA account caller binding
  PERFORM set_config('request.jwt.claim.sub', v_pub_uid::text, true);
  PERFORM set_config('request.jwt.claims', pg_catalog.jsonb_build_object('sub', v_pub_uid::text, 'role', 'authenticated')::text, true);
  IF NOT private.can_upload_post_media('public-posts', v_pub_uid::text || '/' || v_post_id::text || '/img_1.jpg', v_pub_uid) THEN
    RAISE EXCEPTION 'Public account upload to public-posts should be allowed';
  END IF;
  IF private.can_upload_post_media('private-posts', v_pub_uid::text || '/' || v_post_id::text || '/img_1.jpg', v_pub_uid) THEN
    RAISE EXCEPTION 'Public account upload to private-posts must be denied';
  END IF;
  IF private.can_upload_post_media('public-posts', v_priv_uid::text || '/' || v_post_id::text || '/img_1.jpg', v_priv_uid) THEN
    RAISE EXCEPTION 'Caller mismatch upload must be denied';
  END IF;
  IF private.can_upload_post_media('public-posts', v_pub_uid::text || '/' || v_post_id::text || '/bad.svg', v_pub_uid) THEN
    RAISE EXCEPTION 'SVG upload path must be denied';
  END IF;

  -- c/d) Private QA account caller binding
  PERFORM set_config('request.jwt.claim.sub', v_priv_uid::text, true);
  PERFORM set_config('request.jwt.claims', pg_catalog.jsonb_build_object('sub', v_priv_uid::text, 'role', 'authenticated')::text, true);
  IF NOT private.can_upload_post_media('private-posts', v_priv_uid::text || '/' || v_post_id::text || '/img_1.webp', v_priv_uid) THEN
    RAISE EXCEPTION 'Private account upload to private-posts should be allowed';
  END IF;
  IF private.can_upload_post_media('public-posts', v_priv_uid::text || '/' || v_post_id::text || '/img_1.webp', v_priv_uid) THEN
    RAISE EXCEPTION 'Private account upload to public-posts must be denied';
  END IF;

  -- e) Suspended QA account blocked
  PERFORM set_config('request.jwt.claim.sub', v_susp_uid::text, true);
  PERFORM set_config('request.jwt.claims', pg_catalog.jsonb_build_object('sub', v_susp_uid::text, 'role', 'authenticated')::text, true);
  IF private.can_upload_post_media('public-posts', v_susp_uid::text || '/' || v_post_id::text || '/img_1.jpg', v_susp_uid) THEN
    RAISE EXCEPTION 'Suspended account upload must be denied';
  END IF;

  -- f) Verify privacy reversal blocked while migration is 'failed'
  INSERT INTO public.media_privacy_migrations (user_id, direction, status, total_items, migrated_items)
  VALUES (v_priv_uid, 'to_private', 'failed', 1, 0);

  BEGIN
    UPDATE public.profiles SET is_private = false WHERE id = v_priv_uid;
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;

  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Privacy reversal while migration status=failed must be blocked by guard_profile_privacy_transition';
  END IF;

  -- g) Verify private.can_upload_post_media blocks uploads while an unresolved migration exists
  PERFORM set_config('request.jwt.claim.sub', v_priv_uid::text, true);
  PERFORM set_config('request.jwt.claims', pg_catalog.jsonb_build_object('sub', v_priv_uid::text, 'role', 'authenticated')::text, true);
  IF private.can_upload_post_media('private-posts', v_priv_uid::text || '/' || v_post_id::text || '/blocked_during_mig.webp', v_priv_uid) THEN
    RAISE EXCEPTION 'Upload during unresolved privacy migration must be denied by can_upload_post_media';
  END IF;
END;
$$;

-- 3b. Verify Stage 3D post_media lookup indexes and uniqueness constraint exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
    WHERE schemaname = 'public' AND tablename = 'post_media' AND indexname = 'idx_post_media_storage_lookup'
  ) THEN
    RAISE EXCEPTION 'Missing index idx_post_media_storage_lookup on public.post_media';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
    WHERE schemaname = 'public' AND tablename = 'post_media' AND indexname = 'idx_post_media_thumbnail_lookup'
  ) THEN
    RAISE EXCEPTION 'Missing index idx_post_media_thumbnail_lookup on public.post_media';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.post_media'::regclass
      AND conname = 'post_media_unique_object_path'
  ) THEN
    RAISE EXCEPTION 'Missing constraint post_media_unique_object_path on public.post_media';
  END IF;
END;
$$;

-- 4. Verify rate-limit enforcement + cleanup retention safety (>= 48 hours)
DO $$
DECLARE
  v_test_uid uuid := gen_random_uuid();
  v_res jsonb;
  v_deleted integer;
  v_remaining integer;
BEGIN
  v_res := private.check_rate_limit(v_test_uid, 'staging_qa_probe', 'minute', 2);
  IF NOT (v_res->>'allowed')::boolean THEN
    RAISE EXCEPTION 'First rate limit probe unexpectedly denied';
  END IF;

  -- Pass an aggressively short 1-minute retention; function MUST enforce >= 48h floor and NOT delete active window row
  v_deleted := private.cleanup_expired_rate_limits(interval '1 minute', 100);
  SELECT pg_catalog.count(*) INTO v_remaining
  FROM private.rate_limits
  WHERE user_id = v_test_uid AND action_key = 'staging_qa_probe';

  IF v_remaining <> 1 THEN
    RAISE EXCEPTION 'Active minute rate-limit window was deleted prematurely (deleted=%, remaining=%)', v_deleted, v_remaining;
  END IF;
END;
$$;

ROLLBACK;
