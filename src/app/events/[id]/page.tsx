import Link from 'next/link';
import { SearchX } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { EventCardScreen } from '@/components/EventCardScreen';
import { AppError } from '@/application/errors';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';

export default async function EventCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const runtime = getRuntime();
  let details: ReturnType<typeof runtime.service.getEventDetails>;
  try {
    details = runtime.service.getEventDetails(id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      return (
        <>
          <AppHeader />
          <main id="main-content" className="container page">
            <div className="panel state-page">
              <span className="empty-state__icon" aria-hidden="true">
                <SearchX size={26} />
              </span>
              <p className="state-page__code">Событие не найдено</p>
              <h1 className="page-title">Событие не найдено</h1>
              <p className="muted">Возможно, событие было удалено или ссылка содержит неверный идентификатор.</p>
              <Link className="btn btn--primary" href="/events">
                К списку событий
              </Link>
            </div>
          </main>
        </>
      );
    }
    throw error;
  }
  return <EventCardScreen initial={details} templateSignature={runtime.deps.templateConfig.signature} />;
}
