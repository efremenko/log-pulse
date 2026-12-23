import { describe, expect, it } from 'vitest';
import {
  countCodePoints,
  docPlainText,
  hasAnyDigit,
  normalizeDoc,
  parseMarkerText,
  renderDoc,
  type EditorDoc,
} from '@/domain/editor';
import { SMS_LIMIT, SMS_MAX, validateStreamDocument, type ValidationFact } from '@/domain/validation';
import { FIXED_SIGNATURE } from '@/domain/templates';

const FACT_VALUE = '+7 123 123-45-67';
const factId = 'fact-phone';

const facts: ValidationFact[] = [
  { id: factId, key: 'contact_phone', label: 'Телефон для вопросов', value: FACT_VALUE },
  { id: 'fact-obj', key: 'object_name', label: 'Объект', value: 'Южные ворота' },
  { id: 'fact-phone-2', key: 'other_phone', label: 'Другой телефон', value: '+7 999 000-00-00' },
];

function smsDocWithLength(target: number): EditorDoc {
  // Токен contact_phone обязателен; общий итоговый текст должен быть ровно target code points.
  const prefix = 'Текст SMS: ';
  const valueLen = countCodePoints(FACT_VALUE);
  const fillerLen = target - countCodePoints(prefix) - valueLen;
  return {
    nodes: [
      { type: 'text', text: prefix },
      { type: 'token', factId },
      { type: 'text', text: ' ' + 'а'.repeat(Math.max(0, fillerLen - 1)) },
    ],
  };
}

function validateSms(target: number) {
  return validateStreamDocument({
    audience: 'DRIVER',
    channel: 'SMS',
    eventType: 'IT_OUTAGE',
    termCode: 'H4',
    requiredKeys: ['contact_phone'],
    allowedOptionalKeys: ['object_name'],
    subjectRequiredKeys: [],
    facts,
    bodyDoc: smsDocWithLength(target),
    subjectDoc: null,
    signature: FIXED_SIGNATURE,
  });
}

describe('SMS: подсчёт символов Unicode (code points) в финальном тексте', () => {
  it('кириллица считается по 1 символу на букву', () => {
    expect(countCodePoints('Привет')).toBe(6);
    expect(countCodePoints('ёЁйЙ')).toBe(4);
  });

  it('перевод строки = 1 символ', () => {
    expect(countCodePoints('а\nб')).toBe(3);
    expect(countCodePoints('а\r\nб')).toBe(4);
  });

  it('эмодзи считается по code points, а не по UTF-16 units', () => {
    expect('😀'.length).toBe(2);
    expect(countCodePoints('😀')).toBe(1);
    expect(countCodePoints('а😀б')).toBe(3);
  });

  it('значения токенов подставляются в финальный текст и учитываются в длине', () => {
    const doc: EditorDoc = {
      nodes: [
        { type: 'text', text: 'Звоните: ' },
        { type: 'token', factId },
      ],
    };
    const rendered = renderDoc(doc, (id) => (id === factId ? FACT_VALUE : undefined));
    expect(rendered).toBe('Звоните: +7 123 123-45-67');
    expect(countCodePoints(rendered)).toBe('Звоните: +7 123 123-45-67'.length);
  });

  it('неизвестный токен в SMS блокируется, а не рендерится молча', () => {
    const result = validateStreamDocument({
      audience: 'DRIVER',
      channel: 'SMS',
      eventType: 'IT_OUTAGE',
      termCode: 'H4',
      requiredKeys: ['contact_phone'],
      allowedOptionalKeys: [],
      subjectRequiredKeys: [],
      facts,
      bodyDoc: {
        nodes: [
          { type: 'text', text: 'Текст ' },
          { type: 'token', factId: 'nope' },
        ],
      },
      subjectDoc: null,
      signature: FIXED_SIGNATURE,
    });
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === 'UNKNOWN_TOKEN')).toBe(true);
    expect(result.issues.some((i) => i.code === 'REQUIRED_FACT_MISSING')).toBe(true);
  });
});

