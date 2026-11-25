/**
 * Shared Structured Document Representation (AST) and Markdown Parser.
 * All document exporters (DOCX, PDF, HTML, PPTX, XLSX) consume this model
 * instead of running fragile per-exporter regexes over raw Markdown.
 */

export type InlineRun =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: InlineRun[] }
  | { type: 'italic'; children: InlineRun[] }
  | { type: 'strike'; children: InlineRun[] }
  | { type: 'code'; text: string }
  | { type: 'math'; tex: string }
  | { type: 'link'; label: InlineRun[]; url: string }
  | { type: 'image'; alt: string; url: string };

export interface ListItemNode {
  ordered: boolean;
  index: number;
  level: number;
  runs: InlineRun[];
}

export type DocumentBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; runs: InlineRun[] }
  | { type: 'paragraph'; runs: InlineRun[] }
  | { type: 'list'; ordered: boolean; items: ListItemNode[] }
  | { type: 'table'; headers: InlineRun[][]; alignments: Array<'left' | 'center' | 'right'>; rows: InlineRun[][][] }
  | { type: 'blockquote'; runs: InlineRun[] }
  | { type: 'callout'; kind: 'NOTE' | 'TIP' | 'WARNING' | 'IMPORTANT' | 'CAUTION'; title?: string; runs: InlineRun[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'math'; tex: string }
  | { type: 'image'; alt: string; url: string; caption?: string }
  | { type: 'hr' }
  | { type: 'pagebreak' };

export interface DocumentMetadata {
  title: string;
  author?: string;
  subject?: string;
  date?: string;
  headerText?: string;
  footerText?: string;
}

export interface StructuredDocument {
  metadata: DocumentMetadata;
  blocks: DocumentBlock[];
  rawSource: string;
}

const SAFE_URL_PROTOCOLS = /^(https?:|mailto:|tel:|#|\/)/i;
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i;

export function sanitizeExportUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '#';
  if (SAFE_URL_PROTOCOLS.test(trimmed) || SAFE_DATA_IMAGE.test(trimmed)) {
    return trimmed;
  }
  return '#';
}

/**
 * Parses inline Markdown tokens into a tree of InlineRun nodes.
 * Handles links, images, bold (** / __), italic (* / _), strikethrough (~~), inline code (`), and inline math ($...$).
 */
export function parseInlineMarkdown(input: string): InlineRun[] {
  if (!input) return [];
  const runs: InlineRun[] = [];
  let i = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += text;
    } else {
      runs.push({ type: 'text', text });
    }
  };

  while (i < input.length) {
    // Escaped character
    if (input[i] === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!~|$]/.test(input[i + 1])) {
      pushText(input[i + 1]);
      i += 2;
      continue;
    }

    // Inline image: ![alt](url)
    if (input[i] === '!' && input[i + 1] === '[') {
      const closeBracket = input.indexOf(']', i + 2);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(input, closeBracket + 2);
        if (closeParen !== -1) {
          const alt = input.slice(i + 2, closeBracket);
          const url = sanitizeExportUrl(input.slice(closeBracket + 2, closeParen));
          runs.push({ type: 'image', alt, url });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline link: [label](url)
    if (input[i] === '[') {
      const closeBracket = findMatchingBracket(input, i);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(input, closeBracket + 2);
        if (closeParen !== -1) {
          const labelRaw = input.slice(i + 1, closeBracket);
          const urlRaw = input.slice(closeBracket + 2, closeParen).split(/\s+/)[0] || '';
          runs.push({
            type: 'link',
            label: parseInlineMarkdown(labelRaw),
            url: sanitizeExportUrl(urlRaw),
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline code: `code`
    if (input[i] === '`') {
      let tickCount = 1;
      while (input[i + tickCount] === '`') tickCount++;
      const fence = '`'.repeat(tickCount);
      const end = input.indexOf(fence, i + tickCount);
      if (end !== -1) {
        runs.push({ type: 'code', text: input.slice(i + tickCount, end) });
        i = end + tickCount;
        continue;
      }
    }

    // Inline math: $expr$ (not $$)
    if (input[i] === '$' && input[i + 1] !== '$' && input[i + 1] && !/\s/.test(input[i + 1])) {
      const end = input.indexOf('$', i + 1);
      if (end > i + 1 && !/\s/.test(input[end - 1]) && !input.slice(i + 1, end).includes('\n')) {
        runs.push({ type: 'math', tex: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Bold + Italic: ***text*** or ___text___
    if ((input.startsWith('***', i) || input.startsWith('___', i)) && !/\s/.test(input[i + 3] || '')) {
      const marker = input.slice(i, i + 3);
      const end = input.indexOf(marker, i + 3);
      if (end !== -1) {
        runs.push({
          type: 'bold',
          children: [{ type: 'italic', children: parseInlineMarkdown(input.slice(i + 3, end)) }],
        });
        i = end + 3;
        continue;
      }
    }

    // Bold: **text** or __text__
    if ((input.startsWith('**', i) || input.startsWith('__', i)) && input[i + 2] && !/\s/.test(input[i + 2])) {
      const marker = input.slice(i, i + 2);
      const end = input.indexOf(marker, i + 2);
      if (end !== -1) {
        runs.push({ type: 'bold', children: parseInlineMarkdown(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (input.startsWith('~~', i) && input[i + 2] && !/\s/.test(input[i + 2])) {
      const end = input.indexOf('~~', i + 2);
      if (end !== -1) {
        runs.push({ type: 'strike', children: parseInlineMarkdown(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text* or _text_
    if ((input[i] === '*' || input[i] === '_') && input[i + 1] && !/\s/.test(input[i + 1])) {
      const marker = input[i];
      const prevChar = i > 0 ? input[i - 1] : ' ';
      // Avoid splitting snake_case words with _
      if (marker === '_' && /[a-zA-Z0-9]/.test(prevChar)) {
        pushText(input[i]);
        i++;
        continue;
      }
      const end = findClosingEmphasis(input, i + 1, marker);
      if (end !== -1) {
        runs.push({ type: 'italic', children: parseInlineMarkdown(input.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    pushText(input[i]);
    i++;
  }

  return runs;
}

function findMatchingBracket(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === '[') depth++;
    else if (str[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingParen(str: string, startIdx: number): number {
  let depth = 1;
  for (let i = startIdx; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === '(') depth++;
    else if (str[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingEmphasis(str: string, startIdx: number, marker: string): number {
  for (let i = startIdx; i < str.length; i++) {
    if (str[i] === '\\') {
      i++;
      continue;
    }
    if (str[i] === marker && str[i + 1] !== marker && !/\s/.test(str[i - 1] || '')) {
      if (marker === '_' && i + 1 < str.length && /[a-zA-Z0-9]/.test(str[i + 1])) {
        continue;
      }
      return i;
    }
  }
  return -1;
}

export function inlineRunsToPlainText(runs: InlineRun[]): string {
  return runs
    .map((r) => {
      switch (r.type) {
        case 'text':
          return r.text;
        case 'code':
          return r.text;
        case 'math':
          return r.tex;
        case 'bold':
        case 'italic':
        case 'strike':
          return inlineRunsToPlainText(r.children);
        case 'link':
          return inlineRunsToPlainText(r.label);
        case 'image':
          return r.alt || '[Image]';
      }
    })
    .join('');
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparatorRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim()));
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(line).map((cell) => {
    const c = cell.trim();
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

/**
 * Parses Markdown into a StructuredDocument AST.
 */
export function parseMarkdownToDocument(
  markdown: string,
  metadata: Partial<DocumentMetadata> = {},
): StructuredDocument {
  const source = typeof markdown === 'string' ? markdown : String(markdown ?? '');
  const lines = source.split(/\r?\n/);
  const blocks: DocumentBlock[] = [];

  let i = 0;

  // Optional YAML frontmatter
  let parsedTitle = metadata.title || '';
  if (lines[0]?.trim() === '---') {
    let endFm = -1;
    for (let k = 1; k < Math.min(lines.length, 30); k++) {
      if (lines[k].trim() === '---') {
        endFm = k;
        break;
      }
    }
    if (endFm !== -1) {
      for (let k = 1; k < endFm; k++) {
        const m = lines[k].match(/^title:\s*["']?(.+?)["']?$/i);
        if (m && !parsedTitle) parsedTitle = m[1].trim();
      }
      i = endFm + 1;
    }
  }

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Explicit pagebreak
    if (trimmed === '\\pagebreak' || trimmed === '<!-- pagebreak -->') {
      blocks.push({ type: 'pagebreak' });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(```+|~~~+)\s*([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const language = fenceMatch[2] || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeTrim = lines[i].trim();
        if (closeTrim.startsWith(fenceChar.repeat(fenceLen)) && closeTrim.replace(new RegExp(`\\${fenceChar}`, 'g'), '') === '') {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Display math block: $$ ... $$
    if (trimmed.startsWith('$$')) {
      if (trimmed.endsWith('$$') && trimmed.length > 4) {
        blocks.push({ type: 'math', tex: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const lastRest = lines[i].trim().slice(0, -2).trim();
        if (lastRest) mathLines.push(lastRest);
        i++;
      }
      blocks.push({ type: 'math', tex: mathLines.join('\n') });
      continue;
    }

    // Standalone image block: ![alt](url)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      blocks.push({
        type: 'image',
        alt: imgMatch[1].trim(),
        url: sanitizeExportUrl(imgMatch[2].trim()),
      });
      i++;
      continue;
    }

    // Headings H1-H6
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hMatch) {
      const level = Math.min(6, Math.max(1, hMatch[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
      const runs = parseInlineMarkdown(hMatch[2]);
      if (!parsedTitle && level === 1) {
        parsedTitle = inlineRunsToPlainText(runs);
      }
      blocks.push({ type: 'heading', level, runs });
      i++;
      continue;
    }

    // GFM Table: header row followed by separator row
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorRow(lines[i + 1])) {
      const headerCells = splitTableRow(trimmed);
      const alignments = parseTableAlignments(lines[i + 1]);
      const headers = headerCells.map((c) => parseInlineMarkdown(c));
      const rows: InlineRun[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowTrim = lines[i].trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        const cells = splitTableRow(rowTrim);
        // Normalize column count
        const normalized: InlineRun[][] = [];
        for (let c = 0; c < headers.length; c++) {
          normalized.push(parseInlineMarkdown(cells[c] ?? ''));
        }
        rows.push(normalized);
        i++;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    // Callout or Blockquote
    if (trimmed.startsWith('>')) {
      const calloutMatch = trimmed.match(/^>\s*\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s*(.*)$/i);
      if (calloutMatch) {
        const kind = calloutMatch[1].toUpperCase() as 'NOTE' | 'TIP' | 'WARNING' | 'IMPORTANT' | 'CAUTION';
        const quoteLines: string[] = [];
        if (calloutMatch[2]) quoteLines.push(calloutMatch[2]);
        i++;
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        blocks.push({
          type: 'callout',
          kind,
          runs: parseInlineMarkdown(quoteLines.join(' ')),
        });
        continue;
      }

      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({
        type: 'blockquote',
        runs: parseInlineMarkdown(quoteLines.join(' ')),
      });
      continue;
    }

    // Lists (unordered or ordered, supporting nesting by leading spaces)
    const listItemMatch = rawLine.match(/^(\s*)(?:([-*+])|(\d+)[.)])\s+(.+)$/);
    if (listItemMatch) {
      const rootOrdered = Boolean(listItemMatch[3]);
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)(?:([-*+])|(\d+)[.)])\s+(.+)$/);
        if (!m) break;
        const indentSpaces = m[1].replace(/\t/g, '  ').length;
        const level = Math.min(5, Math.floor(indentSpaces / 2));
        const ordered = Boolean(m[3]);
        const index = m[3] ? parseInt(m[3], 10) : 0;
        let text = m[4].trim();
        i++;
        // Continuation lines indented under the list item
        while (
          i < lines.length &&
          lines[i].trim() !== '' &&
          !/^(\s*)(?:([-*+])|(\d+)[.)])\s+/.test(lines[i]) &&
          !/^(#{1,6}\s|```|~~~|>|\$\$|---)/.test(lines[i].trim()) &&
          /^\s{2,}\S/.test(lines[i])
        ) {
          text += ' ' + lines[i].trim();
          i++;
        }
        items.push({
          ordered,
          index,
          level,
          runs: parseInlineMarkdown(text),
        });
      }
      blocks.push({ type: 'list', ordered: rootOrdered, items });
      continue;
    }

    // Paragraph (coalesce contiguous non-block lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const nextRaw = lines[i];
      const nextTrim = nextRaw.trim();
      if (
        !nextTrim ||
        /^(#{1,6}\s|```|~~~|>|\$\$|---|\\pagebreak|<!-- pagebreak -->)/.test(nextTrim) ||
        /^(\s*)(?:([-*+])|(\d+)[.)])\s+/.test(nextRaw) ||
        (nextTrim.includes('|') && i + 1 < lines.length && isTableSeparatorRow(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nextTrim);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      runs: parseInlineMarkdown(paraLines.join(' ')),
    });
  }

  return {
    metadata: {
      title: parsedTitle || metadata.title || 'Document',
      author: metadata.author || 'Ayatrisya Workspace',
      subject: metadata.subject || 'Exported Document',
      date: metadata.date || new Date().toISOString().slice(0, 10),
      headerText: metadata.headerText,
      footerText: metadata.footerText,
    },
    blocks,
    rawSource: source,
  };
}
