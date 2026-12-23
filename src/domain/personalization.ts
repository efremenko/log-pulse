import type { Audience, Channel } from './catalogs';
import { renderDoc, type EditorDoc } from './editor';
import { FACT_VALUE } from './facts';
import { linkedNumbersOfKind, type LinkedNumber } from './wms';

export interface PersonalizationFact {
  id: string;
  key: string;
  value: string;
}

/**
 * Итоговый текст сообщения для конкретного получателя.
 * «Лайт»-персонализация: для поставщика факт `affected_supplies` подставляется
 * из его связанных поставок (`recipient.linked`), без отдельного шаблона и вызова LLM.
 * Остальные факты общие для потока, подпись письма добавляется сервером.
 */
export function personalizeFinalText(args: {
  audience: Audience;
  channel: Channel;
  bodyDoc: EditorDoc;
  subjectDoc?: EditorDoc | null;
  facts: PersonalizationFact[];
  linked?: LinkedNumber[] | null;
  signature: string;
}): { finalText: string; finalSubject: string | null } {
  const factsById = new Map(args.facts.map((fact) => [fact.id, fact]));
  const affectedSupplies = args.facts.find((fact) => fact.key === 'affected_supplies');
  const supplies = linkedNumbersOfKind(args.linked, 'supply');

  const valueOf = (factId: string): string | undefined => {
    const fact = factsById.get(factId);
    if (!fact) return undefined;
    if (args.audience === 'SUPPLIER' && affectedSupplies && factId === affectedSupplies.id) {
      return supplies.length > 0 ? supplies.join(', ') : FACT_VALUE.noSupplies;
    }
    return fact.value;
  };

  const renderedBody = renderDoc(args.bodyDoc, valueOf);
  const isEmail = args.channel === 'EMAIL';
  const signature = args.signature.trim();
  const finalText = isEmail
    ? `${renderedBody}${signature.length > 0 ? `\n\n${args.signature}` : ''}`
    : renderedBody;
  const finalSubject =
    isEmail && args.subjectDoc ? renderDoc(args.subjectDoc, valueOf).trim() || null : null;

  return { finalText, finalSubject };
}
