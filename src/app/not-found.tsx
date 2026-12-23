import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';

export default function NotFound() {
  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page">
        <div className="panel state-page">
          <span className="empty-state__icon" aria-hidden="true">
            <SearchX size={26} />
          </span>
          <p className="state-page__code">Страница не найдена</p>
          <h1 className="page-title">Такой страницы нет</h1>
          <p className="muted">Проверьте адрес или вернитесь к списку событий.</p>
          <Link className="btn btn--primary" href="/events">
            К списку событий
          </Link>
        </div>
      </main>
    </>
  );
}
