import type { Audience, EventTypeCode, StreamStatus, TermCode } from './catalogs';
import type { TemplateConfig } from './templates';
import { buildFacts, type FactDraft } from './facts';
import { hasSupplierStream, computeDeadline } from './terms';
import type { FilteredWmsRows } from './wms';

/** Коды причин шаблонного фолбэка (отображаются в UI понятным текстом). */
export type FallbackReason =
  | 'llm_disabled'
  | 'llm_unavailable'
  | 'llm_timeout'
  | 'llm_error'
  | 'llm_invalid_output'
  | 'anonymization_failed';

export const FALLBACK_REASON_TEXT: Record<FallbackReason, string> = {
  llm_disabled: 'LLM отключена настройками сервера',
  llm_unavailable: 'LLM недоступна',
  llm_timeout: 'превышено время ожидания LLM',
  llm_error: 'ошибка при обращении к LLM',
  llm_invalid_output: 'LLM вернула текст, не прошедший проверку фактов и формата — использован шаблон',
  anonymization_failed: 'не удалось обезличить данные — облачная LLM не вызывалась',
};

export interface EventFactsInput {
  eventType: EventTypeCode;
  termCode: TermCode;
  eventAt: Date;
  exactDeadlineAt?: Date | null;
  objectName: string;
  contactName: string;
  contactPhone: string;
  rows: FilteredWmsRows;
}

export function eventDeadline(termCode: TermCode, eventAt: Date, exactDeadlineAt?: Date | null): Date | null {
  return computeDeadline(termCode, eventAt, exactDeadlineAt ?? null).deadlineAt;
}

export function factsForEvent(input: EventFactsInput): FactDraft[] {
  const deadlineAt = eventDeadline(input.termCode, input.eventAt, input.exactDeadlineAt);
  const includeSuppliers = hasSupplierStream(input.termCode);
  return buildFacts({
    eventType: input.eventType,
    termCode: input.termCode,
    eventAt: input.eventAt,
    deadlineAt,
    objectName: input.objectName,
    contactName: input.contactName,
    contactPhone: input.contactPhone,
    driverRows: input.rows.drivers,
    supplierRows: includeSuppliers ? input.rows.suppliers : [],
    includeSuppliers,
  });
}

export interface StreamPlan {
  audience: Audience;
  requiredKeys: string[];
  optionalKeys: string[];
  subjectRequiredKeys: string[];
  bodyTemplate: string;
  subjectTemplate: string | null;
  templateKey: string;
}

export function planStreams(params: {
  eventType: EventTypeCode;
  termCode: TermCode;
  hasSupplierStream: boolean;
  templateConfig: TemplateConfig;
  facts: FactDraft[];
}): StreamPlan[] {
  const { eventType, termCode, templateConfig, facts } = params;
  const audiences: Audience[] = params.hasSupplierStream ? ['DRIVER', 'SUPPLIER'] : ['DRIVER'];
  return audiences.map((audience) => {
    const tpl = templateConfig.getStreamTemplate(audience, eventType, termCode);
    const optionalKeys = facts
      .filter((f) => f.optionalFor.includes(audience) && !f.requiredFor.includes(audience))
      .filter((f) => !tpl.requiredKeys.includes(f.key))
      .map((f) => f.key);
    if (audience === 'SUPPLIER') {
      const subject = templateConfig.getSubjectTemplate(eventType);
      return {
        audience,
        requiredKeys: tpl.requiredKeys,
        optionalKeys,
        subjectRequiredKeys: subject.requiredKeys,
        bodyTemplate: tpl.bodyTemplate,
        subjectTemplate: subject.template,
        templateKey: tpl.key,
      };
    }
    return {
      audience,
      requiredKeys: tpl.requiredKeys,
      optionalKeys,
      subjectRequiredKeys: [],
      bodyTemplate: tpl.bodyTemplate,
      subjectTemplate: null,
      templateKey: tpl.key,
    };
  });
}

export function streamStatusFromValidation(valid: boolean, blockedByRecipients: boolean): StreamStatus {
  if (!valid || blockedByRecipients) return 'blocked';
  return 'draft';
}
