'use client';

import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CalendarClock, Plus, RotateCcw, SearchX } from 'lucide-react';
import {
  EVENT_STATUS_LABELS,
  EVENT_TYPES,
  OBJECT_NAME,
  eventTypeLabel,
  termLabel,
  type EventStatus,
  type EventTypeCode,
  type TermCode,
} from '@/domain/catalogs';
import { formatMoscowDateTime } from '@/domain/datetime';
import type { EventSummaryDto } from '@/application/dto';
import { EventStatusBadge } from './StatusBadge';
import { Toast } from './Toast';

export interface EventsFilterValues {
  period: string;
  from: string;
  to: string;
  status: string;
  type: string;
}

export interface EventsScreenProps {
  events: EventSummaryDto[];
  filters: EventsFilterValues;
  totalAllEvents: number;
}

const PERIOD_OPTIONS = [
  { value: 'all', label: 'За всё время' },
  { value: 'today', label: 'Сегодня' },
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
  { value: 'custom', label: 'Произвольный период' },
] as const;

const STATUS_VALUES: EventStatus[] = ['draft', 'generating', 'on_review', 'blocked', 'error', 'confirmed', 'cancelled'];

export function isFiltersActive(filters: EventsFilterValues): boolean {
  return Boolean(
    (filters.period && filters.period !== 'all') ||
      filters.from ||
      filters.to ||
      (filters.status && filters.status !== 'all') ||
      (filters.type && filters.type !== 'all'),
  );
}

export function formatRecipients(summary: EventSummaryDto['recipientSummary']): string {
  if (!summary) return '—';
  if (summary.includeSuppliers) {
    return `Водители: ${summary.drivers} · Поставщики: ${summary.suppliers ?? 0}`;
  }
  return `Водители: ${summary.drivers}`;
}

