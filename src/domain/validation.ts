import type { Audience, Channel, EventTypeCode, TermCode } from './catalogs';
import {
  countCodePoints,
  docPlainText,
  firstDigitFragment,
  hasAnyDigit,
  normalizeDoc,
  renderDoc,
  type EditorDoc,
} from './editor';

export interface ValidationFact {
  id: string;
  key: string;
  label: string;
  value: string;
}

export interface ValidationIssue {
  code: string;
  message: string;
  fragment?: string;
  factKey?: string;
  /** Где найдена ошибка: в теле сообщения или в теме письма (для группировки в UI). */
  scope?: 'body' | 'subject';
}

export interface ValidationInput {
  audience: Audience;
  channel: Channel;
  eventType: EventTypeCode;
  termCode: TermCode;
  requiredKeys: string[];
  allowedOptionalKeys: string[];
  subjectRequiredKeys: string[];
  facts: ValidationFact[];
  bodyDoc: EditorDoc;
  /** Только для EMAIL. */
  subjectDoc: EditorDoc | null;
  signature: string;
  maxOccurrencesPerFact?: number;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  renderedBody: string;
  renderedSubject: string | null;
  finalText: string;
  finalSubject: string | null;
  charCount: number;
  segments: number;
  smsStatus: 'ok' | 'warning' | 'blocked' | 'not_applicable';
}

export const SMS_LIMIT = 160;
export const SMS_MAX = 320;

export const VALIDATION_MESSAGES = {
  subjectEmpty: 'Тема письма не заполнена',
  subjectMultiline: 'Тема письма должна быть в одну строку',
  subjectDateMissing: 'В теме письма должен остаться защищённый факт: дата события',
  signatureMissing: 'Ошибка шаблона: отсутствует обязательная подпись письма',
  digits: (fragment: string) => `Обнаружены незащищённые цифры: «${fragment}»`,
  placeholder: (fragment: string) => `Недопустимый плейсхолдер: «${fragment}»`,
  unknownToken: 'Неизвестный защищённый факт',
  foreignToken: (label: string) => `Факт «${label}» не относится к этому потоку`,
  duplicated: (label: string) => `Факт «${label}» встречается чаще допустимого (дублирование запрещено)`,
  missing: (label: string) => `Потерян обязательный факт: ${label}`,
  smsTooLong: (count: number) => `Превышен лимит SMS: ${count} символов (максимум ${SMS_MAX})`,
  emptySignature: 'Ошибка шаблона: подпись письма пуста',
  emptyBody: 'Текст сообщения пуст',
  subjectInBody: 'В теле письма не должно быть строки «Тема:» — тема заполняется отдельно',
  signatureInBody: 'В теле письма не должно быть собственной подписи — фиксированная подпись добавляется сервером',
} as const;

const PLACEHOLDER_RE = /\{\{[^{}]*\}\}|\[\[[^[\]]*\]\]|⟦[^⟧]*⟧/;

function pushIssue(issues: ValidationIssue[], issue: ValidationIssue): void {
  if (issues.some((x) => x.code === issue.code && x.message === issue.message && x.fragment === issue.fragment)) {
    return;
  }
  issues.push(issue);
}

function scanTextNode(text: string, issues: ValidationIssue[]): void {
  if (hasAnyDigit(text)) {
    const fragment = firstDigitFragment(text) ?? text.slice(0, 40);
    pushIssue(issues, { code: 'DIGIT_IN_TEXT', message: VALIDATION_MESSAGES.digits(fragment), fragment });
  }
  const placeholderMatch = PLACEHOLDER_RE.exec(text);
  if (placeholderMatch) {
    pushIssue(issues, {
      code: 'UNKNOWN_PLACEHOLDER',
      message: VALIDATION_MESSAGES.placeholder(placeholderMatch[0]),
      fragment: placeholderMatch[0],
    });
  }
}

interface DocInspection {
  occurrences: Map<string, number>;
  issues: ValidationIssue[];
  scope: 'body' | 'subject';
}

