import { describe, expect, it } from 'vitest';
import { FIXED_SIGNATURE } from '@/domain/templates';
import { normalizeDoc, type EditorDoc } from '@/domain/editor';
import {
  SMS_MAX,
  validateStreamDocument,
  type ValidationFact,
  type ValidationInput,
  type ValidationResult,
} from '@/domain/validation';

const FACTS: ValidationFact[] = [
  { id: 'f-obj', key: 'object_name', label: 'Объект', value: 'Южные ворота' },
  { id: 'f-date', key: 'event_date', label: 'Дата события', value: '10.03.2026' },
  { id: 'f-time', key: 'event_time', label: 'Время события (МСК)', value: '10:00' },
  { id: 'f-driver', key: 'driver_directive', label: 'Директива для водителей', value: 'Заезд запрещён.' },
  { id: 'f-deadline', key: 'deadline_at', label: 'Срок готовности к приёмке (МСК)', value: '10.03.2026 14:00' },
  { id: 'f-phone', key: 'contact_phone', label: 'Телефон для вопросов', value: '+7 123 123-45-67' },
  { id: 'f-contact', key: 'contact_name', label: 'Контакт для вопросов', value: 'Группа поддержки поставщиков' },
  { id: 'f-supdir', key: 'supplier_directive', label: 'Тон и директива для поставщиков', value: 'Поставки перенесены без штрафов.' },
  { id: 'f-supplies', key: 'affected_supplies', label: 'Поставки в окне', value: 'П-1101, П-2101' },
  { id: 'f-orders', key: 'affected_orders', label: 'Заказы в окне', value: 'З-5101, З-7101' },
  { id: 'f-penalty', key: 'penalty_block', label: 'Гарантия отсутствия штрафов', value: 'Штрафы за перенос поставки не начисляются' },
  { id: 'f-supply1', key: 'supply_1', label: 'Поставка П-1101', value: 'П-1101' },
  { id: 'f-other', key: 'driver_directive', label: 'Директива для водителей', value: 'Заезд запрещён.' },
  { id: 'f-foreign', key: 'total_amount', label: 'Общая сумма поставок', value: '12 500 ₽' },
];

const byKey = new Map(FACTS.map((f) => [f.key, f]));

const DRIVER_REQUIRED = ['object_name', 'event_date', 'event_time', 'driver_directive', 'deadline_at', 'contact_phone'];
const DRIVER_OPTIONAL = ['contact_name', 'affected_supplies', 'affected_orders', 'supply_1'];
const SUPPLIER_REQUIRED = [
  'object_name',
  'event_date',
  'event_time',
  'supplier_directive',
  'affected_supplies',
  'contact_name',
  'contact_phone',
  'deadline_at',
  'penalty_block',
];
const SUPPLIER_OPTIONAL = ['affected_orders', 'supply_1'];

function buildDoc(parts: Array<string | { key: string }>): EditorDoc {
  return normalizeDoc({
    nodes: parts.map((part) =>
      typeof part === 'string'
        ? { type: 'text' as const, text: part }
        : { type: 'token' as const, factId: byKey.get(part.key)!.id },
    ),
  });
}

const txt = (value: string) => value;

function driverBody(parts?: Array<string | { key: string }>): EditorDoc {
  return buildDoc(
    parts ?? [
      txt('LogPulse '),
      { key: 'object_name' },
      txt(', '),
      { key: 'event_date' },
      txt(' '),
      { key: 'event_time' },
      txt(' (МСК): '),
      { key: 'driver_directive' },
      txt(' Приёмка до '),
      { key: 'deadline_at' },
      txt(' (МСК). Справки: '),
      { key: 'contact_phone' },
      txt('.'),
    ],
  );
}

const VALID_SUBJECT = buildDoc(['Перенос поставок на СЦ Южные Ворота ', { key: 'event_date' }, ' — без штрафов']);

function supplierBody(parts?: Array<string | { key: string }>): EditorDoc {
  return buildDoc(
    parts ?? [
      txt('Уважаемые партнёры!\n\n'),
      { key: 'supplier_directive' },
      txt('\n\n'),
      { key: 'event_date' },
      txt(' в '),
      { key: 'event_time' },
      txt(' (МСК), объект '),
      { key: 'object_name' },
      txt('. Затронутые поставки: '),
      { key: 'affected_supplies' },
      txt('.\n\n'),
      { key: 'penalty_block' },
      txt('.\n\nСрок готовности объекта к приёмке: '),
      { key: 'deadline_at' },
      txt(' (МСК).\n\nПо вопросам обращайтесь: '),
      { key: 'contact_name' },
      txt(', '),
      { key: 'contact_phone' },
      txt('.'),
    ],
  );
}