export function EventsScreen({ events, filters, totalAllEvents }: EventsScreenProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [toast, setToast] = useState<string | null>(null);
  const active = isFiltersActive(filters);

  useEffect(() => {
    // Читаем тост после монтирования (данные приходят из sessionStorage после редиректа).
    const timer = setTimeout(() => {
      try {
        const stored = sessionStorage.getItem('lp-toast');
        if (stored) {
          sessionStorage.removeItem('lp-toast');
          setToast(stored);
        }
      } catch {
        // sessionStorage недоступен — пропускаем
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const navigate = useCallback(
    (next: EventsFilterValues) => {
      const params = new URLSearchParams();
      if (next.period && next.period !== 'all') params.set('period', next.period);
      if (next.period === 'custom') {
        if (next.from) params.set('from', next.from);
        if (next.to) params.set('to', next.to);
      }
      if (next.status && next.status !== 'all') params.set('status', next.status);
      if (next.type && next.type !== 'all') params.set('type', next.type);
      const qs = params.toString();
      startTransition(() => {
        router.push(qs ? `/events?${qs}` : '/events', { scroll: false });
      });
    },
    [router],
  );

  const resetFilters = useCallback(() => {
    router.push('/events', { scroll: false });
  }, [router]);

  const update = (patch: Partial<EventsFilterValues>) => {
    const next: EventsFilterValues = { ...filters, ...patch };
    if (patch.period && patch.period !== 'custom') {
      next.from = '';
      next.to = '';
    }
    navigate(next);
  };

  const emptyTitle = active ? 'Ничего не найдено' : 'Событий пока нет';
  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (filters.status !== 'all') parts.push(`статус: ${EVENT_STATUS_LABELS[filters.status as EventStatus] ?? filters.status}`);
    if (filters.type !== 'all') parts.push(`тип: ${eventTypeLabel(filters.type as EventTypeCode)}`);
    if (filters.period !== 'all') {
      const periodLabel = PERIOD_OPTIONS.find((p) => p.value === filters.period)?.label ?? filters.period;
      parts.push(`период: ${periodLabel}`);
    }
    return parts.join(' · ');
  }, [filters]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">События</h1>
          <p className="page-subtitle">
            Оповещения по объекту «{OBJECT_NAME}»: создайте событие, проверьте черновики и подтвердите отправку.
          </p>
        </div>
        <Link href="/events/new" className="btn btn--primary">
          <Plus size={18} aria-hidden="true" />
          Создать оповещение
        </Link>
      </div>

      <form className="filters" role="search" aria-label="Фильтры событий" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label className="field__label" htmlFor="filter-period">
            Период
          </label>
          <select
            id="filter-period"
            className="select"
            value={filters.period}
            onChange={(e) => update({ period: e.target.value })}
          >
            {PERIOD_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {filters.period === 'custom' ? (
          <>
            <div className="field">
              <label className="field__label" htmlFor="filter-from">
                С даты
              </label>
              <input
                id="filter-from"
                type="date"
                className="input"
                value={filters.from}
                onChange={(e) => update({ from: e.target.value })}
              />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="filter-to">
                По дату
              </label>
              <input
                id="filter-to"
                type="date"
                className="input"
                value={filters.to}
                onChange={(e) => update({ to: e.target.value })}
              />
            </div>
          </>
        ) : null}

        <div className="field">
          <label className="field__label" htmlFor="filter-status">
            Статус
          </label>
          <select
            id="filter-status"
            className="select"
            value={filters.status}
            onChange={(e) => update({ status: e.target.value })}
          >
            <option value="all">Все статусы</option>
            {STATUS_VALUES.map((status) => (
              <option key={status} value={status}>
                {EVENT_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field__label" htmlFor="filter-type">
            Тип события
          </label>
          <select
            id="filter-type"
            className="select"
            value={filters.type}
            onChange={(e) => update({ type: e.target.value })}
          >
            <option value="all">Все типы</option>
            {EVENT_TYPES.map((type) => (
              <option key={type.code} value={type.code}>
                {type.name}
              </option>
            ))}
          </select>
        </div>

        <div className="filters__actions">
          <button type="button" className="btn btn--secondary" onClick={resetFilters} disabled={!active && !isPending}>
            <RotateCcw size={16} aria-hidden="true" />
            Сбросить фильтры
          </button>
        </div>
      </form>

      <p className="small muted" aria-live="polite" style={{ marginBottom: 10 }}>
        {isPending
          ? 'Обновляем список…'
          : active
            ? `Найдено событий: ${events.length}${filterSummary ? ` (${filterSummary})` : ''}`
            : `Всего событий: ${events.length}`}
      </p>

      <section className="events-panel" aria-label="Список событий" aria-busy={isPending}>
        {isPending ? (
          <EventsSkeleton />
        ) : events.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon" aria-hidden="true">
              {active ? <SearchX size={26} /> : <CalendarClock size={26} />}
            </span>
            <p className="empty-state__title">{emptyTitle}</p>
            {active ? (
              <>
                <p className="muted">По выбранным фильтрам событий нет. Попробуйте изменить условия поиска.</p>
                <button type="button" className="btn btn--secondary" onClick={resetFilters}>
                  Сбросить фильтры
                </button>
              </>
            ) : (
              <>
                <p className="muted">
                  {totalAllEvents === 0
                    ? 'Создайте первое оповещение — LogPulse поможет подготовить черновики для водителей и поставщиков.'
                    : 'В списке пока нет событий.'}
                </p>
                <Link href="/events/new" className="btn btn--primary">
                  <Plus size={18} aria-hidden="true" />
                  Создать оповещение
                </Link>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="events-table">
                <thead>
                  <tr>
                    <th scope="col">Дата и время (МСК)</th>
                    <th scope="col">Объект</th>
                    <th scope="col">Тип</th>
                    <th scope="col">Описание</th>
                    <th scope="col">Статус</th>
                    <th scope="col">Получатели</th>
                    <th scope="col">Автор</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id} className="event-row">
                      <td className="cell-datetime">{formatMoscowDateTime(new Date(event.eventAt))}</td>
                      <td>{event.objectName}</td>
                      <td className="cell-type">
                        <Link href={`/events/${event.id}`} className="row-link">
                          {eventTypeLabel(event.eventType)}
                        </Link>
                      </td>
                      <td className="cell-description">{event.description}</td>
                      <td>
                        <EventStatusBadge status={event.status} />
                      </td>
                      <td className="cell-recipients">{formatRecipients(event.recipientSummary)}</td>
                      <td>{event.authorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="events-cards">
              {events.map((event) => (
                <Link
                  key={event.id}
                  href={`/events/${event.id}`}
                  className="event-card-link"
                >
                  <article className="event-card">
                    <div className="event-card__top">
                      <div>
                        <p className="small muted">{formatMoscowDateTime(new Date(event.eventAt))} (МСК)</p>
                        <h2 className="event-card__title">{eventTypeLabel(event.eventType)}</h2>
                      </div>
                      <EventStatusBadge status={event.status} />
                    </div>
                    <dl className="event-card__grid">
                      <dt>Объект</dt>
                      <dd>{event.objectName}</dd>
                      <dt>Срок</dt>
                      <dd>{termLabel(event.termCode as TermCode)}</dd>
                      <dt>Описание</dt>
                      <dd>{event.description}</dd>
                      <dt>Получатели</dt>
                      <dd>{formatRecipients(event.recipientSummary)}</dd>
                      <dt>Автор</dt>
                      <dd>{event.authorName}</dd>
                    </dl>
                  </article>
                </Link>
              ))}
            </div>
          </>
        )}
      </section>

      <Toast message={toast} onClose={() => setToast(null)} />
    </>
  );
}

export function EventsSkeleton() {
  return (
    <div aria-label="Загрузка списка событий" role="status">
      {[0, 1, 2, 3].map((row) => (
        <div className="skeleton-row" key={row}>
          <span className="skeleton" style={{ width: '14%', height: 18 }} />
          <span className="skeleton" style={{ width: '12%', height: 18 }} />
          <span className="skeleton" style={{ width: '18%', height: 18 }} />
          <span className="skeleton" style={{ width: '22%', height: 18 }} />
          <span className="skeleton" style={{ width: '10%', height: 24 }} />
          <span className="skeleton" style={{ width: '12%', height: 18 }} />
        </div>
      ))}
    </div>
  );
}
