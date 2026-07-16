import type { ReactNode, SVGProps } from 'react';

export type StatusTone = 'danger' | 'info' | 'neutral' | 'pending' | 'success';

const STATUS_TONES: Readonly<Record<string, StatusTone>> = {
  active: 'success',
  allow: 'success',
  approved: 'success',
  published: 'success',
  archived: 'neutral',
  disabled: 'danger',
  deny: 'danger',
  inactive: 'neutral',
  rejected: 'danger',
  revoked: 'danger',
  approval_required: 'pending',
  draft: 'info',
  expired: 'neutral',
  pending: 'pending',
  started: 'info',
  succeeded: 'success',
  failed: 'danger',
  denied: 'danger',
  allowed_not_started: 'success',
  allow_start_window_expired: 'neutral',
  awaiting_approval: 'pending',
  approval_rejected: 'danger',
  approval_expired: 'neutral',
  approved_not_started: 'success',
  approval_start_window_expired: 'neutral',
  open: 'danger',
  investigating: 'pending',
  resolved: 'success',
  low: 'info',
  medium: 'pending',
  high: 'danger',
  critical: 'danger',
  unavailable: 'neutral',
};

function humanizeStatus(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/gu, (character) => character.toUpperCase());
}

export function BastionMark({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      className={className === undefined ? 'bastion-mark' : className}
      viewBox="0 0 40 40"
    >
      <path d="M20 2.75 34 8v11.1c0 8.25-5.36 14.36-14 18.15C11.36 33.46 6 27.35 6 19.1V8l14-5.25Z" />
      <path d="M13.25 12.25h13.5v5.5H17v9.5h9.75v-4.5H21.5" className="bastion-mark-core" />
    </svg>
  );
}

export function BastionWordmark({ compact = false }: Readonly<{ compact?: boolean }>) {
  return (
    <span className="bastion-wordmark">
      <BastionMark />
      {compact ? null : <span>Bastion</span>}
    </span>
  );
}

export function StatusBadge({
  children,
  status,
  tone,
}: Readonly<{
  children?: ReactNode;
  status: string;
  tone?: StatusTone;
}>) {
  const resolvedTone = tone ?? STATUS_TONES[status] ?? 'neutral';
  return (
    <span className={`status-badge status-badge--${resolvedTone}`}>
      <span aria-hidden="true" className="status-badge__dot" />
      {children ?? humanizeStatus(status)}
    </span>
  );
}

export function PageHeader({
  actions,
  description,
  eyebrow,
  title,
}: Readonly<{
  actions?: ReactNode;
  description?: ReactNode;
  eyebrow: string;
  title: ReactNode;
}>) {
  return (
    <header className="page-header">
      <div className="page-header__copy">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {description === undefined ? null : (
          <div className="page-header__description">{description}</div>
        )}
      </div>
      {actions === undefined ? null : <div className="page-header__actions">{actions}</div>}
    </header>
  );
}

export function EmptyState({ children, title }: Readonly<{ children?: ReactNode; title: string }>) {
  return (
    <div className="empty-state">
      <span aria-hidden="true" className="empty-state__icon">
        <Icon name="layers" />
      </span>
      <h2>{title}</h2>
      {children === undefined ? null : <div>{children}</div>}
    </div>
  );
}

export function MetricCard({
  detail,
  label,
  value,
}: Readonly<{ detail?: string; label: string; value: number | string }>) {
  return (
    <article className="metric-card">
      <p>{label}</p>
      <strong>{value}</strong>
      {detail === undefined ? null : <span>{detail}</span>}
    </article>
  );
}

export type IconName =
  | 'activity'
  | 'agents'
  | 'approvals'
  | 'arrow'
  | 'check'
  | 'chevron'
  | 'decisions'
  | 'environments'
  | 'executions'
  | 'history'
  | 'incidents'
  | 'layers'
  | 'lock'
  | 'members'
  | 'menu'
  | 'overview'
  | 'observability'
  | 'policies'
  | 'pulse'
  | 'shield';

const ICON_PATHS: Readonly<Record<IconName, ReactNode>> = {
  activity: <path d="M4 12h3l2-6 4 12 2-6h5" />,
  agents: (
    <>
      <circle cx="12" cy="8" r="3" />
      <path d="M5 20v-2a7 7 0 0 1 14 0v2M3 8h2m14 0h2" />
    </>
  ),
  approvals: (
    <>
      <path d="M6 3h9l3 3v15H6z" />
      <path d="M9 12l2 2 4-4M15 3v4h4" />
    </>
  ),
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  check: <path d="m5 12 4 4L19 6" />,
  chevron: <path d="m8 10 4 4 4-4" />,
  decisions: (
    <>
      <path d="M4 5h16v14H4z" />
      <path d="M8 9h8m-8 4h5" />
    </>
  ),
  environments: (
    <>
      <path d="M4 18h16M6 18V8l6-4 6 4v10" />
      <path d="M10 18v-5h4v5" />
    </>
  ),
  executions: (
    <>
      <path d="M5 4h14v16H5z" />
      <path d="m9 9 3 3-3 3m5 0h2" />
    </>
  ),
  history: (
    <>
      <path d="M12 8v5l3 2" />
      <path d="M4.9 6.2A9 9 0 1 1 3 12" />
      <path d="M3 4v5h5" />
    </>
  ),
  incidents: (
    <>
      <path d="M12 3 2.8 20h18.4L12 3Z" />
      <path d="M12 9v4m0 3h.01" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </>
  ),
  members: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  observability: (
    <>
      <path d="M4 19V9m5 10V5m5 14v-7m5 7V3" />
      <path d="M3 19h18" />
    </>
  ),
  policies: (
    <>
      <path d="M6 3h12v18H6z" />
      <path d="M9 8h6m-6 4h6m-6 4h4" />
    </>
  ),
  pulse: <path d="M3 12h4l2.3-6 4.2 12 2.1-6H21" />,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />,
};

export function Icon({ name, ...props }: Readonly<{ name: IconName } & SVGProps<SVGSVGElement>>) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="20"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
      width="20"
      {...props}
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
