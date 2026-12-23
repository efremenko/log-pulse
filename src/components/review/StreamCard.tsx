'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  CircleCheck,
  Mail,
  MessageSquare,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import type { FactDto, RecipientDto, StreamDto } from '@/application/dto';
import { STREAM_TITLES } from '@/domain/catalogs';
import { countCodePoints, emptyDoc, renderDoc, type EditorDoc } from '@/domain/editor';
import { FALLBACK_REASON_TEXT, type FallbackReason } from '@/domain/messages';
import { ProtectedEditor, type ProtectedEditorHandle } from '../ProtectedEditor';
import { RecipientStatusBadge, StreamStatusBadge } from '../StatusBadge';
import { FactsPanel } from './FactsPanel';

export type StreamCardSaveState = 'saving' | 'saved' | 'error';

export interface StreamCardProps {
  stream: StreamDto;
  facts: FactDto[];
  factLabels: Record<string, string>;
  recipients: RecipientDto[];
  templateSignature: string;
  /** edit — шаг 2 (редактирование, перегенерация); view — карточка события (только чтение). */
  mode: 'edit' | 'view';
  editable?: boolean;
  saveState?: StreamCardSaveState;
  isRegenerating?: boolean;
  regenerateDisabled?: boolean;
  regenerateTitle?: string;
  onRegenerate?: () => void;
  onChangeBody?: (doc: EditorDoc) => void;
  onChangeSubject?: (doc: EditorDoc) => void;
  onInsertFact?: (factId: string) => void;
  registerBodyEditor?: (handle: ProtectedEditorHandle | null) => void;
  onFocusSubject?: () => void;
  onFocusBody?: () => void;
}

function linkedText(linked: Array<{ kind: 'supply' | 'order'; number: string }>): string | null {
  if (linked.length === 0) return null;
  const supplies = linked.filter((item) => item.kind === 'supply').map((item) => item.number);
  const orders = linked.filter((item) => item.kind === 'order').map((item) => item.number);
  const parts: string[] = [];
  if (supplies.length) parts.push(`Поставки: ${supplies.join(', ')}`);
  if (orders.length) parts.push(`Заказы: ${orders.join(', ')}`);
  return parts.join(' · ');
}

