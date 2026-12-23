'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import { Lock } from 'lucide-react';
import { normalizeDoc, type EditorDoc, type EditorNode } from '@/domain/editor';

const ZWSP = '\u200B';
const DIGIT_RE = /\p{Nd}/u;
const PROTECTED_HINT = 'Цифры и номера защищены';

const CHIP_LOCK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';

export interface ProtectedEditorHandle {
  focus(): void;
  insertToken(factId: string): boolean;
  getDoc(): EditorDoc;
}

export interface ProtectedEditorProps {
  id: string;
  label: string;
  value: EditorDoc;
  onChange(doc: EditorDoc): void;
  factLabels: Record<string, string>;
  disabled?: boolean;
  multiline?: boolean;
  placeholder?: string;
  describedBy?: string;
  invalid?: boolean;
  onFocus?: () => void;
}

function createChip(doc: Document, factId: string, label: string): HTMLElement {
  const chip = doc.createElement('span');
  chip.className = 'editor__token';
  chip.dataset.factId = factId;
  chip.setAttribute('contenteditable', 'false');
  chip.title = `Защищённый факт: ${label}`;
  const icon = doc.createElement('span');
  icon.className = 'editor__token-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = CHIP_LOCK_SVG;
  chip.appendChild(icon);
  chip.appendChild(doc.createTextNode(label));
  return chip;
}

function renderDocToDom(root: HTMLElement, doc: EditorDoc, factLabels: Record<string, string>): void {
  const ownerDoc = root.ownerDocument;
  root.textContent = '';
  const normalized = normalizeDoc(doc);
  for (const node of normalized.nodes) {
    if (node.type === 'text') {
      root.appendChild(ownerDoc.createTextNode(node.text));
    } else {
      const label = factLabels[node.factId] ?? (node.factId.startsWith('unknown:') ? node.factId.slice('unknown:'.length) : 'Неизвестный факт');
      root.appendChild(createChip(ownerDoc, node.factId, label));
    }
  }
  root.appendChild(ownerDoc.createTextNode(ZWSP));
}

function pushText(nodes: EditorNode[], raw: string): void {
  const text = raw.replaceAll(ZWSP, '');
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    nodes.push({ type: 'text', text });
  }
}

