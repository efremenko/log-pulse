import { describe, expect, it } from 'vitest';
import {
  AnonymizationError,
  DemoAnonymizer,
  LocalNerRecognizer,
} from '@/infrastructure/anonymizer';

const PSEUDONYM_RE = /\[\[[A-Z]+_\d+\]\]/g;

function digitsOutsidePseudonyms(text: string): string {
  return text.replace(PSEUDONYM_RE, ' ');
}

describe('DemoAnonymizer: обезличивание regex + локальный NER (fail-closed)', () => {
  const anonymizer = new DemoAnonymizer();

  it('заменяет телефон, email, ФИО, адрес, даты, время, идентификаторы и числа на псевдонимы', () => {
    const raw =
      'Водитель Иванов Иван Иванович, тел. +7 (900) 123-45-67, почта Ivan.Petrov@Example.test. Приедет 10.03.2026 в 14:30.';
    const result = anonymizer.anonymize(raw);
    expect(result.text).toBe(
      'Водитель [[PERSON_1]], тел. [[PHONE_1]], почта [[EMAIL_1]]. Приедет [[DATE_1]] в [[TIME_1]].',
    );
    const placeholders = result.pseudonyms.map((p) => p.placeholder);
    expect(placeholders).toEqual(
      expect.arrayContaining(['[[EMAIL_1]]', '[[PHONE_1]]', '[[DATE_1]]', '[[TIME_1]]', '[[PERSON_1]]']),
    );
    // Каждый псевдоним имеет формат [[КАТЕГОРИЯ_N]].
    for (const p of placeholders) expect(p).toMatch(/^\[\[[A-Z]+_\d+\]\]$/);
  });

  it('canary: сырые ПДн не остаются в обезличенном тексте ни в каком виде', () => {
    const canaries = [
      'Иванов Иван Иванович',
      '+7 (900) 123-45-67',
      'Ivan.Petrov@Example.test',
      '10.03.2026',
      '14:30',
      'г. Москва, ул. Тверская, д. 15, кв. 7',
      'П-12345',
      '138 500',
    ];
    const raw = `Водитель ${canaries[0]}, тел. ${canaries[1]}, почта ${canaries[2]}. Объект: ${canaries[5]}. Приедет ${canaries[3]} в ${canaries[4]}. Поставка № ${canaries[6]} на сумму ${canaries[7]} руб.`;
    const result = anonymizer.anonymize(raw);
    for (const canary of canaries) {
      expect(result.text, `canary «${canary}» не должен остаться`).not.toContain(canary);
    }
    // Вне псевдонимов цифр нет.
    expect(digitsOutsidePseudonyms(result.text)).not.toMatch(/\p{Nd}/u);
    expect(digitsOutsidePseudonyms(result.text)).not.toMatch(/\d/);
    expect(result.text).not.toContain('@');
  });

  it('обезличивает ФИО в формате Фамилия И.О. и И.О. Фамилия, города и организации', () => {
    const result = anonymizer.anonymize('Сотрудник Петров И.С. и И.О. Сидоров из города Казань, заказчик ООО «Ромашка».');
    expect(result.text).not.toContain('Петров');
    expect(result.text).not.toContain('Сидоров');
    expect(result.text).not.toContain('Казань');
    expect(result.text).toContain('[[PERSON_');
    expect(result.text).toContain('[[LOCATION_');
  });

  it('несколько телефонов и email получают разные псевдонимы с раздельными счётчиками', () => {
    const result = anonymizer.anonymize(
      'Звоните +7 900 111-22-33 или 8 (900) 444-55-66; почта a@b.test, c@d.test.',
    );
    expect(result.text).toContain('[[PHONE_1]]');
    expect(result.text).toContain('[[PHONE_2]]');
    expect(result.text).toContain('[[EMAIL_1]]');
    expect(result.text).toContain('[[EMAIL_2]]');
  });

  it('текст без ПДн возвращается без изменений и без псевдонимов', () => {
    const raw = 'Просим перенести слот приёмки. Просьба учесть график.';
    const result = anonymizer.anonymize(raw);
    expect(result.text).toBe(raw);
    expect(result.pseudonyms).toEqual([]);
  });

  it('не трогает обычные русские слова (без ложных срабатываний NER)', () => {
    const raw = 'Уважаемые партнёры! Приёмка временно приостановлена, подробности не раскрываются.';
    const result = anonymizer.anonymize(raw);
    expect(result.text).toBe(raw);
  });

  it('fail-closed: сбой regex-этапа → AnonymizationError(stage=regex)', () => {
    const failing = new DemoAnonymizer({ failure: 'regex' });
    let caught: unknown;
    try {
      failing.anonymize('Текст с телефоном +7 900 123-45-67');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AnonymizationError);
    expect((caught as AnonymizationError).stage).toBe('regex');
  });

  it('fail-closed: сбой локального NER → AnonymizationError(stage=ner)', () => {
    const failing = new DemoAnonymizer({ failure: 'ner' });
    expect(() => failing.anonymize('Иванов Иван, +7 900 123-45-67')).toThrowError(AnonymizationError);
    try {
      failing.anonymize('Текст');
    } catch (error) {
      expect((error as AnonymizationError).stage).toBe('ner');
    }
  });

  it('fail-closed: сбой контрольного скана → AnonymizationError(stage=scan)', () => {
    const failing = new DemoAnonymizer({ failure: 'scan' });
    try {
      failing.anonymize('Текст без ПДн');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AnonymizationError);
      expect((error as AnonymizationError).stage).toBe('scan');
    }
  });

  it('fail-closed: текст, который regex не смог обезличить (не-ASCII цифры), отлавливается контрольным сканом', () => {
    // NUMBER_RE работает с \d (ASCII), поэтому арабо-индийские цифры не заменяются;
    // контрольный скан обязан это заметить и прервать обезличивание.
    expect(() => anonymizer.anonymize('Код терминала ١٢٣')).toThrowError(AnonymizationError);
    try {
      anonymizer.anonymize('Код терминала ١٢٣');
    } catch (error) {
      expect((error as AnonymizationError).stage).toBe('scan');
    }
  });

  it('LocalNerRecognizer находит ФИО и города с корректными границами', () => {
    const ner = new LocalNerRecognizer();
    const text = 'Контакт Сидоров Пётр Алексеевич, город Казань.';
    const spans = ner.recognize(text);
    const values = spans.map((s) => s.value);
    expect(values).toContain('Сидоров Пётр Алексеевич');
    expect(values).toContain('Казань');
    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.value);
    }
  });
});
