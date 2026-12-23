import { z } from 'zod';

export type EditorNode = { type: 'text'; text: string } | { type: 'token'; factId: string };

export type EditorDoc = { nodes: EditorNode[] };

const textNodeSchema = z
  .object({
    type: z.literal('text'),
    text: z.string().max(8000),
  })
  .strict();

const tokenNodeSchema = z
  .object({
    type: z.literal('token'),
    factId: z.string().min(1).max(200),
  })
  .strict();

export const editorDocSchema = z
  .object({
    nodes: z.array(z.union([textNodeSchema, tokenNodeSchema])).max(1200),
  })
  .strict();

export const UNKNOWN_FACT_PREFIX = 'unknown:';

/** Нормализация: соседние текстовые узлы склеиваются, пустые текстовые узлы удаляются. */
export function normalizeDoc(doc: EditorDoc): EditorDoc {
  const nodes: EditorNode[] = [];
  for (const node of doc.nodes) {
    if (node.type === 'text') {
      if (node.text.length === 0) continue;
      const last = nodes[nodes.length - 1];
      if (last && last.type === 'text') {
        last.text += node.text;
      } else {
        nodes.push({ type: 'text', text: node.text });
      }
    } else {
      nodes.push({ type: 'token', factId: node.factId });
    }
  }
  return { nodes };
}

export function emptyDoc(): EditorDoc {
  return { nodes: [] };
}

export function docsEqual(a: EditorDoc | null | undefined, b: EditorDoc | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function docKey(doc: EditorDoc | null | undefined): string {
  return JSON.stringify(doc ?? null);
}

/**
 * Разбор строки с маркерами `{{fact:<key>}}` в структурированный документ.
 * `resolveKey` возвращает factId для ключа (ключа факта или обезличенного alias).
 * Неизвестный маркер сохраняется как токен с id `unknown:<key>`, чтобы валидатор его заблокировал.
 */
export function parseMarkerText(text: string, resolveKey: (key: string) => string | null): EditorDoc {
  const nodes: EditorNode[] = [];
  const re = /\{\{fact:([A-Za-z0-9_-]+)\}\}/g;
  let lastIndex = 0;
  for (const match of text.matchAll(re)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push({ type: 'text', text: text.slice(lastIndex, index) });
    }
    const key = match[1] ?? '';
    const factId = resolveKey(key);
    nodes.push({ type: 'token', factId: factId ?? `${UNKNOWN_FACT_PREFIX}${key}` });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) {
    nodes.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return normalizeDoc({ nodes });
}

/** Сборка финального текста из документа: значения фактов подставляет только сервер. */
export function renderDoc(doc: EditorDoc, valueOf: (factId: string) => string | undefined): string {
  let result = '';
  for (const node of doc.nodes) {
    if (node.type === 'text') {
      result += node.text;
    } else {
      const value = valueOf(node.factId);
      result += value ?? '⟦неизвестный факт⟧';
    }
  }
  return result;
}

export function docTokenIds(doc: EditorDoc): string[] {
  const ids: string[] = [];
  for (const node of doc.nodes) {
    if (node.type === 'token') ids.push(node.factId);
  }
  return ids;
}

export function docPlainText(doc: EditorDoc): string {
  return doc.nodes
    .filter((node): node is Extract<EditorNode, { type: 'text' }> => node.type === 'text')
    .map((node) => node.text)
    .join('');
}

/** Количество символов Unicode (code points) в строке. */
export function countCodePoints(text: string): number {
  return [...text].length;
}

export function firstDigitFragment(text: string): string | null {
  // Ищем цифровую последовательность вместе с телефонным/числовым окружением.
  const match = /[+]?[\p{Nd}](?:[\p{Nd}\s().\-/]*[\p{Nd}])?/u.exec(text);
  return match ? match[0].trim() : null;
}

export function hasAnyDigit(text: string): boolean {
  return /\p{Nd}/u.test(text);
}

export function findUnknownPlaceholder(text: string): string | null {
  const match = /\{\{[^{}]*\}\}|\[\[[^\[\]]*\]\]/.exec(text);
  return match ? match[0] : null;
}