function inspectDoc(
  doc: EditorDoc,
  options: {
    scope: 'body' | 'subject';
    factsById: Map<string, ValidationFact>;
    factsByKey: Map<string, ValidationFact>;
    requiredKeys: string[];
    optionalKeys: Set<string>;
    subjectRequiredKeys: string[];
  },
): DocInspection {
  const { scope, factsById, factsByKey, requiredKeys, optionalKeys, subjectRequiredKeys } = options;
  const issues: ValidationIssue[] = [];
  const occurrences = new Map<string, number>();
  const normalized = normalizeDoc(doc);

  for (const node of normalized.nodes) {
    if (node.type === 'text') {
      scanTextNode(node.text, issues);
      continue;
    }
    const fact = factsById.get(node.factId);
    if (!fact) {
      const suffix = node.factId.startsWith('unknown:') ? node.factId.slice('unknown:'.length) : null;
      const fragment = suffix ? `{{fact:${suffix}}}` : 'неизвестный токен';
      pushIssue(issues, {
        code: 'UNKNOWN_TOKEN',
        message: VALIDATION_MESSAGES.unknownToken,
        fragment,
        scope,
      });
      continue;
    }
    if (scope === 'subject') {
      if (!subjectRequiredKeys.includes(fact.key)) {
        pushIssue(issues, {
          code: 'FOREIGN_TOKEN',
          message: VALIDATION_MESSAGES.foreignToken(fact.label),
          fragment: fact.label,
          factKey: fact.key,
          scope,
        });
        continue;
      }
    } else if (!requiredKeys.includes(fact.key) && !optionalKeys.has(fact.key)) {
      pushIssue(issues, {
        code: 'FOREIGN_TOKEN',
        message: VALIDATION_MESSAGES.foreignToken(fact.label),
        fragment: fact.label,
        factKey: fact.key,
        scope,
      });
      continue;
    }
    occurrences.set(fact.key, (occurrences.get(fact.key) ?? 0) + 1);
  }

  // Неизвестные маркеры, попавшие в текст как обычные символы, уже пойманы scanTextNode.
  void factsByKey;
  return { occurrences, issues, scope };
}

