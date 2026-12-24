export function parseJwtRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = atob(padded);
    const payload = JSON.parse(json) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

export function isServiceRoleAuthorized(token: string, serviceRoleKey: string): boolean {
  if (!token || !serviceRoleKey) return false;
  if (token === serviceRoleKey) return true;
  return parseJwtRole(token) === "service_role";
}

export function isTrustedTusUploadUrl(tusUrl: string, supabaseUrl: string): boolean {
  if (!tusUrl || !supabaseUrl) return false;
  try {
    const candidate = new URL(tusUrl);
    const base = new URL(supabaseUrl);
    if (candidate.protocol !== "https:") return false;
    if (candidate.username || candidate.password) return false;
    if (!candidate.pathname.startsWith("/storage/v1/upload/resumable/")) return false;
    if (candidate.pathname.length <= "/storage/v1/upload/resumable/".length) return false;

    const baseHost = base.hostname.toLowerCase();
    const candHost = candidate.hostname.toLowerCase();
    if (candHost === baseHost) return true;

    // Also allow Supabase dedicated storage hostname for the same project ref: <ref>.storage.supabase.co
    const ref = baseHost.endsWith(".supabase.co") ? baseHost.slice(0, -".supabase.co".length) : "";
    if (ref && candHost === `${ref}.storage.supabase.co`) return true;

    return false;
  } catch {
    return false;
  }
}
