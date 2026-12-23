'use client';

import { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, CircleAlert, Clock, Lock, Users } from 'lucide-react';
import type { EventDetailsDto, FactDto } from '@/application/dto';
import { eventTypeLabel, termLabel } from '@/domain/catalogs';
import { formatMoscowDateTime, formatMoscowDateTimeLong } from '@/domain/datetime';
import { AppHeader } from './AppHeader';
import { WmsPanel } from './review/WmsPanel';
import { StreamCard } from './review/StreamCard';
import { EventStatusBadge } from './StatusBadge';

function factLabelMap(facts: FactDto[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const fact of facts) {
    map[fact.id] = fact.label;
  }
  return map;
}

/**
 * Карточка события: детальная информация по событию в режиме только для чтения.
 * Показывает то же, что шаг 2, но без правок, перегенерации и подтверждения.
 */
export function EventCardScreen({
  initial,
  templateSignature,
}: {
  initial: EventDetailsDto;
  templateSignature: string;
}) {
  const { event, snapshot, facts, streams, recipients } = initial;
  const status = event.status;
  const failure = event.failure;
  const includeSuppliers = event.termCode !== 'H2';
  const factLabels = useMemo(() => factLabelMap(facts), [facts]);
  const readOnly = status === 'confirmed' || status === 'cancelled';
  const showStreams = status !== 'draft' && status !== 'generating' && status !== 'error';
  const driverStream = streams.find((stream) => stream.audience === 'DRIVER') ?? null;
  const supplierStream = streams.find((stream) => stream.audience === 'SUPPLIER') ?? null;

  return (
    <>
      <AppHeader />
      <main id="main-content" className="container page">
        <div className="page-header">
          <div>
            <h1 className="page-title">Карточка события</h1>
            <p className="page-subtitle">
              Просмотр деталей: данные WMS, получатели и итоговые тексты сообщений. Режим только для чтения.
            </p>
          </div>
        </div>

        {readOnly ? (
          <div
            className={`alert ${status === 'confirmed' ? 'alert--success' : 'alert--warning'}`}
            role="status"
            style={{ marginBottom: 16 }}
          >
            {status === 'confirmed' ? <CheckCircle2 size={18} aria-hidden="true" /> : <Clock size={18} aria-hidden="true" />}
            <div>
              <div className="alert__title">
                {status === 'confirmed'
                  ? 'Событие подтверждено. Данные доступны только для просмотра.'
                  : 'Событие отменено. Данные доступны только для просмотра.'}
              </div>
              <div className="small">
                {status === 'confirmed' && event.confirmedAt
                  ? `Подтверждено: ${formatMoscowDateTimeLong(new Date(event.confirmedAt))}.`
                  : status === 'cancelled' && event.cancelledAt
                    ? `Отменено: ${formatMoscowDateTimeLong(new Date(event.cancelledAt))}.`
                    : ''}
              </div>
            </div>
          </div>
        ) : null}

        <section className="panel" aria-labelledby="event-context-title">
          <div className="panel__header">
            <h2 id="event-context-title" className="panel__title">
              Событие
            </h2>
            <EventStatusBadge status={status} />
          </div>
          <div className="context-grid">
            <div className="context-item">
              <div className="context-item__label">Объект</div>
              <div className="context-item__value">{event.objectName}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Тип события</div>
              <div className="context-item__value">{eventTypeLabel(event.eventType)}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Дата и время события</div>
              <div className="context-item__value">{formatMoscowDateTimeLong(new Date(event.eventAt))}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Срок устранения</div>
              <div className="context-item__value">{termLabel(event.termCode)}</div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Срок готовности</div>
              <div className="context-item__value">
                {event.termCode === 'OVER_48'
                  ? 'Точный срок сообщим дополнительно'
                  : event.deadlineAt
                    ? formatMoscowDateTimeLong(new Date(event.deadlineAt))
                    : '—'}
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Контакт для вопросов</div>
              <div className="context-item__value">
                {event.contactName}
                <div className="small text-secondary">{event.contactPhone}</div>
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Автор</div>
              <div className="context-item__value">
                {event.authorName}
                <div className="small text-secondary">{event.authorRole}</div>
              </div>
            </div>
            <div className="context-item">
              <div className="context-item__label">Создано</div>
              <div className="context-item__value">{formatMoscowDateTimeLong(new Date(event.createdAt))}</div>
            </div>
          </div>
          <div className="context-description">{event.description}</div>
        </section>

        {status === 'draft' || status === 'generating' ? (
          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="pending-title">
            <h2 id="pending-title" className="section-title">
              {status === 'generating' ? 'Идёт генерация черновиков' : 'Черновики ещё не сформированы'}
            </h2>
            <p className="muted" style={{ marginBottom: 0 }}>
              {status === 'generating'
                ? 'Данные WMS и черновики сообщений появятся здесь после завершения генерации.'
                : 'Событие сохранено как черновик: данные WMS и черновики сообщений ещё не сформированы.'}
            </p>
          </section>
        ) : null}

        {status === 'error' ? (
          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="error-title">
            <div className="alert alert--danger" role="alert">
              <CircleAlert size={20} aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <h2 id="error-title" className="alert__title">
                  {failure?.stage === 'wms'
                    ? 'Демо-WMS недоступна: черновики не сформированы'
                    : 'Ошибка генерации черновиков'}
                </h2>
                <p style={{ marginTop: 4 }}>
                  {failure?.message ?? 'Не удалось подготовить черновики сообщений.'}
                </p>
                {failure ? (
                  <p className="small" style={{ marginTop: 4 }}>
                    Время попытки: {formatMoscowDateTime(new Date(failure.at))} (МСК). Код: {failure.code}.
                  </p>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}

        {showStreams ? (
          <>
            <WmsPanel snapshot={snapshot} includeSuppliers={includeSuppliers} />

            {streams.length === 0 ? (
              <div className="alert alert--warning" style={{ marginTop: 16 }} role="status">
                <AlertTriangle size={18} aria-hidden="true" />
                <span>Потоки сообщений не сформированы.</span>
              </div>
            ) : (
              <div className="review-grid">
                {driverStream ? (
                  <StreamCard
                    key={driverStream.id}
                    stream={driverStream}
                    facts={facts}
                    factLabels={factLabels}
                    recipients={recipients}
                    templateSignature={templateSignature}
                    mode="view"
                  />
                ) : (
                  <article className="stream-card stream-card--driver">
                    <div className="alert alert--danger" role="alert">
                      <AlertTriangle size={18} aria-hidden="true" />
                      <span>Поток «Водители — SMS» не сформирован.</span>
                    </div>
                  </article>
                )}
                {includeSuppliers ? (
                  supplierStream ? (
                    <StreamCard
                      key={supplierStream.id}
                      stream={supplierStream}
                      facts={facts}
                      factLabels={factLabels}
                      recipients={recipients}
                      templateSignature={templateSignature}
                      mode="view"
                    />
                  ) : (
                    <article className="stream-card stream-card--supplier">
                      <div className="alert alert--danger" role="alert">
                        <AlertTriangle size={18} aria-hidden="true" />
                        <span>Поток «Поставщики — Email» не сформирован.</span>
                      </div>
                    </article>
                  )
                ) : (
                  <aside className="panel panel--subtle" aria-label="Поток поставщиков">
                    <div className="panel__header">
                      <h2 className="panel__title">
                        <Users size={18} aria-hidden="true" />
                        Поставщики — Email
                      </h2>
                      <span className="badge badge--neutral">Не формируется</span>
                    </div>
                    <div className="alert alert--info">
                      <Lock size={18} aria-hidden="true" />
                      <span>Поставщикам рассылка не предусмотрена для этого срока.</span>
                    </div>
                    <p className="small muted" style={{ marginTop: 10 }}>
                      Для срока «До 2 часов» поток поставщиков не создаётся: письма и получатели-поставщики отсутствуют.
                    </p>
                  </aside>
                )}
              </div>
            )}
          </>
        ) : null}
      </main>
    </>
  );
}