/** Карточка одного потока (SMS водителям или Email поставщикам). */
export function StreamCard({
  stream,
  facts,
  factLabels,
  recipients: allRecipients,
  templateSignature,
  mode,
  editable = false,
  saveState,
  isRegenerating = false,
  regenerateDisabled = false,
  regenerateTitle,
  onRegenerate,
  onChangeBody,
  onChangeSubject,
  onInsertFact,
  registerBodyEditor,
  onFocusSubject,
  onFocusBody,
}: StreamCardProps) {
  const [emailPreviewRecipientId, setEmailPreviewRecipientId] = useState<string | null>(null);
  const isView = mode === 'view';
  const isDriver = stream.audience === 'DRIVER';
  const recipients = allRecipients.filter((recipient) => recipient.streamId === stream.id);
  const issues = stream.validation.issues;
  const relevantFactKeys = new Set(
    facts
      .filter((fact) => fact.requiredFor.includes(stream.audience) || fact.optionalFor.includes(stream.audience))
      .map((fact) => fact.key),
  );
  // Ошибки по фактам тела показываются у самих фактов; в нижнем блоке остаются общие проверки и тема.
  const generalIssues = issues.filter(
    (issue) => !(issue.scope !== 'subject' && issue.factKey && relevantFactKeys.has(issue.factKey)),
  );
  const previewRecipient =
    recipients.find((recipient) => recipient.id === emailPreviewRecipientId) ?? recipients[0] ?? null;
  const noRecipients = recipients.length === 0;
  const hasBlocking = issues.length > 0 || noRecipients || stream.status === 'error';
  const factValues = new Map(facts.map((fact) => [fact.id, fact.value]));
  const valueOf = (id: string) => factValues.get(id);
  const smsText = isDriver ? renderDoc(stream.bodyDoc, valueOf) : '';
  const smsCount = isDriver ? countCodePoints(smsText) : 0;
  const smsTone: 'ok' | 'warning' | 'blocked' =
    smsCount === 0 || smsCount > 320 ? 'blocked' : smsCount <= 160 ? 'ok' : 'warning';
  const fallbackText = stream.fallbackReason
    ? FALLBACK_REASON_TEXT[stream.fallbackReason as FallbackReason] ?? stream.fallbackReason
    : null;
  const readOnlySubject = renderDoc(stream.subjectDoc ?? emptyDoc(), valueOf);
  const readOnlyBody = renderDoc(stream.bodyDoc, valueOf);

  return (
    <article
      className={`stream-card stream-card--${isDriver ? 'driver' : 'supplier'}${stream.status === 'blocked' ? ' stream-card--blocked' : ''}`}
      aria-labelledby={`stream-title-${stream.id}`}
      data-testid={`stream-${stream.audience}`}
    >
      <div className="stream-card__header">
        <h2 id={`stream-title-${stream.id}`} className={`stream-card__title stream-card__title--${isDriver ? 'driver' : 'supplier'}`}>
          {isDriver ? <MessageSquare size={20} aria-hidden="true" /> : <Mail size={20} aria-hidden="true" />}
          {STREAM_TITLES[stream.audience]}
        </h2>
        <div className="row">
          {stream.edited ? <span className="badge badge--neutral">Есть правки</span> : null}
          <StreamStatusBadge status={stream.status} />
        </div>
      </div>

      {stream.fallbackReason ? (
        <div className="alert alert--warning" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <div className="alert__title">Сгенерировано по шаблону</div>
            <div className="small">
              Причина: {fallbackText}.{isView ? '' : ' Проверьте текст перед подтверждением.'}
            </div>
          </div>
        </div>
      ) : null}

      {stream.errorMessage ? (
        <div className="stream-error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          {stream.errorMessage}
        </div>
      ) : null}

      <div className="stream-section">
        <h3 className="stream-section__label">Получатели · {recipients.length}</h3>
        {noRecipients ? (
          <div className="alert alert--danger" role="alert">
            <AlertTriangle size={18} aria-hidden="true" />
            <span>Получатели не найдены: подтверждение потока недоступно.</span>
          </div>
        ) : (
          <>
            <ul className="recipient-list">
              {recipients.map((recipient) => {
                const linked = linkedText(recipient.linked);
                return (
                  <li key={recipient.id} className="recipient">
                    <div className="recipient__main">
                      <div className="recipient__name">{recipient.name}</div>
                      <div className="recipient__contact">{recipient.contact}</div>
                      {linked ? <div className="recipient__linked">{linked}</div> : null}
                      {recipient.status === 'BLOCKED' && recipient.blockReasons.length > 0 ? (
                        <div className="recipient__reasons">{recipient.blockReasons.join('; ')}</div>
                      ) : null}
                    </div>
                    <RecipientStatusBadge status={recipient.status} />
                  </li>
                );
              })}
            </ul>
            <p className="recipient-list__summary">
              {isDriver
                ? 'Дубли телефонов объединены; SMS уйдёт на каждый уникальный номер.'
                : 'Дубли email объединены без учёта регистра; письмо уйдёт каждому уникальному адресату.'}
            </p>
          </>
        )}
      </div>

      {!isDriver ? (
        <>
          <div className="stream-section">
            {isView ? (
              <>
                <span className="stream-section__label">Тема письма</span>
                <div className="signature-preview" data-testid={`subject-${stream.id}`}>
                  {readOnlySubject || '—'}
                </div>
              </>
            ) : (
              <>
                <label className="stream-section__label" htmlFor={`subject-${stream.id}`}>
                  Тема письма
                </label>
                <ProtectedEditor
                  id={`subject-${stream.id}`}
                  label={`Тема письма: ${STREAM_TITLES[stream.audience]}`}
                  value={stream.subjectDoc ?? emptyDoc()}
                  onChange={(doc) => onChangeSubject?.(doc)}
                  factLabels={factLabels}
                  disabled={!editable}
                  multiline={false}
                  placeholder="Тема письма"
                  onFocus={onFocusSubject}
                />
              </>
            )}
          </div>
          <div className="stream-section">
            <span className="stream-section__label">Текст письма</span>
            {isView ? (
              <div className="signature-preview" data-testid={`body-${stream.id}`}>
                {readOnlyBody || '—'}
              </div>
            ) : (
              <ProtectedEditor
                ref={(handle) => registerBodyEditor?.(handle)}
                id={`body-${stream.id}`}
                label={`Текст письма: ${STREAM_TITLES[stream.audience]}`}
                value={stream.bodyDoc}
                onChange={(doc) => onChangeBody?.(doc)}
                factLabels={factLabels}
                disabled={!editable}
                multiline
                placeholder="Текст письма"
                onFocus={onFocusBody}
              />
            )}
          </div>
          <div className="stream-section">
            <span className="stream-section__label">Подпись (фиксированная)</span>
            {templateSignature ? (
              <div className="signature-preview">{templateSignature}</div>
            ) : (
              <div className="alert alert--danger" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <span>Ошибка шаблона: подпись письма пуста</span>
              </div>
            )}
          </div>
          <div className="stream-section">
            <details className="email-preview" data-testid="email-preview">
              <summary className="small muted" style={{ cursor: 'pointer', minHeight: 32, paddingTop: 4 }}>
                Предпросмотр итогового текста EMAIL
              </summary>
              <div style={{ marginTop: 8 }}>
                {previewRecipient ? (
                  <>
                    {recipients.length > 0 ? (
                      <div className="field" style={{ marginBottom: 10 }}>
                        <label className="field__label" htmlFor={`email-preview-recipient-${stream.id}`}>
                          Получатель для предпросмотра
                        </label>
                        <select
                          id={`email-preview-recipient-${stream.id}`}
                          className="select"
                          value={previewRecipient.id}
                          onChange={(event) => setEmailPreviewRecipientId(event.target.value)}
                        >
                          {recipients.map((recipient) => (
                            <option key={recipient.id} value={recipient.id}>
                              {recipient.name} — {recipient.contact}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                    <div className="signature-preview" data-testid="email-preview-subject">
                      <strong>Тема:</strong> {previewRecipient.personalizedSubject ?? stream.finalSubject ?? '—'}
                    </div>
                    <div className="signature-preview email-preview__body" data-testid="email-preview-body">
                      {previewRecipient.personalizedText || '—'}
                    </div>
                  </>
                ) : (
                  <p className="small muted">Получатели не найдены — предпросмотр недоступен.</p>
                )}
              </div>
            </details>
          </div>
        </>
      ) : (
        <div className="stream-section">
          <span className="stream-section__label">Текст SMS</span>
          {isView ? (
            <div className="signature-preview" data-testid={`body-${stream.id}`}>
              {readOnlyBody || '—'}
            </div>
          ) : (
            <ProtectedEditor
              ref={(handle) => registerBodyEditor?.(handle)}
              id={`body-${stream.id}`}
              label={`Текст SMS: ${STREAM_TITLES[stream.audience]}`}
              value={stream.bodyDoc}
              onChange={(doc) => onChangeBody?.(doc)}
              factLabels={factLabels}
              disabled={!editable}
              multiline
              placeholder="Текст SMS"
              onFocus={onFocusBody}
            />
          )}
          <div className="sms-counter" aria-live="polite" data-testid="sms-counter">
            <span className={`sms-counter--${smsTone}`}>
              {smsTone === 'ok' ? <CircleCheck size={16} aria-hidden="true" /> : smsTone === 'warning' ? <TriangleAlert size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
              Символов: {smsCount} ·{' '}
              {smsCount === 0
                ? 'текст пуст'
                : smsCount <= 160
                  ? '1 сегмент'
                  : smsCount <= 320
                    ? '2 сегмента — будет отправлено два SMS'
                    : `превышен лимит 320 символов (${Math.ceil(smsCount / 160)} сегмента)`}
            </span>
          </div>
          <details>
            <summary className="small muted" style={{ cursor: 'pointer', minHeight: 32, paddingTop: 4 }}>
              Предпросмотр итогового текста SMS
            </summary>
            <div className="signature-preview" style={{ marginTop: 6 }}>
              {smsText || '—'}
            </div>
          </details>
        </div>
      )}

      <FactsPanel
        facts={facts}
        stream={stream}
        editable={editable}
        allowInsert={!isView}
        issues={issues}
        onInsert={(factId) => onInsertFact?.(factId)}
      />

      <div
        className={`checks-panel ${
          hasBlocking ? 'checks-panel--danger' : stream.validation.smsStatus === 'warning' ? 'checks-panel--warning' : 'checks-panel--ok'
        }`}
        role="status"
      >
        <div className="checks-panel__title">
          {hasBlocking ? <CircleAlert size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
          {hasBlocking ? 'Обнаружены блокирующие причины' : 'Проверка фактов пройдена'}
        </div>
        {hasBlocking ? (
          <ul className="checks-list">
            {generalIssues.map((issue, index) => (
              <li key={`${issue.code}-${index}`}>{issue.message}</li>
            ))}
            {noRecipients ? <li>Получатели не найдены: подтверждение потока недоступно</li> : null}
            {stream.errorMessage && issues.length === 0 ? <li>{stream.errorMessage}</li> : null}
            {generalIssues.length === 0 && !noRecipients && !stream.errorMessage ? (
              <li>Исправьте ошибки в обязательных фактах выше.</li>
            ) : null}
          </ul>
        ) : (
          <ul className="checks-list">
            <li>Все обязательные факты на месте, незащищённых цифр и лишних плейсхолдеров нет.</li>
            {isDriver && smsCount > 160 ? (
              <li>SMS занимает 2 сегмента (161–320 символов): подтверждение доступно, будет отправлено два SMS.</li>
            ) : null}
          </ul>
        )}
      </div>

      {isView ? null : (
        <div className="row row--between">
          <span className="small muted" aria-live="polite">
            {saveState === 'saving' ? 'Сохранение…' : saveState === 'saved' ? 'Сохранено' : saveState === 'error' ? 'Ошибка сохранения' : ''}
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => onRegenerate?.()}
            disabled={regenerateDisabled}
            title={regenerateTitle}
          >
            {isRegenerating ? <span className="spinner" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
            Перегенерировать
          </button>
        </div>
      )}
    </article>
  );
}
