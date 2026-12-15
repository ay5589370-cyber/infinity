import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Film, Image, Sparkles, X } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { registerBackHandler } from '../../platform/lifecycle.js';

const CREATE_OPTIONS = [
  {
    label: 'Reel Video',
    description: 'Shoot or upload a short vertical video',
    route: ROUTES.CREATE_REEL,
    icon: Film,
  },
  {
    label: 'Photo Post',
    description: 'Share up to 5 photos in a carousel',
    route: ROUTES.CREATE_POST,
    icon: Image,
  },
  {
    label: 'Story',
    description: 'Share a moment that expires in 24 hours',
    route: ROUTES.CREATE_STORY,
    icon: Sparkles,
  },
];

export function CreateActionSheet({ isOpen, onClose }) {
  const navigate = useNavigate();
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    closeBtnRef.current?.focus();
    return registerBackHandler(onClose);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSelect = (route) => {
    onClose();
    navigate(route);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--scrim-backdrop)] md:items-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-sheet-title"
      onClick={onClose}
    >
      <div
        className="safe-bottom w-full max-w-md rounded-t-[20px] border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 shadow-2xl md:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-subtle)] md:hidden" />

        <div className="flex items-center justify-between">
          <h2
            id="create-sheet-title"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            Create
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close create menu"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {CREATE_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.route}
                type="button"
                onClick={() => handleSelect(option.route)}
                className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 text-left transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)]"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <span>
                  <span className="block text-sm font-semibold text-[var(--text-primary)]">
                    {option.label}
                  </span>
                  <span className="block text-xs text-[var(--text-secondary)]">
                    {option.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
