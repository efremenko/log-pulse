'use client';

import { CheckCircle2, CircleAlert, ListChecks, Lock, PlusCircle } from 'lucide-react';
import type { FactDto, StreamDto } from '@/application/dto';
import { docTokenIds } from '@/domain/editor';
import type { ValidationIssue } from '@/domain/validation';

/** Ошибки валидатора, относящиеся к конкретному факту в теле документа. */
export function factIssuesFor(issues: ValidationIssue[], factKey: string): ValidationIssue[] {
  return issues.filter((issue) => issue.factKey === factKey && issue.scope !== 'subject');
}

export function FactsPanel({
  facts,
  stream,
  editable,
  issues,
  onInsert,
  allowInsert = true,
}: {
  facts: FactDto[];
  stream: StreamDto;
  editable: boolean;
  issues: ValidationIssue[];
  onInsert: (factId: string) => void;
  /** Показывать ли кнопки «Вставить» у опциональных фактов (в режиме просмотра — нет). */
  allowInsert?: boolean;
}) {
  const audience = stream.audience;
  const relevant = facts
    .filter((fact) => fact.requiredFor.includes(audience) || fact.optionalFor.includes(audience))
    // Обязательные факты сверху, затем опциональные; внутри групп сохраняем исходный порядок.
    .sort((a, b) => {
      const aRequired = a.requiredFor.includes(audience) ? 0 : 1;
      const bRequired = b.requiredFor.includes(audience) ? 0 : 1;
      return aRequired - bRequired;
    });
  const usedIds = new Set<string>([
    ...docTokenIds(stream.bodyDoc),
    ...(stream.subjectDoc ? docTokenIds(stream.subjectDoc) : []),
  ]);

  return (
    <div className="facts-panel" aria-label="Проверка фактов">
      <div className="facts-panel__header">
        <span className="facts-panel__title">
          <ListChecks size={16} aria-hidden="true" />
          Проверка фактов
        </span>
        <span className="small muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Lock size={12} aria-hidden="true" />
          Цифры и номера защищены
        </span>
      </div>
      <ul className="facts-list">
        {relevant.map((fact) => {
          const required = fact.requiredFor.includes(audience);
          const used = usedIds.has(fact.id);
          const missing = required && !used;
          const factIssues = factIssuesFor(issues, fact.key);
          const hasError = missing || factIssues.length > 0;
          const stateClass = hasError ? 'fact-item--missing' : used ? 'fact-item--used' : '';
          return (
            <li key={fact.id} className={`fact-item ${stateClass}`}>
              <div className="fact-item__info">
                <div className="fact-item__label">
                  <span>{fact.label}</span>
                  <span className={`badge ${required ? 'badge--info' : 'badge--neutral'}`}>
                    {required ? 'обязателен' : 'опционален'}
                  </span>
                </div>
                <div className="fact-item__value">{fact.value}</div>
                <div className="fact-item__state" style={missing ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                  {used ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={12} aria-hidden="true" />
                      вставлен в документ
                    </span>
                  ) : missing ? (
                    'не вставлен — обязателен для потока'
                  ) : (
                    'не вставлен (необязательно)'
                  )}
                </div>
                {factIssues.length > 0 ? (
                  <ul className="fact-item__errors" role="alert">
                    {factIssues.map((issue, index) => (
                      <li key={`${issue.code}-${index}`}>
                        <CircleAlert size={12} aria-hidden="true" />
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {required || !allowInsert ? null : (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={!editable || used}
                  onClick={() => onInsert(fact.id)}
                  aria-label={`Вставить факт «${fact.label}»`}
                  title={
                    !editable
                      ? 'Редактирование недоступно'
                      : used
                        ? 'Факт уже вставлен: дублирование запрещено'
                        : 'Вставить защищённый факт в активное поле'
                  }
                >
                  <PlusCircle size={14} aria-hidden="true" />
                  Вставить
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {relevant.length === 0 ? <p className="small muted">Для этого потока нет доступных фактов.</p> : null}
    </div>
  );
}
