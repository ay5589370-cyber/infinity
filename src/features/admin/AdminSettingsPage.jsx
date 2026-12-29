import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info, Save } from 'lucide-react';
import { adminService } from '../../services/adminService.js';
import { adminKeys, formatAdminTimestamp, PLATFORM_SETTING_SPECS } from './adminUtils.js';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingSkeleton,
  ConfirmActionModal,
} from './components/AdminUiPrimitives.jsx';

export function AdminSettingsPage() {
  const queryClient = useQueryClient();
  const [draftValues, setDraftValues] = useState({});
  const [validationErrors, setValidationErrors] = useState({});
  const [pendingUpdate, setPendingUpdate] = useState(null);
  const [mutationError, setMutationError] = useState('');

  const settingsQuery = useQuery({
    queryKey: adminKeys.settings(),
    queryFn: () => adminService.getEditablePlatformSettings(),
  });

  useEffect(() => {
    if (!settingsQuery.data) return;
    const next = {};
    for (const row of settingsQuery.data) {
      next[row.key] = String(row.value ?? '');
    }
    setDraftValues(next);
  }, [settingsQuery.data]);

  const updateMutation = useMutation({
    mutationFn: ({ key, value, reason }) =>
      adminService.updatePlatformSetting({ key, value, reason }),
    onSuccess: () => {
      setPendingUpdate(null);
      setMutationError('');
      queryClient.invalidateQueries({ queryKey: adminKeys.settings() });
      queryClient.invalidateQueries({ queryKey: adminKeys.logs() });
    },
    onError: (err) => {
      setMutationError(err?.message || 'Unable to update platform setting.');
    },
  });

  const handleSaveClick = (row) => {
    const spec = PLATFORM_SETTING_SPECS[row.key];
    const raw = String(draftValues[row.key] ?? '').trim();
    const parsed = Number(raw);
    if (!raw || !Number.isInteger(parsed)) {
      setValidationErrors((prev) => ({
        ...prev,
        [row.key]: 'Enter a whole number.',
      }));
      return;
    }
    if (spec && (parsed < spec.min || parsed > spec.max)) {
      setValidationErrors((prev) => ({
        ...prev,
        [row.key]: `Value must be between ${spec.min} and ${spec.max}.`,
      }));
      return;
    }
    setValidationErrors((prev) => ({ ...prev, [row.key]: '' }));
    setMutationError('');
    setPendingUpdate({
      key: row.key,
      label: spec?.label || row.key,
      value: parsed,
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">Platform Settings</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Configure active rate-limit and post carousel thresholds. All changes are logged.
        </p>
      </div>

      <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3.5 text-xs text-[var(--text-secondary)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
        <p>
          Video reel duration (60s), reel upload size (35 MB), and daily upload cap (150 MB) are enforced
          by backend/client constants and are intentionally non-editable here.
        </p>
      </div>

      {settingsQuery.isLoading ? (
        <AdminLoadingSkeleton rows={4} label="Loading platform settings" />
      ) : settingsQuery.error ? (
        <AdminErrorState
          message={settingsQuery.error.message || 'Unable to load platform settings.'}
          onRetry={() => settingsQuery.refetch()}
        />
      ) : !settingsQuery.data?.length ? (
        <AdminEmptyState title="No editable settings" description="No platform settings were returned." />
      ) : (
        <div className="space-y-3">
          {settingsQuery.data.map((row) => {
            const spec = PLATFORM_SETTING_SPECS[row.key] || {
              label: row.key,
              min: 1,
              max: 1000,
              description: row.description || '',
            };
            const fieldError = validationErrors[row.key];
            return (
              <div
                key={row.key}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor={`setting-${row.key}`}
                      className="text-sm font-semibold text-[var(--text-primary)]"
                    >
                      {spec.label}
                    </label>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                      {spec.description} (Allowed range: {spec.min}–{spec.max})
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                      Key: <span className="font-mono">{row.key}</span> · Updated{' '}
                      {formatAdminTimestamp(row.updated_at)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id={`setting-${row.key}`}
                      type="number"
                      min={spec.min}
                      max={spec.max}
                      step={1}
                      value={draftValues[row.key] ?? ''}
                      onChange={(e) => {
                        setDraftValues((prev) => ({ ...prev, [row.key]: e.target.value }));
                        if (validationErrors[row.key]) {
                          setValidationErrors((prev) => ({ ...prev, [row.key]: '' }));
                        }
                      }}
                      className="min-h-[40px] w-28 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 text-sm font-semibold text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveClick(row)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-white hover:opacity-90"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      Save
                    </button>
                  </div>
                </div>
                {fieldError && (
                  <p role="alert" className="mt-2 text-xs font-medium text-[var(--status-danger)]">
                    {fieldError}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(pendingUpdate)}
        title={pendingUpdate ? `Update ${pendingUpdate.label}?` : ''}
        description={
          pendingUpdate
            ? `Set ${pendingUpdate.key} to ${pendingUpdate.value}.`
            : ''
        }
        confirmLabel="Update Setting"
        requireReason
        isPending={updateMutation.isPending}
        error={mutationError}
        onCancel={() => {
          setPendingUpdate(null);
          setMutationError('');
        }}
        onConfirm={(reason) => {
          if (!pendingUpdate) return;
          updateMutation.mutate({
            key: pendingUpdate.key,
            value: pendingUpdate.value,
            reason,
          });
        }}
      />
    </div>
  );
}
