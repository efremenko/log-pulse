import { EMAIL_SIGNATURE, EMAIL_SUBJECT_TEMPLATES, type Audience, type EventTypeCode, type TermCode } from './catalogs';

export interface StreamTemplate {
  key: string;
  audience: Audience;
  /** Тело письма/SMS с маркерами `{{fact:<key>}}`; цифр вне маркеров нет. */
  bodyTemplate: string;
  requiredKeys: string[];
  subjectRequiredKeys: string[];
}

export interface SignatureConfig {
  signature: string;
}

export const FIXED_SIGNATURE = EMAIL_SIGNATURE;

export function hasSupplierStreamFor(termCode: TermCode): boolean {
  return termCode !== 'H2';
}

/** Автоматическая тема письма — строго по таблице 4.3 ТЗ. */
export function buildSubjectTemplate(eventType: EventTypeCode): { template: string; requiredKeys: string[] } {
  return {
    template: EMAIL_SUBJECT_TEMPLATES[eventType],
    requiredKeys: eventType === 'TECH_CRASH' ? ['event_date'] : [],
  };
}

export function driverRequiredKeys(termCode: TermCode): string[] {
  return [
    'object_name',
    'event_date',
    'event_time',
    'driver_directive',
    termCode === 'OVER_48' ? 'exact_term_note' : 'deadline_at',
    'contact_phone',
  ];
}

export function supplierRequiredKeys(eventType: EventTypeCode, termCode: TermCode): string[] {
  const keys = [
    'object_name',
    'event_date',
    'event_time',
    'supplier_directive',
    'affected_supplies',
    'contact_name',
    'contact_phone',
  ];
  if (termCode === 'OVER_48') {
    keys.push('exact_term_note', 'north_gate_instruction');
  } else {
    keys.push('deadline_at');
  }
  if (eventType === 'TECH_CRASH') {
    keys.push('penalty_block');
  }
  return keys;
}

export function buildStreamTemplate(
  audience: Audience,
  eventType: EventTypeCode,
  termCode: TermCode,
): StreamTemplate {
  if (audience === 'DRIVER') {
    const deadlinePart =
      termCode === 'OVER_48'
        ? '{{fact:exact_term_note}}'
        : 'Отгрузка до {{fact:deadline_at}} (МСК).';
    const bodyTemplate = [
      '{{fact:object_name}}: {{fact:driver_directive}} {{fact:event_date}} {{fact:event_time}} (МСК).',
      deadlinePart,
      '{{fact:contact_phone}}.',
    ].join(' ');
    return {
      key: `DRIVER:${eventType}:${termCode}:v2`,
      audience,
      bodyTemplate,
      requiredKeys: driverRequiredKeys(termCode),
      subjectRequiredKeys: [],
    };
  }

  const lines: string[] = [
    'Уважаемые партнёры!',
    '',
    '{{fact:supplier_directive}}',
    '',
    '{{fact:event_date}} в {{fact:event_time}} (МСК), объект {{fact:object_name}}. Затронутые поставки: {{fact:affected_supplies}}.',
  ];
  if (eventType === 'TECH_CRASH') {
    lines.push('', '{{fact:penalty_block}}.');
  }
  lines.push('');
  if (termCode === 'OVER_48') {
    lines.push('{{fact:exact_term_note}}', '', '{{fact:north_gate_instruction}}');
  } else {
    lines.push('Срок готовности объекта к приёмке: {{fact:deadline_at}} (МСК).');
  }
  lines.push('', 'По вопросам обращайтесь: {{fact:contact_name}}, {{fact:contact_phone}}.');
  return {
    key: `SUPPLIER:${eventType}:${termCode}:v1`,
    audience,
    bodyTemplate: lines.join('\n'),
    requiredKeys: supplierRequiredKeys(eventType, termCode),
    subjectRequiredKeys: buildSubjectTemplate(eventType).requiredKeys,
  };
}

/**
 * Конфигурация подписей и шаблонов. В MVP фиксирована в коде; тесты могут подменять её,
 * чтобы воспроизвести ошибку шаблона (например, пустую подпись).
 */
export interface TemplateConfig {
  id: string;
  signature: string;
  getStreamTemplate(audience: Audience, eventType: EventTypeCode, termCode: TermCode): StreamTemplate;
  getSubjectTemplate(eventType: EventTypeCode): { template: string; requiredKeys: string[] };
}

export const defaultTemplateConfig: TemplateConfig = {
  id: 'logpulse-fixed-v1',
  signature: FIXED_SIGNATURE,
  getStreamTemplate: buildStreamTemplate,
  getSubjectTemplate: buildSubjectTemplate,
};

export const DEFAULT_DRIVER_SMS_TEMPLATE_FALLBACK = buildStreamTemplate('DRIVER', 'TECH_CRASH', 'H4').bodyTemplate;
