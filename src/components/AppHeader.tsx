import Link from 'next/link';
import { Activity, UserRound, Warehouse } from 'lucide-react';
import { DEMO_USER, OBJECT_NAME } from '@/domain/catalogs';
import { ThemeToggle } from './ThemeToggle';

export function AppHeader() {
  return (
    <header className="app-header">
      <div className="container app-header__inner">
        <Link href="/events" className="brand" aria-label="LogPulse — к списку событий">
          <span className="brand__mark" aria-hidden="true">
            <Activity size={20} />
          </span>
          <span>LogPulse</span>
        </Link>
        <span className="app-header__object">
          <Warehouse size={16} aria-hidden="true" />
          {OBJECT_NAME}
        </span>
        <span className="app-header__spacer" />
        <div className="app-header__user">
          <span className="app-header__user-icon" aria-hidden="true">
            <UserRound size={18} />
          </span>
          <span className="app-header__user-text">
            <span className="app-header__user-name">{DEMO_USER.name}</span>
            <span className="app-header__user-role">{DEMO_USER.role}</span>
          </span>
        </div>
        <ThemeToggle />
      </div>
    </header>
  );
}
