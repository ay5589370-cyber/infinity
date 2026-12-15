import { ROUTES } from '../../config/constants.js';

export function sanitizeRedirectPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return ROUTES.HOME;
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) {
    return ROUTES.HOME;
  }
  return rawPath;
}
