import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../core/theme/useTheme.js';
import { getSupabaseStatus } from '../../services/healthService.js';
import { PlaceholderPage } from '../../components/ui/PlaceholderPage.jsx';

const THEME_OPTIONS = [
  { id: 'dark', label: 'Dark (Default)', icon: Moon },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'system', label: 'System', icon: Monitor },
];

export function SettingsPlaceholderPage() {
  const { themeMode, resolvedTheme, setThemeMode } = useTheme();
  const supabaseStatus = getSupabaseStatus();

  return (
    <div className="space-y-2">
      <PlaceholderPage
        title="Settings"
        description="Theme preferences persist locally without flash. Privacy, blocked users, and account lifecycle flows arrive in Phases 2–3."
      >
        <div className="space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Appearance ({resolvedTheme})
            </h2>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {THEME_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = themeMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setThemeMode(option.id)}
                    aria-pressed={active}
                    className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/15 text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3.5 text-xs">
            <p className="font-semibold text-[var(--text-primary)]">
              Supabase Client Readiness
            </p>
            <p className="mt-1 text-[var(--text-secondary)]">
              Status:{' '}
              <span className="text-[var(--status-success)]">
                {supabaseStatus.isConfigured ? 'Configured' : 'Invalid'}
              </span>{' '}
              ({supabaseStatus.keySource || 'none'} · zero DB writes in Phase 1)
            </p>
          </div>
        </div>
      </PlaceholderPage>
    </div>
  );
}