function baseSms(over: Partial<ValidationInput> = {}): ValidationInput {
  return {
    audience: 'DRIVER',
    channel: 'SMS',
    eventType: 'IT_OUTAGE',
    termCode: 'H4',
    requiredKeys: DRIVER_REQUIRED,
    allowedOptionalKeys: DRIVER_OPTIONAL,
    subjectRequiredKeys: [],
    facts: FACTS,
    bodyDoc: driverBody(),
    subjectDoc: null,
    signature: FIXED_SIGNATURE,
    ...over,
  };
}

function baseEmail(over: Partial<ValidationInput> = {}): ValidationInput {
  return {
    audience: 'SUPPLIER',
    channel: 'EMAIL',
    eventType: 'TECH_CRASH',
    termCode: 'H48',
    requiredKeys: SUPPLIER_REQUIRED,
    allowedOptionalKeys: SUPPLIER_OPTIONAL,
    subjectRequiredKeys: ['event_date'],
    facts: FACTS,
    bodyDoc: supplierBody(),
    subjectDoc: VALID_SUBJECT,
    signature: FIXED_SIGNATURE,
    ...over,
  };
}

function sms(over: Partial<ValidationInput> = {}): ValidationResult {
  return validateStreamDocument(baseSms(over));
}

function email(over: Partial<ValidationInput> = {}): ValidationResult {
  return validateStreamDocument(baseEmail(over));
}

function codes(result: ValidationResult): string[] {
  return result.issues.map((i) => i.code);
}

function expectBlocked(result: ValidationResult, code: string, messagePart?: string) {
  expect(result.valid).toBe(false);
  const issue = result.issues.find((i) => i.code === code);
  expect(issue, `ожидалась ошибка ${code}, получено: ${JSON.stringify(result.issues)}`).toBeDefined();
  if (messagePart) expect(issue!.message).toContain(messagePart);
}

describe('позитивные сценарии проверки фактов', () => {
  it('корректная SMS водителям проходит проверку, финальный текст собран из значений фактов', () => {
    const result = sms();
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.finalText).toBe(
      'LogPulse Южные ворота, 10.03.2026 10:00 (МСК): Заезд запрещён. Приёмка до 10.03.2026 14:00 (МСК). Справки: +7 123 123-45-67.',
    );
    expect(result.smsStatus).toBe('ok');
    expect(result.segments).toBe(1);
    expect(result.finalSubject).toBeNull();
  });

  it('корректное письмо поставщикам: тема и подпись проходят проверку', () => {
    const result = email();
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.finalSubject).toBe('Перенос поставок на СЦ Южные Ворота 10.03.2026 — без штрафов');
    expect(result.finalText.endsWith(`${FIXED_SIGNATURE}`)).toBe(true);
    expect(result.finalText).toContain('Штрафы за перенос поставки не начисляются');
    expect(result.finalText).toContain('10.03.2026 14:00');
    expect(result.smsStatus).toBe('not_applicable');
  });

  it('SMS 161–320 символов — валидна со статусом warning', () => {
    const result = sms({ bodyDoc: driverBody([...baseDriverParts(), txt(' ' + 'а'.repeat(100))]) });
    expect(result.valid).toBe(true);
    expect(result.charCount).toBeGreaterThan(160);
    expect(result.charCount).toBeLessThanOrEqual(SMS_MAX);
    expect(result.smsStatus).toBe('warning');
    expect(result.segments).toBe(2);
  });

  it('опциональный факт можно вставить в письмо и в SMS', () => {
    const emailResult = email({
      bodyDoc: supplierBody([
        ...baseSupplierParts(),
        txt(' Заказы: '),
        { key: 'affected_orders' },
        txt('. Поставка '),
        { key: 'supply_1' },
        txt('.'),
      ]),
    });
    expect(emailResult.valid).toBe(true);
    expect(emailResult.finalText).toContain('З-5101, З-7101');
    expect(emailResult.finalText).toContain('П-1101');

    const smsResult = sms({
      bodyDoc: driverBody([...baseDriverParts(), txt(' Поставка '), { key: 'supply_1' }, txt('.')]),
    });
    expect(smsResult.valid).toBe(true);
    expect(smsResult.finalText).toContain('П-1101');
  });

  it('для SMS подпись не обязательна, для письма — обязательна', () => {
    expect(sms({ signature: '' }).valid).toBe(true);
    expectBlocked(email({ signature: '   ' }), 'SIGNATURE_MISSING', 'подпись');
  });

  it('токен факта допустим в теме, если он разрешён для темы (event_date)', () => {
    const result = email({ subjectDoc: buildDoc(['Дата ', { key: 'event_date' }, ': перенос без штрафов']) });
    expect(result.valid).toBe(true);
    expect(result.finalSubject).toBe('Дата 10.03.2026: перенос без штрафов');
  });
});