export function validateStreamDocument(input: ValidationInput): ValidationResult {
  const issues: ValidationIssue[] = [];
  const isEmail = input.channel === 'EMAIL';
  const factsById = new Map(input.facts.map((f) => [f.id, f]));
  const factsByKey = new Map(input.facts.map((f) => [f.key, f]));
  const bodyDoc = normalizeDoc(input.bodyDoc);
  const subjectDoc = isEmail ? normalizeDoc(input.subjectDoc ?? { nodes: [] }) : null;
  const optionalKeys = new Set(input.allowedOptionalKeys);
  const maxOccurrences = input.maxOccurrencesPerFact ?? 1;
  const valueOf = (factId: string) => factsById.get(factId)?.value;

  const body = inspectDoc(bodyDoc, {
    scope: 'body',
    factsById,
    factsByKey,
    requiredKeys: input.requiredKeys,
    optionalKeys,
    subjectRequiredKeys: input.subjectRequiredKeys,
  });
  for (const issue of body.issues) pushIssue(issues, issue);

  // Кратность: каждый факт не более одного раза (защита от дублирования токена).
  for (const [key, count] of body.occurrences) {
    if (count > maxOccurrences) {
      const fact = factsByKey.get(key);
      pushIssue(issues, {
        code: 'TOKEN_DUPLICATED',
        message: VALIDATION_MESSAGES.duplicated(fact?.label ?? key),
        fragment: fact?.value,
        factKey: key,
        scope: 'body',
      });
    }
  }
  // Обязательные факты тела.
  for (const key of input.requiredKeys) {
    if (!body.occurrences.has(key)) {
      const fact = factsByKey.get(key);
      pushIssue(issues, {
        code: 'REQUIRED_FACT_MISSING',
        message: VALIDATION_MESSAGES.missing(fact?.label ?? key),
        factKey: key,
        scope: 'body',
      });
    }
  }

  const textBody = docPlainText(bodyDoc);
  if (bodyDoc.nodes.length === 0) {
    pushIssue(issues, { code: 'EMPTY_BODY', message: VALIDATION_MESSAGES.emptyBody });
  }
  if (isEmail) {
    if (/(?:^|\n)\s*тема(?:\s+письма)?\s*:/i.test(textBody)) {
      pushIssue(issues, { code: 'SUBJECT_IN_BODY', message: VALIDATION_MESSAGES.subjectInBody });
    }
    const signature = input.signature.trim();
    if (
      /с\s+уважением/i.test(textBody) ||
      /служба\s+поддержки\s+logpulse/i.test(textBody) ||
      (signature.length > 0 && textBody.includes(signature))
    ) {
      pushIssue(issues, { code: 'SIGNATURE_IN_BODY', message: VALIDATION_MESSAGES.signatureInBody });
    }
  }

  const renderedBody = renderDoc(bodyDoc, valueOf);

  let renderedSubject: string | null = null;
  let finalSubject: string | null = null;
  if (isEmail && subjectDoc) {
    const subject = inspectDoc(subjectDoc, {
      scope: 'subject',
      factsById,
      factsByKey,
      requiredKeys: input.requiredKeys,
      optionalKeys,
      subjectRequiredKeys: input.subjectRequiredKeys,
    });
    for (const issue of subject.issues) pushIssue(issues, issue);
    for (const [key, count] of subject.occurrences) {
      if (count > maxOccurrences) {
        const fact = factsByKey.get(key);
        pushIssue(issues, {
          code: 'TOKEN_DUPLICATED',
          message: `Тема письма: ${VALIDATION_MESSAGES.duplicated(fact?.label ?? key)}`,
          fragment: fact?.value,
          factKey: key,
          scope: 'subject',
        });
      }
    }
    for (const key of input.subjectRequiredKeys) {
      if (!subject.occurrences.has(key)) {
        const fact = factsByKey.get(key);
        pushIssue(issues, {
          code: key === 'event_date' ? 'SUBJECT_DATE_MISSING' : 'REQUIRED_FACT_MISSING',
          message:
            key === 'event_date'
              ? VALIDATION_MESSAGES.subjectDateMissing
              : VALIDATION_MESSAGES.missing(fact?.label ?? key),
          factKey: key,
          scope: 'subject',
        });
      }
    }
    const subjectPlain = docPlainText(subjectDoc);
    if (/[\r\n]/.test(subjectPlain)) {
      pushIssue(issues, { code: 'SUBJECT_MULTILINE', message: VALIDATION_MESSAGES.subjectMultiline });
    }
    renderedSubject = renderDoc(subjectDoc, valueOf);
    if (renderedSubject.trim().length === 0) {
      pushIssue(issues, { code: 'SUBJECT_EMPTY', message: VALIDATION_MESSAGES.subjectEmpty });
    }
    finalSubject = renderedSubject.trim();
  }

  if (isEmail && input.signature.trim().length === 0) {
    pushIssue(issues, { code: 'SIGNATURE_MISSING', message: VALIDATION_MESSAGES.signatureMissing });
  }

  const charCount = countCodePoints(renderedBody);
  const segments = charCount === 0 ? 0 : Math.ceil(charCount / SMS_LIMIT);
  let smsStatus: ValidationResult['smsStatus'] = 'not_applicable';
  if (!isEmail) {
    if (charCount > SMS_MAX) {
      smsStatus = 'blocked';
      pushIssue(issues, { code: 'SMS_TOO_LONG', message: VALIDATION_MESSAGES.smsTooLong(charCount), fragment: String(charCount) });
    } else if (charCount > SMS_LIMIT) {
      smsStatus = 'warning';
    } else {
      smsStatus = 'ok';
    }
  }

  const finalText = isEmail
    ? `${renderedBody}${input.signature.trim().length > 0 ? `\n\n${input.signature}` : ''}`
    : renderedBody;

  void textBody;
  return {
    valid: issues.length === 0,
    issues,
    renderedBody,
    renderedSubject,
    finalText,
    finalSubject,
    charCount,
    segments,
    smsStatus,
  };
}

/** Причины блокировки строки получателя. */
export function recipientStatusForValidation(
  channel: Channel,
  validation: ValidationResult,
): { status: 'OK' | 'WARNING' | 'BLOCKED'; reasons: string[] } {
  if (!validation.valid) {
    return { status: 'BLOCKED', reasons: validation.issues.map((i) => i.message) };
  }
  if (channel === 'SMS' && validation.charCount > SMS_LIMIT) {
    return { status: 'WARNING', reasons: ['SMS занимает 2 сегмента (161–320 символов)'] };
  }
  return { status: 'OK', reasons: [] };
}
