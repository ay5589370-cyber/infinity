-- Phase 7 Stage 7B: Audio Tracks Catalog, Bucket, Reel Link & Discovery RPC
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

CREATE TABLE IF NOT EXISTS public.audio_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 120),
  artist text NOT NULL DEFAULT 'Infinity Audio' CHECK (pg_catalog.char_length(pg_catalog.btrim(artist)) BETWEEN 1 AND 120),
  genre text NOT NULL DEFAULT 'ambient',
  duration_seconds integer NOT NULL CHECK (duration_seconds BETWEEN 1 AND 300),
  storage_bucket text NOT NULL DEFAULT 'audio-assets' CHECK (storage_bucket = 'audio-assets'),
  object_path text NOT NULL,
  license_type text NOT NULL DEFAULT 'royalty_free',
  attribution_text text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  usage_count integer NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_audio_tracks_active_usage
  ON public.audio_tracks (usage_count DESC, created_at DESC)
  WHERE is_active = true;

ALTER TABLE public.audio_tracks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.audio_tracks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.audio_tracks TO authenticated;
GRANT ALL ON TABLE public.audio_tracks TO service_role;

CREATE POLICY audio_tracks_select_policy
  ON public.audio_tracks
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (is_active = true OR private.is_admin((select auth.uid())))
  );

-- Link optional audio_track_id on reels (ON DELETE SET NULL preserves existing Reels)
ALTER TABLE public.reels
  ADD COLUMN IF NOT EXISTS audio_track_id uuid REFERENCES public.audio_tracks(id) ON DELETE SET NULL;

-- Public audio-assets bucket (admin/service_role writes only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'audio-assets',
  'audio-assets',
  true,
  10485760,
  ARRAY['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY audio_assets_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'audio-assets' AND private.is_active_user((select auth.uid())));

-- Seed curated royalty-free catalog metadata
INSERT INTO public.audio_tracks (id, title, artist, genre, duration_seconds, object_path, license_type, attribution_text)
VALUES
  ('a1000000-0000-4000-8000-000000000001', 'Midnight Pulse', 'Infinity Studio', 'electronic', 30, 'catalog/midnight-pulse.mp3', 'CC0', 'Infinity Royalty-Free Audio'),
  ('a1000000-0000-4000-8000-000000000002', 'Golden Hour Lo-Fi', 'Infinity Studio', 'lofi', 45, 'catalog/golden-hour-lofi.mp3', 'CC0', 'Infinity Royalty-Free Audio'),
  ('a1000000-0000-4000-8000-000000000003', 'City Lights', 'Infinity Studio', 'pop', 30, 'catalog/city-lights.mp3', 'CC0', 'Infinity Royalty-Free Audio'),
  ('a1000000-0000-4000-8000-000000000004', 'Ocean Breeze', 'Infinity Studio', 'ambient', 60, 'catalog/ocean-breeze.mp3', 'CC0', 'Infinity Royalty-Free Audio'),
  ('a1000000-0000-4000-8000-000000000005', 'Neon Drift', 'Infinity Studio', 'synth', 35, 'catalog/neon-drift.mp3', 'CC0', 'Infinity Royalty-Free Audio')
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.search_audio_tracks(
  p_query text DEFAULT '',
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  title text,
  artist text,
  genre text,
  duration_seconds integer,
  storage_bucket text,
  object_path text,
  license_type text,
  attribution_text text,
  usage_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_q text := pg_catalog.btrim(COALESCE(p_query, ''));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.title,
    t.artist,
    t.genre,
    t.duration_seconds,
    t.storage_bucket,
    t.object_path,
    t.license_type,
    t.attribution_text,
    t.usage_count
  FROM public.audio_tracks t
  WHERE t.is_active = true
    AND (
      v_q = ''
      OR t.title ILIKE '%' || v_q || '%'
      OR t.artist ILIKE '%' || v_q || '%'
      OR t.genre ILIKE '%' || v_q || '%'
    )
  ORDER BY t.usage_count DESC, t.title ASC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.search_audio_tracks(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_audio_tracks(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_audio_tracks(text, integer) TO authenticated;
