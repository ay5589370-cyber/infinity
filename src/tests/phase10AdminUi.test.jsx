import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../core/theme/ThemeContext.jsx';
import { AuthContext } from '../core/auth/useAuth.js';
import { AppRoutes } from '../App.jsx';
import { AdminDashboardPage } from '../features/admin/AdminDashboardPage.jsx';
import { AdminUsersPage } from '../features/admin/AdminUsersPage.jsx';
import { AdminReportsPage } from '../features/admin/AdminReportsPage.jsx';
import { AdminLogsPage } from '../features/admin/AdminLogsPage.jsx';
import { AdminSettingsPage } from '../features/admin/AdminSettingsPage.jsx';
import { ReportModal } from '../features/reports/ReportModal.jsx';
import { adminService } from '../services/adminService.js';

vi.mock('../services/adminService.js', () => ({
  EDITABLE_PLATFORM_SETTING_KEYS: [
    'max_post_images',
    'rate_limit_comments_per_min',
    'rate_limit_reports_per_day',
    'rate_limit_shares_per_min',
  ],
  adminService: {
    submitReport: vi.fn(),
    getDashboardStats: vi.fn(),
    listUsers: vi.fn(),
    getUserDetails: vi.fn(),
    setAccountStatus: vi.fn(),
    setUserRole: vi.fn(),
    listReports: vi.fn(),
    resolveReport: vi.fn(),
    moderateContent: vi.fn(),
    listModerationLogs: vi.fn(),
    getEditablePlatformSettings: vi.fn(),
    updatePlatformSetting: vi.fn(),
  },
}));

function buildAuth(overrides = {}) {
  return {
    session: { user: { id: 'admin-1', email: 'admin@example.com' } },
    user: { id: 'admin-1', email: 'admin@example.com' },
    profile: {
      id: 'admin-1',
      username: 'chief_admin',
      display_name: 'Chief Admin',
      account_status: 'active',
      role: 'admin',
      is_private: false,
    },
    role: 'admin',
    isLoading: false,
    authError: null,
    isAuthenticated: true,
    hasProfile: true,
    isAdmin: true,
    isSuspended: false,
    isActiveAccount: true,
    ...overrides,
  };
}

