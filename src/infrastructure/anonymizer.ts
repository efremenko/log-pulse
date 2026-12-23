import type { AnonymizedText, AnonymizerPort } from '@/application/ports';
import type { DemoAnonymizerFailure } from './config';

export type AnonymizationStage = 'regex' | 'ner' | 'scan' | 'unresolved';

export class AnonymizationError extends Error {
  readonly stage: AnonymizationStage;
  constructor(stage: AnonymizationStage, message: string) {
    super(message);
    this.name = 'AnonymizationError';
    this.stage = stage;
  }
}

type Category =
  | 'EMAIL'
  | 'PHONE'
  | 'ADDRESS'
  | 'DATE'
  | 'TIME'
  | 'ID'
  | 'NUMBER'
  | 'PERSON'
  | 'LOCATION';

interface StashItem {
  placeholder: string;
  raw: string;
  category: Category;
}

const SENTINEL_START = '\uE000';
const SENTINEL_END = '\uE001';
const SENTINEL_RE = /\uE000(\d+)\uE001/g;
const PSEUDONYM_RE = /\[\[[A-Z]+_\d+\]\]/g;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
const PHONE_RE =
  /(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b|\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{2,4}[\s-]?\d{2,4}\b|\b\d{3}[\s-]\d{3}[\s-]\d{2}[\s-]\d{2}\b|\b9\d{9}\b/gu;
const ADDRESS_RE =
  /(?:(?:г\.|город)\s*[А-ЯЁ][а-яё-]+(?:\s*,\s*)?)?(?:(?:ул\.|улица|пр-т|проспект|пер\.|переулок|ш\.|шоссе|б-р|бульвар|наб\.|набережная|пл\.|площадь|мкр\.|микрорайон)\s+[А-ЯЁA-Z][А-Яа-яЁёA-Za-z-]*(?:\s+[А-ЯЁA-Z][А-Яа-яЁёA-Za-z-]*){0,3})(?:\s*,\s*(?:д\.|дом|вл\.|владение|кв\.|корп\.|стр\.|оф\.|офис|пом\.|помещение)\s*[^,.;\n]+)*/gu;
const DATE_RE =
  /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+\d{4})?\b/gu;
const TIME_RE = /\b\d{1,2}:\d{2}(?::\d{2})?\b/gu;
const ID_RE =
  /(?<![\p{L}\p{N}])[A-Za-zА-Яа-яЁё]{1,6}[-_]?\d[\dA-Za-zА-Яа-яЁё._/-]*(?![\p{L}\p{N}])/gu;
const NUMBER_RE = /\d+(?:[ \u00A0]\d{3})*(?:[.,]\d+)?/gu;

const SURNAME =
  '(?:[А-ЯЁ][а-яё-]+(?:ов|ев|ёв|ин|ын|ский|ской|цкий|цкой|ова|ева|ёва|ина|ына|ская|цкая)(?:а|у|ом|ым|е|ой|ою|ы|ых|их)?)';
const CAP = '[А-ЯЁ][а-яё]+(?:-[А-ЯЁ]?[а-яё]+)?';

const FIRST_NAMES = [
  'Иван', 'Пётр', 'Петр', 'Александр', 'Алексей', 'Андрей', 'Антон', 'Артём', 'Артем', 'Борис', 'Вадим',
  'Василий', 'Виктор', 'Виталий', 'Владимир', 'Владислав', 'Григорий', 'Денис', 'Дмитрий', 'Евгений', 'Егор',
  'Игорь', 'Илья', 'Кирилл', 'Константин', 'Лев', 'Максим', 'Марк', 'Матвей', 'Михаил', 'Никита', 'Николай',
  'Олег', 'Павел', 'Роман', 'Руслан', 'Сергей', 'Станислав', 'Тимур', 'Фёдор', 'Федор', 'Юрий', 'Ярослав',
  'Анна', 'Алина', 'Анастасия', 'Валентина', 'Валерия', 'Вера', 'Виктория', 'Галина', 'Дарья', 'Екатерина',
  'Елена', 'Елизавета', 'Жанна', 'Зоя', 'Инна', 'Ирина', 'Ксения', 'Лариса', 'Людмила', 'Маргарита',
  'Марина', 'Мария', 'Надежда', 'Наталья', 'Наталия', 'Нина', 'Оксана', 'Олеся', 'Ольга', 'Полина', 'Раиса',
  'Светлана', 'Софья', 'София', 'Тамара', 'Татьяна', 'Ульяна', 'Юлия', 'Яна',
];

