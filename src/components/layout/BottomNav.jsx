import { NavLink } from 'react-router-dom';
import { Clapperboard, Home, MessageCircle, PlusSquare, User } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';

export function BottomNav({ onOpenCreate, isMediaSurface = false }) {
  const linkClass = ({ isActive }) =>
    `flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 transition-colors ${
      isActive
        ? 'text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
    }`;

  return (
    <nav
      aria-label="Primary mobile navigation"
      className={`bottom-nav-height safe-bottom fixed inset-x-0 bottom-0 z-40 flex items-center justify-around border-t md:hidden ${
        isMediaSurface
          ? 'border-white/15 bg-black/90 text-white backdrop-blur-md'
          : 'border-[var(--border-subtle)] bg-[var(--bg-primary)]/95 backdrop-blur-md'
      }`}
    >
      <NavLink to={ROUTES.HOME} end className={linkClass} aria-label="Home">
        <Home className="h-6 w-6" aria-hidden="true" />
        <span className="text-[10px] font-medium">Home</span>
      </NavLink>

      <NavLink to={ROUTES.REELS} className={linkClass} aria-label="Reels">
        <Clapperboard className="h-6 w-6" aria-hidden="true" />
        <span className="text-[10px] font-medium">Reels</span>
      </NavLink>

      <button
        type="button"
        onClick={onOpenCreate}
        aria-label="Create content"
        className="flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[var(--accent-primary)] transition-colors hover:text-[var(--accent-hover)]"
      >
        <PlusSquare className="h-6 w-6" aria-hidden="true" />
        <span className="text-[10px] font-medium">Create</span>
      </button>

      <NavLink to={ROUTES.MESSAGES} className={linkClass} aria-label="Messages">
        <MessageCircle className="h-6 w-6" aria-hidden="true" />
        <span className="text-[10px] font-medium">Messages</span>
      </NavLink>

      <NavLink to={ROUTES.PROFILE} className={linkClass} aria-label="Profile">
        <User className="h-6 w-6" aria-hidden="true" />
        <span className="text-[10px] font-medium">Profile</span>
      </NavLink>
    </nav>
  );
}