function renderWithProviders(ui, { initialEntries = ['/'], authOverrides = {} } = {}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <AuthContext.Provider value={buildAuth(authOverrides)}>
          <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('Phase 10 Stage 10C — Admin Console & Reporting UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks non-admin users from /admin and renders dashboard for active admins', async () => {
    adminService.getDashboardStats.mockResolvedValue({
      total_users: 42,
      active_users: 39,
      suspended_users: 2,
      active_admins: 2,
      pending_reports: 5,
      under_review_reports: 1,
      moderation_actions_24h: 8,
    });

    const { unmount } = renderWithProviders(<AppRoutes />, {
      initialEntries: ['/admin'],
      authOverrides: { role: 'user', isAdmin: false, profile: { id: 'u1', username: 'member', account_status: 'active', role: 'user' } },
    });
    expect(screen.queryByText('Infinity Admin Console')).not.toBeInTheDocument();
    unmount();

    renderWithProviders(<AppRoutes />, { initialEntries: ['/admin'] });
    expect(await screen.findByText('Infinity Admin Console')).toBeInTheDocument();
    expect(await screen.findByText('42')).toBeInTheDocument();
    expect(screen.getByText('Pending Reports')).toBeInTheDocument();
  });

  it('renders dashboard error state with working retry', async () => {
    const user = userEvent.setup();
    adminService.getDashboardStats
      .mockRejectedValueOnce(new Error('Stats RPC failed'))
      .mockResolvedValueOnce({
        total_users: 10,
        active_users: 10,
        suspended_users: 0,
        active_admins: 1,
        pending_reports: 0,
        under_review_reports: 0,
        moderation_actions_24h: 0,
      });

    renderWithProviders(<AdminDashboardPage />);
    expect(await screen.findByText('Stats RPC failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Total Users')).toBeInTheDocument();
    expect(screen.getAllByText('10')).toHaveLength(2);
  });

  it('lists users with full_name, inspects open/total reports, paginates with cursor, and suspends user with required reason', async () => {
    const user = userEvent.setup();
    adminService.listUsers
      .mockResolvedValueOnce({
        items: [
          {
            id: 'user-2',
            username: 'target_user',
            full_name: 'Target Full Name',
            role: 'user',
            account_status: 'active',
            created_at: '2026-12-20T10:00:00Z',
          },
        ],
        hasMore: true,
        nextCursor: { cursorCreatedAt: '2026-12-20T10:00:00Z', cursorId: 'user-2' },
      })
      .mockResolvedValue({
        items: [
          {
            id: 'user-3',
            username: 'second_user',
            full_name: 'Second User',
            role: 'user',
            account_status: 'active',
            created_at: '2026-12-19T10:00:00Z',
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
    adminService.getUserDetails.mockResolvedValue({
      id: 'user-2',
      username: 'target_user',
      full_name: 'Target Full Name',
      role: 'user',
      account_status: 'active',
      created_at: '2026-12-20T10:00:00Z',
      is_private: false,
      posts_count: 3,
      reels_count: 1,
      open_reports_against: 2,
      total_reports_against: 7,
    });
    adminService.setAccountStatus.mockResolvedValue('suspended');

    renderWithProviders(<AdminUsersPage />);
    expect(await screen.findByText(/Target Full Name/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /load more users/i }));
    expect(adminService.listUsers).toHaveBeenNthCalledWith(2, {
      search: '',
      status: null,
      role: null,
      limit: 25,
      cursorCreatedAt: '2026-12-20T10:00:00Z',
      cursorId: 'user-2',
    });
    expect(await screen.findByText('@second_user')).toBeInTheDocument();

    await user.click(screen.getByText('@target_user'));

    expect(await screen.findByText('Open Reports')).toBeInTheDocument();
    expect(screen.getByText('Total Reports')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getAllByText(/Target Full Name/).length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole('button', { name: /^suspend$/i }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /suspend user/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/reason is required/i);

    await user.type(within(dialog).getByPlaceholderText(/enter moderation reason/i), 'Repeated spam');
    await user.click(within(dialog).getByRole('button', { name: /suspend user/i }));

    expect(adminService.setAccountStatus).toHaveBeenCalledWith({
      targetUserId: 'user-2',
      newStatus: 'suspended',
      reason: 'Repeated spam',
    });
  });

  it('triages reports with valid resolution actions, paginates with cursor, and moderates reported content', async () => {
    const user = userEvent.setup();
    adminService.listReports.mockImplementation(async ({ cursorId } = {}) => {
      if (cursorId === 'rep-1') {
        return {
          items: [
            {
              id: 'rep-2',
              target_type: 'user',
              target_id: 'user-99',
              reason: 'harassment',
              details: 'Second page report',
              status: 'resolved',
              reporter_id: 'user-4',
              reporter_username: 'reporter_b',
              created_at: '2026-12-26T10:00:00Z',
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }
      return {
        items: [
          {
            id: 'rep-1',
            target_type: 'post',
            target_id: 'post-99',
            reason: 'spam',
            details: 'Promotional spam link',
            status: 'pending',
            reporter_id: 'user-3',
            reporter_username: 'reporter_a',
            created_at: '2026-12-27T10:00:00Z',
          },
        ],
        hasMore: true,
        nextCursor: { cursorCreatedAt: '2026-12-27T10:00:00Z', cursorId: 'rep-1' },
      };
    });
    adminService.resolveReport.mockResolvedValue(true);
    adminService.moderateContent.mockResolvedValue('removed_by_admin');

    renderWithProviders(<AdminReportsPage />);
    expect(await screen.findByText('Promotional spam link')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /load more reports/i }));
    expect(adminService.listReports).toHaveBeenNthCalledWith(2, {
      status: null,
      targetType: null,
      limit: 25,
      cursorCreatedAt: '2026-12-27T10:00:00Z',
      cursorId: 'rep-1',
    });

    await user.click(screen.getByRole('button', { name: /mark under review/i }));
    expect(adminService.resolveReport).toHaveBeenCalledWith({
      reportId: 'rep-1',
      status: 'under_review',
      resolutionAction: 'none',
      moderatorNotes: null,
    });

    await user.click(screen.getByRole('button', { name: /^resolve$/i }));
    const resolveDialog = await screen.findByRole('dialog');
    const actionSelect = within(resolveDialog).getByLabelText(/resolution action/i);
    const optionValues = Array.from(actionSelect.querySelectorAll('option')).map((o) => o.value);
    expect(optionValues).toEqual(['none']);
    await user.click(within(resolveDialog).getByRole('button', { name: /confirm resolve/i }));
    expect(adminService.resolveReport).toHaveBeenLastCalledWith({
      reportId: 'rep-1',
      status: 'resolved',
      resolutionAction: 'none',
      moderatorNotes: null,
    });

    await user.click(screen.getByRole('button', { name: /remove content/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText(/enter moderation reason/i), 'Confirmed spam');
    await user.click(within(dialog).getByRole('button', { name: /remove content/i }));

    expect(adminService.moderateContent).toHaveBeenCalledWith({
      targetType: 'post',
      targetId: 'post-99',
      action: 'remove',
      reason: 'Confirmed spam',
    });
  });

  it('renders read-only moderation logs, paginates with cursor, and sends valid filter enums', async () => {
    const user = userEvent.setup();
    adminService.listModerationLogs
      .mockResolvedValueOnce({
        items: [
          {
            id: 'log-1',
            action: 'suspend_user',
            target_type: 'user',
            target_id: 'user-2',
            admin_id: 'admin-1',
            admin_username: 'chief_admin',
            reason: 'Repeated spam',
            metadata: { previous_status: 'active', new_status: 'suspended' },
            created_at: '2026-12-27T12:00:00Z',
          },
        ],
        hasMore: true,
        nextCursor: { cursorCreatedAt: '2026-12-27T12:00:00Z', cursorId: 'log-1' },
      })
      .mockResolvedValue({
        items: [],
        hasMore: false,
        nextCursor: null,
      });

    renderWithProviders(<AdminLogsPage />);
    expect(await screen.findByText('Repeated spam')).toBeInTheDocument();
    expect(screen.getByText('@chief_admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete|edit/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /load more logs/i }));
    expect(adminService.listModerationLogs).toHaveBeenNthCalledWith(2, {
      action: null,
      targetType: null,
      limit: 30,
      cursorCreatedAt: '2026-12-27T12:00:00Z',
      cursorId: 'log-1',
    });

    await user.selectOptions(screen.getByLabelText(/filter logs by action/i), 'update_platform_setting');
    await user.selectOptions(screen.getByLabelText(/filter logs by target type/i), 'platform_setting');
    expect(adminService.listModerationLogs).toHaveBeenLastCalledWith({
      action: 'update_platform_setting',
      targetType: 'platform_setting',
      limit: 30,
      cursorCreatedAt: null,
      cursorId: null,
    });
  });

  it('validates platform setting ranges and submits updates with reason', async () => {
    const user = userEvent.setup();
    adminService.getEditablePlatformSettings.mockResolvedValue([
      { key: 'max_post_images', value: 5, updated_at: '2026-12-27T09:00:00Z' },
      { key: 'rate_limit_comments_per_min', value: 20, updated_at: '2026-12-27T09:00:00Z' },
    ]);
    adminService.updatePlatformSetting.mockResolvedValue({ key: 'max_post_images', value: 4 });

    renderWithProviders(<AdminSettingsPage />);
    const input = await screen.findByLabelText(/max images per post/i);
    await user.clear(input);
    await user.type(input, '10');

    const saveButtons = screen.getAllByRole('button', { name: /save/i });
    await user.click(saveButtons[0]);
    expect(await screen.findByText(/value must be between 1 and 5/i)).toBeInTheDocument();
    expect(adminService.updatePlatformSetting).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '4');
    await user.click(saveButtons[0]);

    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText(/enter moderation reason/i), 'Reduce carousel max');
    await user.click(within(dialog).getByRole('button', { name: /update setting/i }));

    expect(adminService.updatePlatformSetting).toHaveBeenCalledWith({
      key: 'max_post_images',
      value: 4,
      reason: 'Reduce carousel max',
    });
  });

  it('submits user-facing report via ReportModal', async () => {
    const user = userEvent.setup();
    adminService.submitReport.mockResolvedValue({ id: 'rep-new', status: 'pending' });

    renderWithProviders(
      <ReportModal
        open
        targetType="reel"
        targetId="reel-5"
        targetLabel="@creator's reel"
        onClose={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText(/reason/i), 'harassment');
    await user.type(screen.getByLabelText(/details/i), 'Abusive audio/text');
    await user.click(screen.getByRole('button', { name: /submit report/i }));

    expect(adminService.submitReport).toHaveBeenCalledWith({
      targetType: 'reel',
      targetId: 'reel-5',
      reason: 'harassment',
      details: 'Abusive audio/text',
    });
    expect(
      await screen.findByText(/thank you\. your report has been submitted for review\./i),
    ).toBeInTheDocument();
  });
});