function readFragment(fragment: Node): EditorDoc {
  const nodes: EditorNode[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      pushText(nodes, node.textContent ?? '');
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const factId = el.dataset.factId;
    if (factId) {
      nodes.push({ type: 'token', factId });
      return;
    }
    if (el.tagName === 'BR') {
      pushText(nodes, '\n');
      return;
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P';
    if (isBlock && nodes.length > 0) pushText(nodes, '\n');
    if (isBlock && el.childNodes.length === 1 && (el.firstChild as HTMLElement | null)?.tagName === 'BR') {
      pushText(nodes, '\n');
      return;
    }
    el.childNodes.forEach(walk);
  };
  fragment.childNodes.forEach(walk);
  return normalizeDoc({ nodes });
}

function domToDoc(root: HTMLElement): EditorDoc {
  return readFragment(root);
}

function docsSame(a: EditorDoc, b: EditorDoc): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function rangeInside(root: HTMLElement): Range | null {
  if (typeof window === 'undefined') return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  return range;
}

function fragmentHasToken(fragment: Node): boolean {
  if (fragment.nodeType === 1) {
    const el = fragment as HTMLElement;
    if (el.dataset.factId) return true;
    if (el.querySelector('[data-fact-id]')) return true;
  }
  const children = (fragment as ParentNode).childNodes;
  if (!children) return false;
  for (const child of Array.from(children)) {
    if (fragmentHasToken(child)) return true;
  }
  return false;
}

/**
 * Проверяет, затронет ли операция защищённый токен.
 * direction: 'backward' | 'forward' | 'selection'
 */
function mutationTouchesToken(root: HTMLElement, range: Range, direction: 'backward' | 'forward'): boolean {
  if (!range.collapsed) {
    for (const chip of Array.from(root.querySelectorAll<HTMLElement>('[data-fact-id]'))) {
      if (range.intersectsNode(chip)) return true;
    }
    const fragment = range.cloneContents();
    if (fragmentHasToken(fragment)) return true;
    const selected = readFragment(fragment);
    return selected.nodes.some((node) => node.type === 'token');
  }
  try {
    if (direction === 'backward') {
      const before = root.ownerDocument.createRange();
      before.selectNodeContents(root);
      before.setEnd(range.startContainer, range.startOffset);
      const fragment = before.cloneContents();
      const doc = readFragment(fragment);
      return doc.nodes[doc.nodes.length - 1]?.type === 'token';
    }
    const after = root.ownerDocument.createRange();
    after.selectNodeContents(root);
    after.setStart(range.endContainer, range.endOffset);
    const fragment = after.cloneContents();
    const doc = readFragment(fragment);
    return doc.nodes[0]?.type === 'token';
  } catch {
    return true;
  }
}

function selectionTouchesToken(root: HTMLElement): boolean {
  const range = rangeInside(root);
  if (!range) return false;
  if (!range.collapsed) return mutationTouchesToken(root, range, 'forward');
  return false;
}

export const ProtectedEditor = forwardRef<ProtectedEditorHandle, ProtectedEditorProps>(function ProtectedEditor(
  {
    id,
    label,
    value,
    onChange,
    factLabels,
    disabled = false,
    multiline = true,
    placeholder,
    describedBy,
    invalid = false,
    onFocus,
  },
  forwardedRef,
) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<EditorDoc>(value);
  const valueRef = useRef<EditorDoc>(value);
  const onChangeRef = useRef(onChange);
  const factLabelsRef = useRef(factLabels);
  const [hint, setHint] = useState<string | null>(null);

  valueRef.current = value;
  onChangeRef.current = onChange;
  factLabelsRef.current = factLabels;

  // Синхронизация DOM с внешним значением (загрузка, регенерация, откат):
  // перестраиваем DOM только если он расходится с моделью, чтобы не терять каретку.
  useEffect(() => {
    const root = editorRef.current;
    if (!root) return;
    const current = domToDoc(root);
    if (!docsSame(current, value)) {
      renderDocToDom(root, value, factLabels);
      lastEmittedRef.current = value;
    }
  }, [value, factLabels, disabled]);

  const showHint = useCallback((message = PROTECTED_HINT) => {
    setHint(message);
  }, []);

  const emitFromDom = useCallback(() => {
    const root = editorRef.current;
    if (!root) return;
    const next = domToDoc(root);
    if (!docsSame(next, lastEmittedRef.current)) {
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    }
  }, []);

  const placeCaretAtEnd = useCallback((root: HTMLElement) => {
    const selection = window.getSelection();
    if (!selection) return;
    const range = root.ownerDocument.createRange();
    const last = root.lastChild;
    if (last && last.nodeType === 3) {
      range.setStart(last, (last.textContent ?? '').length);
    } else {
      range.selectNodeContents(root);
      range.collapse(false);
    }
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  const applyEdit = useCallback(
    (mutator: (range: Range, root: HTMLElement) => void) => {
      const root = editorRef.current;
      if (!root) return;
      root.focus();
      let range = rangeInside(root);
      if (!range) {
        placeCaretAtEnd(root);
        range = rangeInside(root);
      }
      if (!range) return;
      mutator(range, root);
      emitFromDom();
    },
    [emitFromDom, placeCaretAtEnd],
  );

  const insertTextAtCaret = useCallback(
    (raw: string) => {
      let text = raw.replace(/\r\n?/g, '\n');
      if (!multiline) text = text.replace(/\n+/g, ' ');
      if (!text) return;
      applyEdit((range, root) => {
        range.deleteContents();
        const textNode = root.ownerDocument.createTextNode(text);
        range.insertNode(textNode);
        const after = root.ownerDocument.createRange();
        after.setStart(textNode, textNode.textContent?.length ?? 0);
        after.collapse(true);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(after);
      });
    },
    [applyEdit, multiline],
  );

  const insertToken = useCallback(
    (factId: string): boolean => {
      const root = editorRef.current;
      if (!root || disabled) return false;
      root.focus();
      let range = rangeInside(root);
      if (!range) {
        placeCaretAtEnd(root);
        range = rangeInside(root);
      }
      if (!range) return false;
      if (!range.collapsed && mutationTouchesToken(root, range, 'forward')) {
        showHint();
        return false;
      }
      const label = factLabelsRef.current[factId] ?? 'Неизвестный факт';
      range.deleteContents();
      const chip = createChip(root.ownerDocument, factId, label);
      const spacer = root.ownerDocument.createTextNode(ZWSP);
      range.insertNode(chip);
      chip.parentNode?.insertBefore(spacer, chip.nextSibling);
      const after = root.ownerDocument.createRange();
      after.setStart(spacer, 0);
      after.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(after);
      setHint(null);
      emitFromDom();
      return true;
    },
    [disabled, emitFromDom, placeCaretAtEnd, showHint],
  );

  useImperativeHandle(
    forwardedRef,
    () => ({
      focus: () => editorRef.current?.focus(),
      insertToken,
      getDoc: () => (editorRef.current ? domToDoc(editorRef.current) : valueRef.current),
    }),
    [insertToken],
  );

  const processBeforeInput = useCallback(
    (event: InputEvent) => {
      if (disabled) return;
      const root = editorRef.current;
      if (!root) return;
      const inputType = event.inputType ?? '';
      const data = typeof event.data === 'string' ? event.data : '';

      if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
        event.preventDefault();
        if (multiline) {
          insertTextAtCaret('\n');
        }
        return;
      }

      const isInsert = inputType.startsWith('insert') || inputType === 'insertReplacementText';
      if (isInsert && DIGIT_RE.test(data)) {
        event.preventDefault();
        showHint();
        return;
      }

      const range = rangeInside(root);
      if (!range) return;

      if (inputType.startsWith('delete')) {
        const direction = /Forward/.test(inputType) ? 'forward' : 'backward';
        if (mutationTouchesToken(root, range, direction)) {
          event.preventDefault();
          showHint();
        }
        return;
      }

      if (isInsert && !range.collapsed && mutationTouchesToken(root, range, 'forward')) {
        event.preventDefault();
        showHint();
      }
    },
    [disabled, insertTextAtCaret, multiline, showHint],
  );

  // Нативный beforeinput (а не синтетический onBeforeInput React, который
  // собирается из keypress/compositionend) — ловит IME, мобильный ввод,
  // автозамену и вставку в обход клавиатуры.
  useEffect(() => {
    const root = editorRef.current;
    if (!root) return;
    const listener = (event: Event) => processBeforeInput(event as InputEvent);
    root.addEventListener('beforeinput', listener);
    return () => root.removeEventListener('beforeinput', listener);
  }, [processBeforeInput]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const root = editorRef.current;
    if (!root) return;

    if (event.key.length === 1 && DIGIT_RE.test(event.key)) {
      event.preventDefault();
      showHint();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      // Горячие клавиши копирования/вырезания обрабатываются событиями copy/cut/paste.
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (multiline) insertTextAtCaret('\n');
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      const range = rangeInside(root);
      if (range && mutationTouchesToken(root, range, event.key === 'Backspace' ? 'backward' : 'forward')) {
        event.preventDefault();
        showHint();
      }
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    const root = editorRef.current;
    if (!root) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (DIGIT_RE.test(text)) {
      showHint();
      return;
    }
    if (selectionTouchesToken(root)) {
      showHint();
      return;
    }
    setHint(null);
    insertTextAtCaret(text);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    const root = editorRef.current;
    if (!root) return;
    const text = event.dataTransfer?.getData('text/plain') ?? '';
    if (DIGIT_RE.test(text)) {
      showHint();
      return;
    }
    if (!text) return;
    if (selectionTouchesToken(root)) {
      showHint();
      return;
    }
    setHint(null);
    insertTextAtCaret(text);
  };

  const handleCut = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const root = editorRef.current;
    if (root && selectionTouchesToken(root)) {
      event.preventDefault();
      showHint();
    }
  };

  const handleInput = () => {
    if (disabled) return;
    setHint(null);
    emitFromDom();
  };

  const handleBlur = (_event: FocusEvent<HTMLDivElement>) => {
    if (disabled) return;
    emitFromDom();
  };

  const describedByIds = [`${id}-lock-note`, describedBy].filter(Boolean).join(' ');
  const hintId = `${id}-hint`;

  return (
    <div className={`editor-shell${disabled ? ' editor-shell--disabled' : ''}`}>
      <div className="editor-toolbar" id={`${id}-lock-note`}>
        <Lock size={13} aria-hidden="true" />
        {PROTECTED_HINT}
      </div>
      <div
        ref={editorRef}
        id={id}
        className={`editor${multiline ? '' : ' editor--single'}`}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline={multiline}
        aria-label={label}
        aria-disabled={disabled || undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={`${describedByIds}${hint ? ` ${hintId}` : ''}`}
        data-placeholder={placeholder ?? ''}
        data-testid={`editor-${id}`}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onDrop={handleDrop}
        onCut={handleCut}
        onInput={handleInput}
        onBlur={handleBlur}
        onFocus={() => onFocus?.()}
      />
      {hint ? (
        <div className="editor-hint" id={hintId} role="alert">
          <Lock size={14} aria-hidden="true" />
          {hint}
        </div>
      ) : null}
    </div>
  );
});
