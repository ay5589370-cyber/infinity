-- Phase 4 Migration 12: Photo Post Storage Buckets & Hybrid Security Policies (DEC-05)
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- 1. Create or strictly validate the 4 Phase 4 Storage buckets (never silently overwrite existing configs; avatars untouched)
DO $$
DECLARE
  v_spec record;
  v_existing record;
  v_expected_mimes text[] := ARRAY['image/jpeg', 'image/png', 'image/webp'];
  v_actual_mimes text[];
BEGIN
  FOR v_spec IN
    SELECT *
    FROM (VALUES
      ('public-posts', true, 31457280::bigint),
      ('public-thumbnails', true, 1048576::bigint),
      ('private-posts', false, 31457280::bigint),
      ('private-thumbnails', false, 1048576::bigint)
    ) AS s(bucket_id, is_public, max_bytes)
  LOOP
    SELECT
      b.id,
      b.public,
      b.file_size_limit,
      (
        SELECT pg_catalog.array_agg(m ORDER BY m)
        FROM pg_catalog.unnest(COALESCE(b.allowed_mime_types, ARRAY[]::text[])) AS m
      ) AS sorted_mimes
    INTO v_existing
    FROM storage.buckets b
    WHERE b.id = v_spec.bucket_id;

    IF NOT FOUND THEN
      INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      VALUES (v_spec.bucket_id, v_spec.bucket_id, v_spec.is_public, v_spec.max_bytes, v_expected_mimes);
    ELSE
      v_actual_mimes := COALESCE(v_existing.sorted_mimes, ARRAY[]::text[]);
      IF v_existing.public IS DISTINCT FROM v_spec.is_public
        OR v_existing.file_size_limit IS DISTINCT FROM v_spec.max_bytes
        OR v_actual_mimes IS DISTINCT FROM v_expected_mimes THEN
        RAISE EXCEPTION
          'Storage bucket % configuration mismatch (expected public=%, file_size_limit=%, mimes=%; found public=%, file_size_limit=%, mimes=%)',
          v_spec.bucket_id,
          v_spec.is_public,
          v_spec.max_bytes,
          v_expected_mimes,
          v_existing.public,
          v_existing.file_size_limit,
          v_actual_mimes;
      END IF;
    END IF;
  END LOOP;
END;
$$;

-- 2. Private storage SELECT authorization helper (caller-bound, active-user gated before admin, checks active parent post)
CREATE OR REPLACE FUNCTION private.can_view_post_storage_object(
  p_bucket text,
  p_name text,
  p_viewer uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
  v_owner_id uuid;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_viewer IS NULL THEN
    RETURN false;
  END IF;

  IF p_bucket NOT IN ('private-posts', 'private-thumbnails') THEN
    RETURN false;
  END IF;

  IF p_viewer IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_viewer) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  v_owner_id := v_parts[1]::uuid;

  -- Owner can verify/read own uploaded post objects in valid path format
  IF p_viewer = v_owner_id THEN
    RETURN (
      (p_bucket = 'private-posts' AND p_name ~ ('^' || v_owner_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$'))
      OR (p_bucket = 'private-thumbnails' AND p_name ~ ('^' || v_owner_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$'))
    );
  END IF;

  IF NOT private.can_view_user_content(p_viewer, v_owner_id) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.post_media pm
    JOIN public.posts po ON po.id = pm.post_id
    WHERE po.user_id = v_owner_id
      AND (
        po.status = 'active'
        OR private.is_admin(p_viewer)
      )
      AND (
        (pm.storage_bucket = p_bucket AND pm.object_path = p_name)
        OR (pm.thumbnail_bucket = p_bucket AND pm.thumbnail_path = p_name)
      )
  );
END;
$$;

ALTER FUNCTION private.can_view_post_storage_object(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_view_post_storage_object(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_view_post_storage_object(text, text, uuid) TO authenticated;

-- 3. Authoritative Storage INSERT authorization helper (enforces caller privacy state + active user + folder ownership + path pattern)
CREATE OR REPLACE FUNCTION private.can_upload_post_media(
  p_bucket text,
  p_name text,
  p_uid uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
  v_account_status text;
  v_is_private boolean;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_uid IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] IS DISTINCT FROM p_uid::text THEN
    RETURN false;
  END IF;

  SELECT pr.account_status, pr.is_private
  INTO v_account_status, v_is_private
  FROM public.profiles pr
  WHERE pr.id = p_uid;

  IF NOT FOUND OR v_account_status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_migrations m
    WHERE m.user_id = p_uid
      AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')
  ) THEN
    RETURN false;
  END IF;

  IF p_bucket = 'public-posts' THEN
    RETURN (NOT v_is_private)
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$');
  ELSIF p_bucket = 'public-thumbnails' THEN
    RETURN (NOT v_is_private)
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$');
  ELSIF p_bucket = 'private-posts' THEN
    RETURN v_is_private
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$');
  ELSIF p_bucket = 'private-thumbnails' THEN
    RETURN v_is_private
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$');
  END IF;

  RETURN false;
END;
$$;

ALTER FUNCTION private.can_upload_post_media(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_upload_post_media(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_upload_post_media(text, text, uuid) TO authenticated;

-- 4. Storage RLS Policies (No UPDATE / upsert allowed on immutable post/thumbnail objects)
CREATE POLICY public_posts_select_policy
  ON storage.objects
  FOR SELECT
  TO public
  USING (bucket_id IN ('public-posts', 'public-thumbnails'));

CREATE POLICY public_posts_owner_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id IN ('public-posts', 'public-thumbnails')
    AND private.can_upload_post_media(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY public_posts_owner_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id IN ('public-posts', 'public-thumbnails')
    AND pg_catalog.array_length(storage.foldername(name), 1) >= 1
    AND (storage.foldername(name))[1] = (select auth.uid())::text
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY private_posts_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('private-posts', 'private-thumbnails')
    AND private.can_view_post_storage_object(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_posts_owner_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id IN ('private-posts', 'private-thumbnails')
    AND private.can_upload_post_media(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_posts_owner_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id IN ('private-posts', 'private-thumbnails')
    AND pg_catalog.array_length(storage.foldername(name), 1) >= 1
    AND (storage.foldername(name))[1] = (select auth.uid())::text
    AND private.is_active_user((select auth.uid()))
  );
