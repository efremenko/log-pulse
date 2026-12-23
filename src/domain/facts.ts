import type { Audience, EventTypeCode, TermCode } from './catalogs';
import { formatMoscowDate, formatMoscowDateTime, formatMoscowTime } from './datetime';
import type { DriverTrip, SupplierDelivery } from './wms';

export type FactKind =
  | 'text'
  | 'block'
  | 'date'
  | 'time'
  | 'datetime'
  | 'phone'
  | 'supply_number'
  | 'order_number'
  | 'planned_time'
  | 'amount';

export interface FactDraft {
  key: string;
  kind: FactKind;
  label: string;
  value: string;
  requiredFor: Audience[];
  optionalFor: Audience[];
}

export const FACT_VALUE = {
  penaltyBlock: 'Штрафы за перенос поставки не начисляются',
  exactTermNote: 'Точный срок сообщим дополнительно.',
  northGateInstruction: 'Перенаправьте поставку на соседний СЦ «Северные ворота».',
  noSupplies: 'поставки в окне отсутствуют',
} as const;

export const DRIVER_DIRECTIVES: Record<EventTypeCode, string> = {
  TECH_CRASH: 'Заезд на территорию запрещён до особого распоряжения.',
  IT_OUTAGE: 'Сбой ИТ-систем: отгрузка временно задержана.',
  OVERLOAD: 'Очередь на воротах: возможна задержка отгрузки.',
  WEATHER_FORCE: 'Гололёд и осадки: соблюдайте осторожность на подъезде.',
  SECURITY_CHECK: 'Ограничение доступа: следуйте указаниям службы безопасности.',
};

export const SUPPLIER_DIRECTIVES: Record<EventTypeCode, string> = {
  TECH_CRASH: 'Поставки, запланированные на этот период, будут перенесены без штрафов.',
  IT_OUTAGE: 'Приёмка поставок временно задерживается по технической причине; физической угрозы грузу нет.',
  OVERLOAD: 'Просим по возможности перенести слот приёмки на более позднее время.',
  WEATHER_FORCE: 'Перенос связан с объективными внешними обстоятельствами (форс-мажор).',
  SECURITY_CHECK: 'Приёмка временно приостановлена; подробности не раскрываются.',
};

function uniqueOrdered(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export interface BuildFactsInput {
  eventType: EventTypeCode;
  termCode: TermCode;
  eventAt: Date;
  deadlineAt: Date | null;
  objectName: string;
  contactName: string;
  contactPhone: string;
  driverRows: DriverTrip[];
  supplierRows: SupplierDelivery[];
  includeSuppliers: boolean;
}

/**
 * Сборка детерминированных фактов события и снимка WMS.
 * Обязательность факта для потока задаётся здесь и совпадает с шаблонами (templates.ts).
 * Все значения — из параметров события и отфильтрованного снимка.
 */
export function buildFacts(input: BuildFactsInput): FactDraft[] {
  const { includeSuppliers, eventType, termCode } = input;
  const supplierRequired: Audience[] = includeSuppliers ? ['SUPPLIER'] : [];
  const bothRequired: Audience[] = includeSuppliers ? ['DRIVER', 'SUPPLIER'] : ['DRIVER'];
  const facts: FactDraft[] = [];
  const add = (
    key: string,
    kind: FactKind,
    label: string,
    value: string,
    requiredFor: Audience[],
    optionalFor: Audience[],
  ) => {
    if (!value) return;
    facts.push({
      key,
      kind,
      label,
      value,
      requiredFor: [...requiredFor],
      optionalFor: optionalFor.filter((a) => !requiredFor.includes(a)),
    });
  };

  add('object_name', 'text', 'Объект', input.objectName, bothRequired, []);
  add('event_date', 'date', 'Дата события', formatMoscowDate(input.eventAt), bothRequired, []);
  add('event_time', 'time', 'Время события (МСК)', formatMoscowTime(input.eventAt), bothRequired, []);

  if (termCode === 'OVER_48') {
    add('exact_term_note', 'block', 'Точный срок', FACT_VALUE.exactTermNote, bothRequired, []);
    if (includeSuppliers) {
      add(
        'north_gate_instruction',
        'block',
        'Инструкция по перенаправлению',
        FACT_VALUE.northGateInstruction,
        ['SUPPLIER'],
        [],
      );
    }
  } else if (input.deadlineAt) {
    add(
      'deadline_at',
      'datetime',
      'Срок готовности (МСК)',
      formatMoscowDateTime(input.deadlineAt),
      bothRequired,
      [],
    );
  }

  add('driver_directive', 'text', 'Директива для водителей', DRIVER_DIRECTIVES[eventType], ['DRIVER'], []);
  add(
    'contact_name',
    'text',
    'Контакт для вопросов',
    input.contactName,
    supplierRequired,
    [],
  );
  add('contact_phone', 'phone', 'Телефон для вопросов', input.contactPhone, bothRequired, []);

  if (includeSuppliers) {
    add('supplier_directive', 'text', 'Тон и директива для поставщиков', SUPPLIER_DIRECTIVES[eventType], ['SUPPLIER'], []);
    if (eventType === 'TECH_CRASH') {
      add('penalty_block', 'block', 'Гарантия отсутствия штрафов', FACT_VALUE.penaltyBlock, ['SUPPLIER'], []);
    }
  }

  // В письме поставщику поставки персонализируются по получателю (recipient.linked).
  // Общий факт хранит только применимый к потоку поставщиков перечень.
  if (includeSuppliers) {
    const supplies = uniqueOrdered(input.supplierRows.map((row) => row.supplyNumber));
    add(
      'affected_supplies',
      'text',
      'Поставки в окне',
      supplies.length ? supplies.join(', ') : FACT_VALUE.noSupplies,
      ['SUPPLIER'],
      [],
    );
  }

  return facts;
}
