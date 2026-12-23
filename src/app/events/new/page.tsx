import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SearchX } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { NewEventForm, type StepOneInitial } from '@/components/NewEventForm';
import { DEFAULT_CONTACT } from '@/domain/catalogs';
import {
  formatMoscowInputValue,
  formatMoscowTime,
  moscowDateInputValue,
  moscowTimeInputValue,
} from '@/domain/datetime';
import { canEditStep1 } from '@/domain/status';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

export default async function NewEventPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const eventId = first(params.eventId).trim();
  const now = new Date();
  const defaultDate = moscowDateInputValue(now);
  const defaultTime = formatMoscowTime(now);
  const exactDefault = formatMoscowInputValue(new Date(now.getTime() + 2 * 60 * 60 * 1000));
  const [exactDefaultDate, exactDefaultTime] = exactDefault.split('T');

  let initial: StepOneInitial = {
    eventType: '',
    eventDate: defaultDate,
    eventTime: defaultTime,
    termCode: 'H4',
    exactDate: exactDefaultDate ?? defaultDate,
    exactTime: exactDefaultTime ?? defaultTime,
    contactName: DEFAULT_CONTACT.name,
    contactPhone: DEFAULT_CONTACT.phone,
    description: '',
  };
  let version: number | null = null;

  if (eventId) {
    let details: ReturnType<ReturnType<typeof getRuntime>['service']['getEventDetails']> | null = null;
    try {
      details = getRuntime().service.getEventDetails(eventId);
    } catch {
      details = null;
    }
    if (!details) {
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
              <p className="muted">Возможно, ссылка устарела или событие было удалено.</p>
              <Link className="btn btn--primary" href="/events">
                К списку событий
              </Link>
            </div>
          </main>
        </>
      );
    }
    const event = details.event;
    if (!canEditStep1(event.status)) {
      redirect(`/events/${encodeURIComponent(event.id)}/review`);
    }
    const eventAt = new Date(event.eventAt);
    const exact = event.exactDeadlineAt ? new Date(event.exactDeadlineAt) : null;
    initial = {
      eventType: event.eventType,
      eventDate: moscowDateInputValue(eventAt),
      eventTime: moscowTimeInputValue(eventAt),
      termCode: event.termCode,
      exactDate: exact ? moscowDateInputValue(exact) : exactDefaultDate ?? defaultDate,
      exactTime: exact ? moscowTimeInputValue(exact) : exactDefaultTime ?? defaultTime,
      contactName: event.contactName,
      contactPhone: event.contactPhone,
      description: event.description,
    };
    version = event.version;
  }

  return <NewEventForm eventId={eventId || null} version={version} initial={initial} />;
}