const LOCATION_FORMS = [
  'Москва', 'Москвы', 'Москве', 'Москву', 'Москвой', 'Москвою', 'Москве',
  'Санкт-Петербург', 'Санкт-Петербурга', 'Санкт-Петербурге', 'Санкт-Петербургу', 'Петербург', 'Петербурга', 'Петербурге',
  'Казань', 'Казани', 'Казанью', 'Новосибирск', 'Новосибирска', 'Новосибирске', 'Екатеринбург', 'Екатеринбурга', 'Екатеринбурге',
  'Нижний Новгород', 'Нижнего Новгорода', 'Нижнем Новгороде', 'Самара', 'Самары', 'Самаре', 'Омск', 'Омска', 'Омске',
  'Ростов-на-Дону', 'Ростова-на-Дону', 'Ростове-на-Дону', 'Уфа', 'Уфы', 'Уфе', 'Красноярск', 'Красноярска', 'Красноярске',
  'Воронеж', 'Воронежа', 'Воронеже', 'Пермь', 'Перми', 'Волгоград', 'Волгограда', 'Волгограде', 'Краснодар', 'Краснодара', 'Краснодаре',
  'Саратов', 'Саратова', 'Саратове', 'Тюмень', 'Тюмени', 'Тольятти', 'Ижевск', 'Ижевска', 'Ижевске', 'Барнаул', 'Барнаула', 'Барнауле',
  'Ульяновск', 'Ульяновска', 'Ульяновске', 'Иркутск', 'Иркутска', 'Иркутске', 'Хабаровск', 'Хабаровска', 'Хабаровске',
  'Ярославль', 'Ярославля', 'Ярославле', 'Владивосток', 'Владивостока', 'Владивостоке', 'Махачкала', 'Махачкалы', 'Махачкале',
  'Томск', 'Томска', 'Томске', 'Оренбург', 'Оренбурга', 'Оренбурге', 'Кемерово', 'Новокузнецк', 'Новокузнецка', 'Новокузнецке',
  'Рязань', 'Рязани', 'Астрахань', 'Астрахани', 'Пенза', 'Пензы', 'Пензе', 'Липецк', 'Липецка', 'Липецке', 'Киров', 'Кирова', 'Кирове',
  'Чебоксары', 'Тула', 'Тулы', 'Туле', 'Калининград', 'Калининграда', 'Калининграде', 'Сочи', 'Курск', 'Курска', 'Курске',
  'Ставрополь', 'Ставрополя', 'Ставрополе', 'Улан-Удэ', 'Тверь', 'Твери', 'Магнитогорск', 'Магнитогорска', 'Магнитогорске',
  'Иваново', 'Брянск', 'Брянска', 'Брянске', 'Белгород', 'Белгорода', 'Белгороде', 'Сургут', 'Сургута', 'Сургуте',
  'Владимир', 'Владимира', 'Владимире', 'Архангельск', 'Архангельска', 'Архангельске', 'Чита', 'Читы', 'Чите', 'Калуга', 'Калуги', 'Калуге',
  'Смоленск', 'Смоленска', 'Смоленске', 'Орёл', 'Орла', 'Орле', 'Орел', 'Саранск', 'Саранска', 'Саранске', 'Якутск', 'Якутска', 'Якутске',
  'Мурманск', 'Мурманска', 'Мурманске', 'Подольск', 'Подольска', 'Подольске', 'Химки', 'Люберцы', 'Мытищи', 'Красногорск', 'Красногорска',
  'Красногорске', 'Одинцово', 'Балашиха', 'Балашихи', 'Балашихе', 'Королёв', 'Королев', 'Домодедово', 'Внуково', 'Шереметьево', 'Домодедовской',
  'Тверская', 'Ленинградская', 'Московская',
];

const LOCATION_DICT_RE = new RegExp(
  `(?<![А-Яа-яЁёA-Za-z])(${[...LOCATION_FORMS]
    .sort((a, b) => b.length - a.length)
    .map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![А-Яа-яЁёA-Za-z])`,
  'gu',
);

const ADDRESS_SCAN_RE =
  /(?:^|[\s,.;:])(?:ул\.|улица|пр-т|проспект|пер\.|переулок|шоссе|набережная|бульвар|д\.\s*\d|кв\.\s*\d|г\.\s*[А-ЯЁ])/u;

