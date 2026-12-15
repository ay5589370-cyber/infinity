export function PlaceholderPage({
  title,
  badge = 'Phase 1 Shell',
  description,
  children,
}) {
  return (
    <section className="px-4 py-6">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
            {title}
          </h1>
          <span className="rounded-full bg-[var(--accent-primary)]/15 px-3 py-1 text-xs font-medium text-[var(--accent-primary)]">
            {badge}
          </span>
        </div>
        {description && (
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            {description}
          </p>
        )}
        {children && <div className="mt-4">{children}</div>}
      </div>
    </section>
  );
}
