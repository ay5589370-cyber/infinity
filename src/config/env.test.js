import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';
import { createSafeSupabaseClient } from './supabase.js';

function makeFakeJwt(payload) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.sig`;
}

describe('validateEnv', () => {
  it('fails when required env variables are missing', () => {
    const result = validateEnv({});
    expect(result.isValid).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects staging and default placeholder values', () => {
    const result = validateEnv({
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://your-staging-project-ref.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_your_staging_publishable_key',
    });
    expect(result.isValid).toBe(false);
    expect(result.errors).toContain(
      'VITE_SUPABASE_URL still contains a placeholder value.'
    );
    expect(result.errors).toContain(
      'Supabase client key still contains a placeholder value.'
    );
  });

  it('rejects forbidden sb_secret_ and service_role JWT keys', () => {
    const secretRes = validateEnv({
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_forbidden_key',
    });
    expect(secretRes.isValid).toBe(false);
    expect(secretRes.errors[0]).toMatch(/Forbidden secret key/i);

    const roleJwtRes = validateEnv({
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_ANON_KEY: makeFakeJwt({
        role: 'service_role',
        ref: 'ddqmuztidkjnbfafmifh',
      }),
    });
    expect(roleJwtRes.isValid).toBe(false);
    expect(roleJwtRes.errors).toContain(
      'Forbidden service_role JWT detected in VITE_* client environment.'
    );
  });

  it('blocks mixing Staging and Production project references', () => {
    const prodInLocalDev = validateEnv({
      MODE: 'development',
      VITE_SUPABASE_URL: 'https://izywmfqcqzxrbuklorgb.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_dummy_key',
    });
    expect(prodInLocalDev.isValid).toBe(false);
    expect(prodInLocalDev.errors[0]).toMatch(/Production Supabase project/i);

    const prodInStaging = validateEnv({
      MODE: 'production',
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://izywmfqcqzxrbuklorgb.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_dummy_key',
    });
    expect(prodInStaging.isValid).toBe(false);

    const stagingInProd = validateEnv({
      MODE: 'production',
      VITE_APP_ENV: 'production',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_dummy_key',
    });
    expect(stagingInProd.isValid).toBe(false);
    expect(stagingInProd.errors[0]).toMatch(/Staging Supabase project/i);
  });

  it('rejects JWT key whose ref mismatches VITE_SUPABASE_URL', () => {
    const mismatch = validateEnv({
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_ANON_KEY: makeFakeJwt({
        role: 'anon',
        ref: 'izywmfqcqzxrbuklorgb',
      }),
    });
    expect(mismatch.isValid).toBe(false);
    expect(mismatch.errors).toContain(
      'Supabase key project reference does not match VITE_SUPABASE_URL.'
    );
  });

  it('accepts valid Staging URL and publishable key', () => {
    const result = validateEnv({
      MODE: 'development',
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_staging_test_fixture',
    });
    expect(result.isValid).toBe(true);
    expect(result.appEnv).toBe('staging');
    expect(result.keySource).toBe('publishable');
    expect(result.errors).toEqual([]);
  });

  it('supports legacy anon key fallback when publishable key is omitted', () => {
    const result = validateEnv({
      VITE_APP_ENV: 'staging',
      VITE_SUPABASE_URL: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      VITE_SUPABASE_ANON_KEY: makeFakeJwt({
        role: 'anon',
        ref: 'ddqmuztidkjnbfafmifh',
      }),
    });
    expect(result.isValid).toBe(true);
    expect(result.keySource).toBe('legacy_anon');
  });

  it('creates null client on invalid config and client instance on Staging config', () => {
    expect(createSafeSupabaseClient({ isValid: false })).toBeNull();

    const client = createSafeSupabaseClient({
      isValid: true,
      supabaseUrl: 'https://ddqmuztidkjnbfafmifh.supabase.co',
      supabaseKey: 'sb_publishable_staging_test_fixture',
    });
    expect(client).not.toBeNull();
  });
});
