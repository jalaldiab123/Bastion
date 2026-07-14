'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Icon, type IconName } from '@bastion/ui';

export type NavigationItem = Readonly<{
  href: string;
  icon: IconName;
  label: string;
}>;

export type NavigationGroup = Readonly<{
  items: readonly NavigationItem[];
  label: string;
}>;

function isCurrent(pathname: string, href: string): boolean {
  if (href === '/app') return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppNavigation({ groups }: Readonly<{ groups: readonly NavigationGroup[] }>) {
  const pathname = usePathname();
  return (
    <nav aria-label="Control plane" className="app-navigation">
      {groups.map((group) => (
        <div className="app-navigation__group" key={group.label}>
          <p>{group.label}</p>
          {group.items.map((item) => (
            <Link
              aria-current={isCurrent(pathname, item.href) ? 'page' : undefined}
              className={isCurrent(pathname, item.href) ? 'is-current' : undefined}
              href={item.href}
              key={item.href}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