export interface NerSpan {
  start: number;
  end: number;
  category: 'PERSON' | 'LOCATION';
  value: string;
}

interface NerPattern {
  re: RegExp;
  group: number;
  category: 'PERSON' | 'LOCATION';
}

const NER_PATTERNS: NerPattern[] = [
  // Фамилия Имя Отчество / Фамилия Имя
  { re: new RegExp(`${SURNAME}\\s+${CAP}(?:\\s+${CAP})?`, 'gu'), group: 0, category: 'PERSON' },
  // И.О. Фамилия и Фамилия И.О.
  { re: /[А-ЯЁ]\.\s?[А-ЯЁ]\.\s?[А-ЯЁ][а-яё-]+/gu, group: 0, category: 'PERSON' },
  { re: /[А-ЯЁ][а-яё-]+\s+[А-ЯЁ]\.[А-ЯЁ]\./gu, group: 0, category: 'PERSON' },
  // Имя + фамилия (по словарю имён)
  {
    re: new RegExp(`(?:${FIRST_NAMES.join('|')})\\s+${CAP}(?:\\s+${CAP})?`, 'gu'),
    group: 0,
    category: 'PERSON',
  },
  // ФИО после обращения/роли
  {
    re: /(?:водитель|сотрудник|менеджер|поставщик|гражданин|господин|г-н)\s+([А-ЯЁ][а-яё-]+(?:\s+[А-ЯЁ][а-яё-]+){0,2})/gu,
    group: 1,
    category: 'PERSON',
  },
  // Населённые пункты по словарю
  { re: LOCATION_DICT_RE, group: 1, category: 'LOCATION' },
  // Населённый пункт с явным маркером
  {
    re: /(?:г\.|город|деревня|посёлок|поселок|село|станица|хутор|республика|область)\s+([А-ЯЁ][а-яё-]+(?:-[А-ЯЁ][а-яё-]+)?)/gu,
    group: 1,
    category: 'LOCATION',
  },
];

/**
 * Локальный NER для русского языка: словари имён/городов и морфологические шаблоны ФИО.
 * Работает только в процессе приложения, не обращается к сети и не требует загрузки моделей.
 */
export class LocalNerRecognizer {
  recognize(text: string): NerSpan[] {
    const spans: NerSpan[] = [];
    for (const pattern of NER_PATTERNS) {
      pattern.re.lastIndex = 0;
      const re = pattern.re.global ? pattern.re : new RegExp(pattern.re.source, pattern.re.flags + 'g');
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        const value = match[pattern.group];
        if (!value) continue;
        const full = match[0];
        const offsetInFull = pattern.group === 0 ? 0 : full.lastIndexOf(value);
        const start = match.index + offsetInFull;
        const end = start + value.length;
        spans.push({ start, end, category: pattern.category, value });
        if (match[0].length === 0) re.lastIndex += 1;
      }
    }
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const result: NerSpan[] = [];
    let lastEnd = -1;
    for (const span of spans) {
      if (span.start < lastEnd) continue;
      result.push(span);
      lastEnd = span.end;
    }
    return result;
  }
}

class PseudonymCollector {
  private items: StashItem[] = [];
  private counters = new Map<Category, number>();

  next(category: Category, raw: string): string {
    const index = this.items.length;
    const count = (this.counters.get(category) ?? 0) + 1;
    this.counters.set(category, count);
    this.items.push({ placeholder: `[[${category}_${count}]]`, raw, category });
    return `${SENTINEL_START}${index}${SENTINEL_END}`;
  }

  replace(text: string, regex: RegExp, category: Category): string {
    const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
    // Уже обезличенные фрагменты (сентинелы) неделимы: последующие правила применяются
    // только к промежуткам обычного текста и не могут «переформатировать» или поглотить сентинел.
    const parts = text.split(/(\uE000\d+\uE001)/g);
    return parts
      .map((part) => {
        if (/^\uE000\d+\uE001$/.test(part)) return part;
        return part.replace(re, (match) => this.next(category, match));
      })
      .join('');
  }

  applySpans(text: string, spans: NerSpan[]): string {
    let result = '';
    let cursor = 0;
    for (const span of spans) {
      if (span.start < cursor) continue;
      result += text.slice(cursor, span.start);
      result += this.next(span.category, text.slice(span.start, span.end));
      cursor = span.end;
    }
    result += text.slice(cursor);
    return result;
  }

