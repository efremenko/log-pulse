import { AppHeader } from '@/components/AppHeader';
import { EventsScreen, isFiltersActive, type EventsFilterValues } from '@/components/EventsScreen';
import { EVENT_STATUS_LABELS, isEventTypeCode, type EventStatus } from '@/domain/catalogs';
import { getRuntime } from '@/infrastructure/container';

export const dynamic = 'force-dynamic';

const PERIODS = ['all', 'today', '7d', '30d', 'custom'];

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function sanitizeFilters(searchParams: Record<string, string | string[] | undefined>): EventsFilterValues {
  const periodRaw = first(searchParams.period) || 'all';
  const period = PERIODS.includes(periodRaw) ? periodRaw : 'all';
  const statusRaw = first(searchParams.status);
  const status = statusRaw && statusRaw in EVENT_STATUS_LABELS ? (statusRaw as EventStatus) : 'all';
  const typeRaw = first(searchParams.type);
  const type = typeRaw && isEventTypeCode(typeRaw) ? typeRaw : 'all';
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  const fromRaw = first(searchParams.from);
  const toRaw = first(searchParams.to);
  return {
    period,
    from: period === 'custom' && dateRe.test(fromRaw) ? fromRaw : '',
    to: period === 'custom' && dateRe.test(toRaw) ? toRaw : '',
    status,
    type,
  };
}

export default async function EventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rawParams = await searchParams;
  const filters = sanitizeFilters(rawParams);
  const runtime = getRuntime();
  let events: ReturnType<typeof runtime.service.listEvents> = [];
  let loadError: string | null = null;
  try {
    events = runtime.service.listEvents({
      period: filters.period,
      from: filters.from || undefined,
      to: filters.to || undefined,
      status: filters.status,
      type: filters.type,
    });
  } catch {
    // Некорректные параметры URL не должны ронять страницу: показываем пустой результат.
    events = [];
    loadError = 'Не удалось применить фильтры. Сбросьте фильтры и попробуйте снова.';
  }
  let totalAllEvents = 0;
  try {
    totalAllEvents = isFiltersActive(filters) ? runtime.service.listEvents({}).length : events.length;
  } catch {
    totalAllEvents = 0;
  }

  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page">
        {loadError ? (
          <div className="alert alert--danger" role="alert" style={{ marginBottom: 12 }}>
            {loadError}
          </div>
        ) : null}
        <EventsScreen events={events} filters={filters} totalAllEvents={totalAllEvents} />
      </main>
    </>
  );
}