function baseDriverParts(): Array<string | { key: string }> {
  return [
    txt('LogPulse '),
    { key: 'object_name' },
    txt(', '),
    { key: 'event_date' },
    txt(' '),
    { key: 'event_time' },
    txt(' (МСК): '),
    { key: 'driver_directive' },
    txt(' Приёмка до '),
    { key: 'deadline_at' },
    txt(' (МСК). Справки: '),
    { key: 'contact_phone' },
    txt('.'),
  ];
}

function baseSupplierParts(): Array<string | { key: string }> {
  return [
    txt('Уважаемые партнёры!\n\n'),
    { key: 'supplier_directive' },
    txt('\n\n'),
    { key: 'event_date' },
    txt(' в '),
    { key: 'event_time' },
    txt(' (МСК), объект '),
    { key: 'object_name' },
    txt('. Затронутые поставки: '),
    { key: 'affected_supplies' },
    txt('.\n\n'),
    { key: 'penalty_block' },
    txt('.\n\nСрок готовности объекта к приёмке: '),
    { key: 'deadline_at' },
    txt(' (МСК).\n\nПо вопросам обращайтесь: '),
    { key: 'contact_name' },
    txt(', '),
    { key: 'contact_phone' },
    txt('.'),
  ];
}

function driverPartsWithout(key: string): Array<string | { key: string }> {
  return baseDriverParts().filter((part) => typeof part === 'string' || part.key !== key);
}

function supplierPartsWithout(key: string): Array<string | { key: string }> {
  return baseSupplierParts().filter((part) => typeof part === 'string' || part.key !== key);
}

