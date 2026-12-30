-- Phase 7: Align seeded public.audio_tracks catalog with verified John Bartmann CC0 1.0 tracks
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)
-- Preserves all 5 existing UUIDs, storage_bucket ('audio-assets'), license_type ('CC0'), and is_active (true).

DO $$
DECLARE
  v_found_count integer;
  v_baseline_match_count integer;
  v_updated_count integer;
BEGIN
  -- Lock the 5 target rows in deterministic ID order so no concurrent write can occur between guards and update.
  PERFORM 1
  FROM public.audio_tracks
  WHERE id IN (
    'a1000000-0000-4000-8000-000000000001'::uuid,
    'a1000000-0000-4000-8000-000000000002'::uuid,
    'a1000000-0000-4000-8000-000000000003'::uuid,
    'a1000000-0000-4000-8000-000000000004'::uuid,
    'a1000000-0000-4000-8000-000000000005'::uuid
  )
  ORDER BY id
  FOR UPDATE;

  -- Guard 1: All 5 expected track IDs must exist.
  SELECT pg_catalog.count(*)
  INTO v_found_count
  FROM public.audio_tracks
  WHERE id IN (
    'a1000000-0000-4000-8000-000000000001'::uuid,
    'a1000000-0000-4000-8000-000000000002'::uuid,
    'a1000000-0000-4000-8000-000000000003'::uuid,
    'a1000000-0000-4000-8000-000000000004'::uuid,
    'a1000000-0000-4000-8000-000000000005'::uuid
  );

  IF v_found_count <> 5 THEN
    RAISE EXCEPTION 'Precondition failed: expected 5 seeded audio_tracks rows, found %', v_found_count;
  END IF;

  -- Guard 2: Current catalog rows must match the reviewed Staging baseline before updating.
  WITH expected_baseline(
    id, title, artist, genre, duration_seconds,
    storage_bucket, object_path, license_type, attribution_text, is_active
  ) AS (
    VALUES
      ('a1000000-0000-4000-8000-000000000001'::uuid, 'Midnight Pulse', 'Infinity Studio', 'electronic', 30, 'audio-assets', 'catalog/midnight-pulse.mp3', 'CC0', 'Infinity Royalty-Free Audio', true),
      ('a1000000-0000-4000-8000-000000000002'::uuid, 'Golden Hour Lo-Fi', 'Infinity Studio', 'lofi', 45, 'audio-assets', 'catalog/golden-hour-lofi.mp3', 'CC0', 'Infinity Royalty-Free Audio', true),
      ('a1000000-0000-4000-8000-000000000003'::uuid, 'City Lights', 'Infinity Studio', 'pop', 30, 'audio-assets', 'catalog/city-lights.mp3', 'CC0', 'Infinity Royalty-Free Audio', true),
      ('a1000000-0000-4000-8000-000000000004'::uuid, 'Ocean Breeze', 'Infinity Studio', 'ambient', 60, 'audio-assets', 'catalog/ocean-breeze.mp3', 'CC0', 'Infinity Royalty-Free Audio', true),
      ('a1000000-0000-4000-8000-000000000005'::uuid, 'Neon Drift', 'Infinity Studio', 'synth', 35, 'audio-assets', 'catalog/neon-drift.mp3', 'CC0', 'Infinity Royalty-Free Audio', true)
  )
  SELECT pg_catalog.count(*)
  INTO v_baseline_match_count
  FROM public.audio_tracks AS t
  JOIN expected_baseline AS b ON b.id = t.id
  WHERE t.title = b.title
    AND t.artist = b.artist
    AND t.genre = b.genre
    AND t.duration_seconds = b.duration_seconds
    AND t.storage_bucket = b.storage_bucket
    AND t.object_path = b.object_path
    AND t.license_type = b.license_type
    AND t.attribution_text = b.attribution_text
    AND t.is_active = b.is_active;

  IF v_baseline_match_count <> 5 THEN
    RAISE EXCEPTION 'Precondition failed: audio_tracks baseline mismatch (matched % of 5 expected rows)', v_baseline_match_count;
  END IF;

  -- Update only the 6 approved metadata fields; preserve UUIDs, storage_bucket, license_type, and is_active.
  WITH target_catalog(id, title, artist, genre, duration_seconds, object_path, attribution_text) AS (
    VALUES
      (
        'a1000000-0000-4000-8000-000000000001'::uuid,
        'Interstellar Space',
        'John Bartmann',
        'soundtrack',
        115,
        'catalog/interstellar-space.mp3',
        'John Bartmann - Public Domain Soundtrack Music Album One (CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/)'
      ),
      (
        'a1000000-0000-4000-8000-000000000002'::uuid,
        'Happy Clappy',
        'John Bartmann',
        'soundtrack',
        53,
        'catalog/happy-clappy.mp3',
        'John Bartmann - Public Domain Soundtrack Music Album One (CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/)'
      ),
      (
        'a1000000-0000-4000-8000-000000000003'::uuid,
        'Home At Last',
        'John Bartmann',
        'soundtrack',
        130,
        'catalog/home-at-last.mp3',
        'John Bartmann - Public Domain Soundtrack Music Album One (CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/)'
      ),
      (
        'a1000000-0000-4000-8000-000000000004'::uuid,
        'Earning Happiness',
        'John Bartmann',
        'soundtrack',
        47,
        'catalog/earning-happiness.mp3',
        'John Bartmann - Public Domain Soundtrack Music Album One (CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/)'
      ),
      (
        'a1000000-0000-4000-8000-000000000005'::uuid,
        'African Moon',
        'John Bartmann',
        'soundtrack',
        144,
        'catalog/african-moon.mp3',
        'John Bartmann - Public Domain Soundtrack Music Album One (CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/)'
      )
  )
  UPDATE public.audio_tracks AS t
  SET
    title = c.title,
    artist = c.artist,
    genre = c.genre,
    duration_seconds = c.duration_seconds,
    object_path = c.object_path,
    attribution_text = c.attribution_text
  FROM target_catalog AS c
  WHERE t.id = c.id;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count <> 5 THEN
    RAISE EXCEPTION 'Postcondition failed: expected 5 updated audio_tracks rows, updated %', v_updated_count;
  END IF;
END
$$;
