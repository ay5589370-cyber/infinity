const PRODUCTION_REF = 'izywmfqcqzxrbuklorgb';
const STAGING_REF = 'ddqmuztidkjnbfafmifh';

const PLACEHOLDER_PATTERNS = [
  'your-project-ref',
  'your-staging-project-ref',
  'your_publishable_key',
  'your_staging_publishable_key',
  'your_legacy_anon',
];

const VALID_APP_ENVS = new Set(['development', 'staging', 'production']);

/**
 * Extracts Supabase project reference from https://<ref>.supabase.co if applicable.
 * @param {string} hostname
 * @returns {string | null}
 */
function extractProjectRefFromHost(hostname) {
  if (!hostname.endsWith('.supabase.co')) {
    return null;
  }
  const ref = hostname.split('.')[0];
  return ref || null;
}

/**
 * Safely inspects an optional JWT payload without logging or throwing.
 * @param {string} token
 * @returns {{ role?: string, ref?: string } | null}
 */
function parseJwtPayload(token) {
  const parts = token.split('.');
  if (parts.length !== 3 || typeof atob !== 'function') {
    return null;
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

/**
 * Validates required Supabase client environment configuration and Staging/Production isolation.
 * Never logs or returns raw credential secrets.
 * @param {Record<string, string | undefined>} rawEnv
 * @returns {{
 *   isValid: boolean,
 *   appEnv: 'development' | 'staging' | 'production',
 *   supabaseUrl: string,
 *   supabaseKey: string,
 *   keySource: 'publishable' | 'legacy_anon' | null,
 *   errors: string[]
 * }}
 */
export function validateEnv(rawEnv = import.meta.env) {
  const errors = [];
  const rawUrl = (rawEnv.VITE_SUPABASE_URL || '').trim();
  const publishableKey = (rawEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  const legacyAnonKey = (rawEnv.VITE_SUPABASE_ANON_KEY || '').trim();
  const viteMode = (rawEnv.MODE || '').trim().toLowerCase();
  const declaredAppEnv = (rawEnv.VITE_APP_ENV || '').trim().toLowerCase();

  if (declaredAppEnv && !VALID_APP_ENVS.has(declaredAppEnv)) {
    errors.push(
      'VITE_APP_ENV must be one of: development, staging, or production.'
    );
  }

  const appEnv = VALID_APP_ENVS.has(declaredAppEnv)
    ? declaredAppEnv
    : viteMode === 'production'
      ? 'production'
      : 'staging';

  let urlRef = null;

  if (!rawUrl) {
    errors.push('Missing VITE_SUPABASE_URL.');
  } else {
    try {
      const parsed = new URL(rawUrl);
      const isHttp =
        parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' && parsed.hostname === 'localhost');
      if (!isHttp) {
        errors.push('VITE_SUPABASE_URL must use https:// (or http://localhost).');
      }
      if (PLACEHOLDER_PATTERNS.some((p) => rawUrl.includes(p))) {
        errors.push('VITE_SUPABASE_URL still contains a placeholder value.');
      }
      urlRef = extractProjectRefFromHost(parsed.hostname);
    } catch {
      errors.push('VITE_SUPABASE_URL is not a valid URL.');
    }
  }

  let supabaseKey = '';
  let keySource = null;

  if (publishableKey) {
    supabaseKey = publishableKey;
    keySource = 'publishable';
  } else if (legacyAnonKey) {
    supabaseKey = legacyAnonKey;
    keySource = 'legacy_anon';
  } else {
    errors.push(
      'Missing VITE_SUPABASE_PUBLISHABLE_KEY (or legacy VITE_SUPABASE_ANON_KEY fallback).'
    );
  }

  if (supabaseKey) {
    if (PLACEHOLDER_PATTERNS.some((p) => supabaseKey.includes(p))) {
      errors.push('Supabase client key still contains a placeholder value.');
    }
    if (
      supabaseKey.startsWith('sb_secret_') ||
      supabaseKey.includes('service_role')
    ) {
      errors.push(
        'Forbidden secret key detected in VITE_* client environment. Only publishable or anon keys are allowed.'
      );
    }

    const jwtPayload = parseJwtPayload(supabaseKey);
    if (jwtPayload) {
      if (jwtPayload.role === 'service_role') {
        errors.push(
          'Forbidden service_role JWT detected in VITE_* client environment.'
        );
      }
      if (urlRef && jwtPayload.ref && jwtPayload.ref !== urlRef) {
        errors.push(
          'Supabase key project reference does not match VITE_SUPABASE_URL.'
        );
      }
    }
  }

  // Enforce strict Staging vs Production environment isolation
  const isLocalDevMode = viteMode === 'development';
  if ((isLocalDevMode || appEnv === 'staging' || appEnv === 'development') && urlRef === PRODUCTION_REF) {
    errors.push(
      'Production Supabase project cannot be targeted in local development or staging mode. Use Staging (infinity-staging).'
    );
  }
  if (appEnv === 'production' && urlRef === STAGING_REF) {
    errors.push(
      'Staging Supabase project cannot be targeted in production mode. Use Production (infinity-love).'
    );
  }

  return {
    isValid: errors.length === 0,
    appEnv,
    supabaseUrl: rawUrl,
    supabaseKey,
    keySource,
    errors,
  };
}

export const envConfig = validateEnv();