describe('негативные кейсы: SMS водителям', () => {
  const requiredLabels: Record<string, string> = {
    object_name: 'Объект',
    event_date: 'Дата события',
    event_time: 'Время события (МСК)',
    driver_directive: 'Директива для водителей',
    deadline_at: 'Срок готовности к приёмке (МСК)',
    contact_phone: 'Телефон для вопросов',
  };

  for (const key of DRIVER_REQUIRED) {
    it(`потерян обязательный факт ${key} → REQUIRED_FACT_MISSING`, () => {
      const result = sms({ bodyDoc: driverBody(driverPartsWithout(key)) });
      const issue = result.issues.find((i) => i.code === 'REQUIRED_FACT_MISSING' && i.factKey === key);
      expect(issue?.message).toBe(`Потерян обязательный факт: ${requiredLabels[key]}`);
      expect(result.valid).toBe(false);
    });
  }

  it('пустой текст SMS → EMPTY_BODY + REQUIRED_FACT_MISSING', () => {
    const result = sms({ bodyDoc: { nodes: [] } });
    expectBlocked(result, 'EMPTY_BODY', 'Текст сообщения пуст');
  });

  it('обычная цифра в тексте → DIGIT_IN_TEXT с фрагментом', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' Код 5.')]) });
    const issue = result.issues.find((i) => i.code === 'DIGIT_IN_TEXT');
    expect(issue?.message).toContain('5');
    expect(issue?.message).toContain('незащищённые цифры');
  });

  it('телефон, набранный в тексте руками → DIGIT_IN_TEXT', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' Звоните +7 999 000-00-00')]) });
    const issue = result.issues.find((i) => i.code === 'DIGIT_IN_TEXT');
    expect(issue?.fragment).toContain('+7 999 000-00-00');
  });

  it('Unicode-цифра (арабо-индийская ٣) → DIGIT_IN_TEXT', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' Код ٣.')]) });
    expectBlocked(result, 'DIGIT_IN_TEXT', '٣');
  });

  it('плейсхолдер {{fact:...}}, набранный как текст → UNKNOWN_PLACEHOLDER', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' {{fact:contact_phone}}')]) });
    const issue = result.issues.find((i) => i.code === 'UNKNOWN_PLACEHOLDER');
    expect(issue?.message).toContain('{{fact:contact_phone}}');
  });

  it('старый псевдоним [[PHONE_1]] как текст → UNKNOWN_PLACEHOLDER', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' [[PHONE_1]]')]) });
    expectBlocked(result, 'UNKNOWN_PLACEHOLDER', '[[PHONE_1]]');
  });

  it('неизвестный токен unknown:foo → UNKNOWN_TOKEN', () => {
    const result = sms({
      bodyDoc: normalizeDoc({
        nodes: [
          ...driverBody().nodes,
          { type: 'token', factId: 'unknown:foo' },
        ],
      }),
    });
    const issue = result.issues.find((i) => i.code === 'UNKNOWN_TOKEN');
    expect(issue?.message).toBe('Неизвестный защищённый факт');
    expect(issue?.fragment).toBe('{{fact:foo}}');
  });

  it('чужой факт потока (supplier_directive) в SMS → FOREIGN_TOKEN', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), { key: 'supplier_directive' }]) });
    const issue = result.issues.find((i) => i.code === 'FOREIGN_TOKEN');
    expect(issue?.message).toBe('Факт «Тон и директива для поставщиков» не относится к этому потоку');
  });

  it('факт, не входящий в allowedOptionalKeys (total_amount) → FOREIGN_TOKEN', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), { key: 'total_amount' }]) });
    expectBlocked(result, 'FOREIGN_TOKEN', 'Общая сумма поставок');
  });

  it('дублирование защищённого токена → TOKEN_DUPLICATED', () => {
    const result = sms({ bodyDoc: buildDoc([...baseDriverParts(), txt(' '), { key: 'contact_phone' }]) });
    const issue = result.issues.find((i) => i.code === 'TOKEN_DUPLICATED');
    expect(issue?.message).toBe('Факт «Телефон для вопросов» встречается чаще допустимого (дублирование запрещено)');
  });

  it('321 символ в SMS → SMS_TOO_LONG', () => {
    const parts = [...baseDriverParts(), txt(' ' + 'а'.repeat(400))];
    const result = sms({ bodyDoc: buildDoc(parts) });
    expectBlocked(result, 'SMS_TOO_LONG', 'максимум 320');
    expect(result.smsStatus).toBe('blocked');
  });
});