describe('SMS-лимиты: 160 / 161 / 320 / 321 символ', () => {
  it(`лимиты объявлены: ${SMS_LIMIT} и ${SMS_MAX}`, () => {
    expect(SMS_LIMIT).toBe(160);
    expect(SMS_MAX).toBe(320);
  });

  it('160 символов → 1 сегмент, ok, подтверждение разрешено', () => {
    const doc = smsDocWithLength(160);
    expect(countCodePoints(renderDoc(doc, () => FACT_VALUE))).toBe(160);
    const result = validateSms(160);
    expect(result.valid).toBe(true);
    expect(result.charCount).toBe(160);
    expect(result.segments).toBe(1);
    expect(result.smsStatus).toBe('ok');
  });

  it('161 символ → 2 сегмента, warning, подтверждение разрешено', () => {
    const result = validateSms(161);
    expect(result.valid).toBe(true);
    expect(result.charCount).toBe(161);
    expect(result.segments).toBe(2);
    expect(result.smsStatus).toBe('warning');
  });

  it('320 символов → 2 сегмента, warning, подтверждение разрешено', () => {
    const result = validateSms(320);
    expect(result.valid).toBe(true);
    expect(result.charCount).toBe(320);
    expect(result.segments).toBe(2);
    expect(result.smsStatus).toBe('warning');
  });

  it('321 символ → блокировка с причиной SMS_TOO_LONG', () => {
    const result = validateSms(321);
    expect(result.valid).toBe(false);
    expect(result.charCount).toBe(321);
    expect(result.segments).toBe(3);
    expect(result.smsStatus).toBe('blocked');
    const issue = result.issues.find((i) => i.code === 'SMS_TOO_LONG');
    expect(issue?.message).toBe('Превышен лимит SMS: 321 символов (максимум 320)');
  });

  it('эмодзи в SMS учитываются по code points: 320 code points — warning, 321 с эмодзи — blocked', () => {
    // База ровно 320 code points (кириллица); добавляем один эмодзи (2 UTF-16 units, но 1 code point).
    const base = smsDocWithLength(320);
    expect(countCodePoints(renderDoc(base, () => FACT_VALUE))).toBe(320);
    const withEmoji = normalizeDoc({
      nodes: [...base.nodes, { type: 'text', text: '😀' }],
    });
    const rendered = renderDoc(withEmoji, () => FACT_VALUE);
    expect(rendered.length).toBe(322); // UTF-16 length
    expect(countCodePoints(rendered)).toBe(321); // code points

    const r321 = validateStreamDocument({
      audience: 'DRIVER',
      channel: 'SMS',
      eventType: 'IT_OUTAGE',
      termCode: 'H4',
      requiredKeys: ['contact_phone'],
      allowedOptionalKeys: ['object_name'],
      subjectRequiredKeys: [],
      facts,
      bodyDoc: withEmoji,
      subjectDoc: null,
      signature: FIXED_SIGNATURE,
    });
    expect(r321.charCount).toBe(321);
    expect(r321.smsStatus).toBe('blocked');
    expect(r321.valid).toBe(false);

    // Тот же объём в UTF-16 (322 units), но 320 code points за счёт замены двух букв на эмодзи — warning.
    const base318 = smsDocWithLength(318);
    const withEmoji320 = normalizeDoc({
      nodes: [...base318.nodes, { type: 'text', text: '😀😀' }],
    });
    const rendered320 = renderDoc(withEmoji320, () => FACT_VALUE);
    expect(rendered320.length).toBe(322);
    expect(countCodePoints(rendered320)).toBe(320);
    const r320 = validateStreamDocument({
      audience: 'DRIVER',
      channel: 'SMS',
      eventType: 'IT_OUTAGE',
      termCode: 'H4',
      requiredKeys: ['contact_phone'],
      allowedOptionalKeys: ['object_name'],
      subjectRequiredKeys: [],
      facts,
      bodyDoc: withEmoji320,
      subjectDoc: null,
      signature: FIXED_SIGNATURE,
    });
    expect(r320.charCount).toBe(320);
    expect(r320.smsStatus).toBe('warning');
    expect(r320.valid).toBe(true);
  });

  it('перевод строки в SMS считается за 1 символ', () => {
    const base = smsDocWithLength(159);
    const doc = normalizeDoc({ nodes: [...base.nodes, { type: 'text', text: '\n' }, { type: 'text', text: 'x' }] });
    const result = validateStreamDocument({
      audience: 'DRIVER',
      channel: 'SMS',
      eventType: 'IT_OUTAGE',
      termCode: 'H4',
      requiredKeys: ['contact_phone'],
      allowedOptionalKeys: ['object_name'],
      subjectRequiredKeys: [],
      facts,
      bodyDoc: doc,
      subjectDoc: null,
      signature: FIXED_SIGNATURE,
    });
    expect(result.charCount).toBe(161);
    expect(result.smsStatus).toBe('warning');
  });
});

describe('editor helpers', () => {
  it('normalizeDoc склеивает соседние текстовые узлы и удаляет пустые', () => {
    expect(
      normalizeDoc({
        nodes: [
          { type: 'text', text: '' },
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
          { type: 'token', factId: 'f1' },
          { type: 'text', text: 'c' },
        ],
      }),
    ).toEqual({
      nodes: [
        { type: 'text', text: 'ab' },
        { type: 'token', factId: 'f1' },
        { type: 'text', text: 'c' },
      ],
    });
  });

  it('parseMarkerText превращает маркеры в токены, неизвестные — в unknown:-токены', () => {
    const doc = parseMarkerText('Дата {{fact:event_date}}, объект {{fact:object_name}} и {{fact:zzz}}.', (key) =>
      key === 'event_date' ? 'f-date' : key === 'object_name' ? 'f-obj' : null,
    );
    expect(doc).toEqual({
      nodes: [
        { type: 'text', text: 'Дата ' },
        { type: 'token', factId: 'f-date' },
        { type: 'text', text: ', объект ' },
        { type: 'token', factId: 'f-obj' },
        { type: 'text', text: ' и ' },
        { type: 'token', factId: 'unknown:zzz' },
        { type: 'text', text: '.' },
      ],
    });
  });

  it('docPlainText оставляет только текст, hasAnyDigit ловит Unicode-цифры', () => {
    const doc: EditorDoc = {
      nodes: [
        { type: 'text', text: 'Сумма ' },
        { type: 'token', factId: 'x' },
        { type: 'text', text: ' руб.' },
      ],
    };
    expect(docPlainText(doc)).toBe('Сумма  руб.');
    expect(hasAnyDigit('abc')).toBe(false);
    expect(hasAnyDigit('abc5')).toBe(true);
    expect(hasAnyDigit('٥')).toBe(true); // арабо-индийская цифра
    expect(hasAnyDigit('٣')).toBe(true);
  });
});
