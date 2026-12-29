export const adminKeys = {
  all: ['admin'],
  stats: () => ['admin', 'stats'],
  users: (filters = {}) => ['admin', 'users', filters],
  userDetail: (userId) => ['admin', 'userDetail', userId || 'none'],
  reports: (filters = {}) => ['admin', 'reports', filters],
  logs: (filters = {}) => ['admin', 'logs', filters],
  settings: () => ['admin', 'settings'],
};

export const REPORT_REASONS = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'hate_speech', label: 'Hate speech' },
  { value: 'nudity', label: 'Nudity or sexual content' },
  { value: 'violence', label: 'Violence or dangerous behavior' },
  { value: 'misinformation', label: 'Misinformation' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'other', label: 'Other' },
];

export const PLATFORM_SETTING_SPECS = {
  max_post_images: {
    label: 'Max Images Per Post',
    min: 1,
    max: 5,
    description: 'Maximum images allowed in a single photo carousel post (clamped 1–5).',
  },
  rate_limit_comments_per_min: {
    label: 'Comments Per Minute',
    min: 1,
    max: 1000,
    description: 'Maximum comments a user can submit per minute.',
  },
  rate_limit_reports_per_day: {
    label: 'Reports Per Day',
    min: 1,
    max: 1000,
    description: 'Maximum abuse reports a user can submit per UTC day.',
  },
  rate_limit_shares_per_min: {
    label: 'Shares Per Minute',
    min: 1,
    max: 1000,
    description: 'Maximum share actions recorded per user per minute.',
  },
};

export function formatAdminTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatEnumLabel(value) {
  if (!value) return '—';
  return String(value).replace(/_/g, ' ');
}