describe('негативные кейсы: письмо поставщикам', () => {
  const requiredLabels: Record<string, string> = {
    object_name: 'Объект',
    event_date: 'Дата события',
    event_time: 'Время события (МСК)',
    supplier_directive: 'Тон и директива для поставщиков',
    affected_supplies: 'Поставки в окне',
    contact_name: 'Контакт для вопросов',
    contact_phone: 'Телефон для вопросов',
    deadline_at: 'Срок готовности к приёмке (МСК)',
    penalty_block: 'Гарантия отсутствия штрафов',
  };

  for (const key of SUPPLIER_REQUIRED) {
    it(`потерян обязательный факт ${key} в теле письма → REQUIRED_FACT_MISSING`, () => {
      const result = email({ bodyDoc: supplierBody(supplierPartsWithout(key)) });
      const issue = result.issues.find((i) => i.code === 'REQUIRED_FACT_MISSING' && i.factKey === key);
      expect(issue?.message).toBe(`Потерян обязательный факт: ${requiredLabels[key]}`);
      expect(result.valid).toBe(false);
    });
  }

  it('пустое тело письма → EMPTY_BODY', () => {
    expectBlocked(email({ bodyDoc: { nodes: [] } }), 'EMPTY_BODY');
  });

  it('цифра в теле письма → DIGIT_IN_TEXT', () => {
    const result = email({ bodyDoc: buildDoc([...baseSupplierParts(), txt(' Код 123.')]) });
    expectBlocked(result, 'DIGIT_IN_TEXT', '123');
  });

  it('чужой факт driver_directive в теле письма → FOREIGN_TOKEN', () => {
    const result = email({ bodyDoc: buildDoc([...baseSupplierParts(), { key: 'driver_directive' }]) });
    expectBlocked(result, 'FOREIGN_TOKEN', 'Директива для водителей');
  });

  it('дублирование обязательного токена в теле письма → TOKEN_DUPLICATED', () => {
    const result = email({ bodyDoc: buildDoc([...baseSupplierParts(), txt(' '), { key: 'penalty_block' }]) });
    expectBlocked(result, 'TOKEN_DUPLICATED', 'Гарантия отсутствия штрафов');
  });

  it('неизвестный токен в теле письма → UNKNOWN_TOKEN', () => {
    const bodyDoc = normalizeDoc({ nodes: [...supplierBody().nodes, { type: 'token', factId: 'unknown:x' }] });
    expectBlocked(email({ bodyDoc }), 'UNKNOWN_TOKEN');
  });

  it('плейсхолдер в теле письма → UNKNOWN_PLACEHOLDER', () => {
    const result = email({ bodyDoc: buildDoc([...baseSupplierParts(), txt(' {{fact:penalty_block}}')]) });
    expectBlocked(result, 'UNKNOWN_PLACEHOLDER', '{{fact:penalty_block}}');
  });

  it('пустая тема письма → SUBJECT_EMPTY', () => {
    expectBlocked(email({ subjectDoc: { nodes: [] } }), 'SUBJECT_EMPTY', 'Тема письма не заполнена');
  });

  it('тема из одних пробелов → SUBJECT_EMPTY', () => {
    expectBlocked(email({ subjectDoc: { nodes: [{ type: 'text', text: '   ' }] } }), 'SUBJECT_EMPTY');
  });

  it('многострочная тема письма → SUBJECT_MULTILINE', () => {
    const subjectDoc = buildDoc(['Перенос ', { key: 'event_date' }, '\nвторая строка']);
    expectBlocked(email({ subjectDoc }), 'SUBJECT_MULTILINE', 'в одну строку');
  });

  it('в теме потерян защищённый факт даты (TECH_CRASH) → SUBJECT_DATE_MISSING', () => {
    const result = email({ subjectDoc: buildDoc(['Перенос поставок на СЦ Южные Ворота — без штрафов']) });
    const issue = result.issues.find((i) => i.code === 'SUBJECT_DATE_MISSING');
    expect(issue?.message).toBe('В теме письма должен остаться защищённый факт: дата события');
  });

  it('в теме чужой факт (object_name) → FOREIGN_TOKEN', () => {
    const result = email({ subjectDoc: buildDoc(['Перенос ', { key: 'event_date' }, ' ', { key: 'object_name' }]) });
    expectBlocked(result, 'FOREIGN_TOKEN', 'Объект');
  });

  it('в теме цифра, набранная как текст → DIGIT_IN_TEXT', () => {
    const result = email({ subjectDoc: buildDoc(['Перенос ', { key: 'event_date' }, ' в 14:00']) });
    expectBlocked(result, 'DIGIT_IN_TEXT', '14');
  });

  it('в теме плейсхолдер как текст → UNKNOWN_PLACEHOLDER', () => {
    const result = email({ subjectDoc: buildDoc(['Перенос ', { key: 'event_date' }, ' {{fact:object_name}}']) });
    expectBlocked(result, 'UNKNOWN_PLACEHOLDER');
  });

  it('в теме неизвестный токен → UNKNOWN_TOKEN', () => {
    const subjectDoc = normalizeDoc({
      nodes: [...VALID_SUBJECT.nodes, { type: 'token', factId: 'unknown:y' }],
    });
    expectBlocked(email({ subjectDoc }), 'UNKNOWN_TOKEN');
  });

  it('дублирование даты в теме → TOKEN_DUPLICATED', () => {
    const subjectDoc = buildDoc(['Перенос ', { key: 'event_date' }, ' ', { key: 'event_date' }]);
    const result = email({ subjectDoc });
    const issue = result.issues.find((i) => i.code === 'TOKEN_DUPLICATED');
    expect(issue?.message).toContain('Тема письма:');
  });

  it('пустая подпись шаблона → SIGNATURE_MISSING', () => {
    expectBlocked(email({ signature: '' }), 'SIGNATURE_MISSING', 'Ошибка шаблона');
  });

  it('потеря даты в теме и ещё одной обязательности даёт несколько причин одновременно', () => {
    const result = email({
      subjectDoc: buildDoc(['Перенос без даты']),
      bodyDoc: supplierBody(supplierPartsWithout('penalty_block')),
    });
    expect(codes(result)).toEqual(expect.arrayContaining(['SUBJECT_DATE_MISSING', 'REQUIRED_FACT_MISSING']));
  });
});