  finalize(text: string): AnonymizedText {
    const output = text.replace(SENTINEL_RE, (_m, index: string) => this.items[Number(index)]?.placeholder ?? '');
    if (output.includes(SENTINEL_START) || output.includes(SENTINEL_END)) {
      throw new AnonymizationError('unresolved', 'Остались неразрешённые маркеры обезличивания');
    }
    return {
      text: output,
      pseudonyms: this.items.map((item) => ({ placeholder: item.placeholder, category: item.category })),
    };
  }

  list(): StashItem[] {
    return [...this.items];
  }
}

export interface DemoAnonymizerOptions {
  failure?: DemoAnonymizerFailure | null;
  ner?: LocalNerRecognizer;
}

/**
 * Обезличивание до LLM: regex + локальный NER + контрольный скан (fail-closed).
 * При любой ошибке выбрасывает AnonymizationError — приложение не вызывает LLM.
 */
export class DemoAnonymizer implements AnonymizerPort {
  private readonly ner: LocalNerRecognizer;
  constructor(private readonly options: DemoAnonymizerOptions = {}) {
    this.ner = options.ner ?? new LocalNerRecognizer();
  }

  anonymize(text: string): AnonymizedText {
    const failure = this.options.failure ?? null;
    if (failure === 'regex') {
      throw new AnonymizationError('regex', 'Сбой regex-правил обезличивания');
    }
    const collector = new PseudonymCollector();
    let working: string;
    try {
      working = text;
      working = collector.replace(working, EMAIL_RE, 'EMAIL');
      working = collector.replace(working, PHONE_RE, 'PHONE');
      working = collector.replace(working, ADDRESS_RE, 'ADDRESS');
      working = collector.replace(working, DATE_RE, 'DATE');
      working = collector.replace(working, TIME_RE, 'TIME');
      working = collector.replace(working, ID_RE, 'ID');
      working = collector.replace(working, NUMBER_RE, 'NUMBER');
    } catch (error) {
      if (error instanceof AnonymizationError) throw error;
      throw new AnonymizationError('regex', 'Сбой regex-правил обезличивания');
    }

    if (failure === 'ner') {
      throw new AnonymizationError('ner', 'Сбой локального NER');
    }
    try {
      const spans = this.ner.recognize(working);
      working = collector.applySpans(working, spans);
    } catch (error) {
      if (error instanceof AnonymizationError) throw error;
      throw new AnonymizationError('ner', 'Сбой локального NER');
    }

    let anonymized: AnonymizedText;
    try {
      anonymized = collector.finalize(working);
    } catch (error) {
      if (error instanceof AnonymizationError) throw error;
      throw new AnonymizationError('unresolved', 'Не удалось собрать псевдонимы обезличивания');
    }

    if (failure === 'scan') {
      throw new AnonymizationError('scan', 'Сбой контрольного скана обезличивания');
    }
    this.controlScan(anonymized, collector.list());
    return anonymized;
  }

  private controlScan(anonymized: AnonymizedText, items: StashItem[]): void {
    const stripped = anonymized.text.replace(PSEUDONYM_RE, ' ');
    if (/[\p{Nd}]/u.test(stripped)) {
      throw new AnonymizationError('scan', 'Контрольный скан: в обезличенном тексте остались цифры');
    }
    if (stripped.includes('@') || EMAIL_RE.test(stripped)) {
      EMAIL_RE.lastIndex = 0;
      throw new AnonymizationError('scan', 'Контрольный скан: в обезличенном тексте остался email');
    }
    EMAIL_RE.lastIndex = 0;
    PHONE_RE.lastIndex = 0;
    if (PHONE_RE.test(stripped)) {
      throw new AnonymizationError('scan', 'Контрольный скан: в обезличенном тексте остался телефон');
    }
    if (ADDRESS_SCAN_RE.test(stripped)) {
      throw new AnonymizationError('scan', 'Контрольный скан: в обезличенном тексте остался адрес');
    }
    for (const item of items) {
      const raw = item.raw.trim();
      if (raw.length >= 3 && stripped.includes(raw)) {
        throw new AnonymizationError('scan', 'Контрольный скан: обнаружено непреобразованное значение');
      }
    }
    if (anonymized.text.includes(SENTINEL_START) || anonymized.text.includes(SENTINEL_END)) {
      throw new AnonymizationError('scan', 'Контрольный скан: обнаружены служебные маркеры');
    }
  }
}
