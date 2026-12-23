import { describe, expect, it } from 'vitest';
import { parseMarkerText, renderDoc } from '@/domain/editor';
import { FACT_VALUE } from '@/domain/facts';
import { personalizeFinalText } from '@/domain/personalization';
import { FIXED_SIGNATURE } from '@/domain/templates';
import type { LinkedNumber } from '@/domain/wms';

const FACTS = [
  { id: 'f_obj', key: 'object_name', value: 'Южные ворота' },
  { id: 'f_date', key: 'event_date', value: '10.03.2026' },
  { id: 'f_sup', key: 'affected_supplies', value: 'П-2101, П-2102, П-2104' },
  { id: 'f_ord', key: 'affected_orders', value: 'З-5101' },
];

const resolve = (key: string): string | null => FACTS.find((f) => f.key === key)?.id ?? null;

const SUPPLIER_BODY = parseMarkerText(
  'Объект {{fact:object_name}}. {{fact:event_date}}. Затронутые поставки: {{fact:affected_supplies}}.',
  resolve,
);
const SUPPLIER_SUBJECT = parseMarkerText('Перенос поставок на СЦ {{fact:object_name}} {{fact:event_date}}', resolve);

function supplierText(linked: LinkedNumber[] | null | undefined, signature = FIXED_SIGNATURE) {
  return personalizeFinalText({
    audience: 'SUPPLIER',
    channel: 'EMAIL',
    bodyDoc: SUPPLIER_BODY,
    subjectDoc: SUPPLIER_SUBJECT,
    facts: FACTS,
    linked,
    signature,
  });
}

describe('«лайт»-персонализация: итоговый текст получателя', () => {
  it('поставщик видит только свои поставки из linked, а не весь общий список', () => {
    const first = supplierText([{ kind: 'supply', number: 'П-2101' }]);
    expect(first.finalText).toContain('Затронутые поставки: П-2101.');
    expect(first.finalText).not.toContain('П-2102');
    expect(first.finalText).not.toContain('П-2104');
    expect(first.finalText.endsWith(FIXED_SIGNATURE)).toBe(true);
    // Тема от поставок не зависит и остаётся общей.
    expect(first.finalSubject).toBe('Перенос поставок на СЦ Южные ворота 10.03.2026');

    const second = supplierText([
      { kind: 'supply', number: 'П-2102' },
      { kind: 'supply', number: 'П-2104' },
    ]);
    expect(second.finalText).toContain('Затронутые поставки: П-2102, П-2104.');
    expect(second.finalText).not.toContain('П-2101');
    expect(second.finalSubject).toBe(first.finalSubject);
  });

  it('общий шаблонный документ потока не мутируется при персонализации', () => {
    const before = renderDoc(SUPPLIER_BODY, (id) => FACTS.find((f) => f.id === id)?.value);
    expect(before).toContain('П-2101, П-2102, П-2104');
    supplierText([{ kind: 'supply', number: 'П-2101' }]);
    expect(renderDoc(SUPPLIER_BODY, (id) => FACTS.find((f) => f.id === id)?.value)).toBe(before);
  });

  it('пустой linked или только заказы → заглушка «поставки в окне отсутствуют»', () => {
    for (const linked of [[], null, undefined, [{ kind: 'order', number: 'З-5101' }] as LinkedNumber[]]) {
      const result = supplierText(linked);
      expect(result.finalText).toContain(`Затронутые поставки: ${FACT_VALUE.noSupplies}.`);
      expect(result.finalText).not.toContain('П-2101');
      expect(result.finalText).not.toContain('П-2102');
      expect(result.finalText).not.toContain('П-2104');
    }
  });

  it('водителям персонализация поставок не применяется: SMS без подписи и без темы', () => {
    const driverBody = parseMarkerText('{{fact:object_name}}: отгрузка до 14:00. {{fact:affected_supplies}}', resolve);
    const result = personalizeFinalText({
      audience: 'DRIVER',
      channel: 'SMS',
      bodyDoc: driverBody,
      subjectDoc: SUPPLIER_SUBJECT,
      facts: FACTS,
      linked: [{ kind: 'order', number: 'З-5101' }],
      signature: FIXED_SIGNATURE,
    });
    expect(result.finalText).toBe('Южные ворота: отгрузка до 14:00. П-2101, П-2102, П-2104');
    expect(result.finalText).not.toContain('С уважением');
    expect(result.finalSubject).toBeNull();
  });

  it('без темы или с пустой подписью письмо формируется корректно', () => {
    const noSubject = personalizeFinalText({
      audience: 'SUPPLIER',
      channel: 'EMAIL',
      bodyDoc: SUPPLIER_BODY,
      subjectDoc: null,
      facts: FACTS,
      linked: [{ kind: 'supply', number: 'П-2101' }],
      signature: FIXED_SIGNATURE,
    });
    expect(noSubject.finalSubject).toBeNull();
    expect(noSubject.finalText.endsWith(FIXED_SIGNATURE)).toBe(true);

    const noSignature = supplierText([{ kind: 'supply', number: 'П-2101' }], '   ');
    expect(noSignature.finalText).toBe('Объект Южные ворота. 10.03.2026. Затронутые поставки: П-2101.');
    expect(noSignature.finalText).not.toContain('С уважением');
  });

  it('факт без значения не подменяется и рендерится пустым (безопасное поведение)', () => {
    const doc = parseMarkerText('Поставки: {{fact:affected_supplies}}. Неизвестно: {{fact:missing_fact}}.', resolve);
    const result = personalizeFinalText({
      audience: 'SUPPLIER',
      channel: 'EMAIL',
      bodyDoc: doc,
      subjectDoc: null,
      facts: FACTS,
      linked: [{ kind: 'supply', number: 'П-2101' }],
      signature: '',
    });
    expect(result.finalText).toBe('Поставки: П-2101. Неизвестно: ⟦неизвестный факт⟧.');
  });
});
