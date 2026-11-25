import { downloadBlob } from '@/storage/backup';
import {
  inlineRunsToPlainText,
  parseMarkdownToDocument,
  sanitizeExportUrl,
  type DocumentBlock,
  type InlineRun,
  type StructuredDocument,
} from './document-model';

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineHtml(runs: InlineRun[]): string {
  return runs
    .map((r) => {
      switch (r.type) {
        case 'text':
          return escapeHtml(r.text);
        case 'bold':
          return `<strong>${renderInlineHtml(r.children)}</strong>`;
        case 'italic':
          return `<em>${renderInlineHtml(r.children)}</em>`;
        case 'strike':
          return `<del>${renderInlineHtml(r.children)}</del>`;
        case 'code':
          return `<code>${escapeHtml(r.text)}</code>`;
        case 'math':
          return `<span class="math-inline">${escapeHtml(r.tex)}</span>`;
        case 'link': {
          const href = sanitizeExportUrl(r.url);
          return `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${renderInlineHtml(r.label)}</a>`;
        }
        case 'image': {
          const src = sanitizeExportUrl(r.url);
          return src === '#' ? escapeHtml(`[Image: ${r.alt}]`) : `<img src="${escapeHtml(src)}" alt="${escapeHtml(r.alt)}" />`;
        }
      }
    })
    .join('');
}

function renderBlockHtml(block: DocumentBlock): string {
  switch (block.type) {
    case 'heading':
      return `<h${block.level}>${renderInlineHtml(block.runs)}</h${block.level}>`;
    case 'paragraph':
      return `<p>${renderInlineHtml(block.runs)}</p>`;
    case 'blockquote':
      return `<blockquote>${renderInlineHtml(block.runs)}</blockquote>`;
    case 'callout':
      return `<aside class="callout callout-${block.kind.toLowerCase()}"><strong>${escapeHtml(block.kind)}</strong>: ${renderInlineHtml(block.runs)}</aside>`;
    case 'code':
      return `<pre><code class="language-${escapeHtml(block.language)}">${escapeHtml(block.code)}</code></pre>`;
    case 'math':
      return `<div class="math-block">${escapeHtml(block.tex)}</div>`;
    case 'image': {
      const src = sanitizeExportUrl(block.url);
      return `<figure>${src === '#' ? `<div>[Image: ${escapeHtml(block.alt)}]</div>` : `<img src="${escapeHtml(src)}" alt="${escapeHtml(block.alt)}" />`}${block.alt ? `<figcaption>${escapeHtml(block.alt)}</figcaption>` : ''}</figure>`;
    }
    case 'hr':
      return `<hr />`;
    case 'pagebreak':
      return `<div class="page-break" aria-hidden="true"></div>`;
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = block.items
        .map((it) => `<li style="margin-left:${it.level * 1.25}rem">${renderInlineHtml(it.runs)}</li>`)
        .join('');
      return `<${tag}>${items}</${tag}>`;
    }
    case 'table': {
      const ths = block.headers
        .map((h, i) => `<th style="text-align:${block.alignments[i] || 'left'}">${renderInlineHtml(h)}</th>`)
        .join('');
      const trs = block.rows
        .map(
          (row) =>
            `<tr>${row.map((cell, i) => `<td style="text-align:${block.alignments[i] || 'left'}">${renderInlineHtml(cell)}</td>`).join('')}</tr>`,
        )
        .join('');
      return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
    }
  }
}

/**
 * Renders a StructuredDocument to a self-contained, semantic, XSS-safe HTML5 document.
 */
export function buildHtmlFromStructuredDocument(doc: StructuredDocument): string {
  const title = escapeHtml(doc.metadata.title || 'Document');
  const body = doc.blocks.map(renderBlockHtml).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    :root { color-scheme: light; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; background: #ffffff; max-width: 860px; margin: 2.5rem auto; padding: 0 1.5rem; line-height: 1.65; }
    h1, h2, h3, h4, h5, h6 { color: #0f172a; line-height: 1.25; margin-top: 1.6em; margin-bottom: 0.5em; }
    pre { background: #f8fafc; border-left: 3px solid #7c3aed; padding: 0.9rem 1rem; border-radius: 6px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9rem; }
    code { background: #f1f5f9; color: #4338ca; padding: 0.15em 0.35em; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
    pre code { background: transparent; color: inherit; padding: 0; }
    blockquote { border-left: 3px solid #94a3b8; margin: 1rem 0; padding: 0.25rem 1rem; color: #475569; font-style: italic; }
    .callout { border-left: 4px solid #6366f1; background: #eef2ff; padding: 0.75rem 1rem; border-radius: 6px; margin: 1rem 0; }
    .callout-warning, .callout-caution { border-left-color: #d97706; background: #fef3c7; }
    table { width: 100%; border-collapse: collapse; margin: 1.25rem 0; font-size: 0.95rem; }
    th, td { border: 1px solid #cbd5e1; padding: 0.55rem 0.75rem; }
    th { background: #f1f5f9; color: #0f172a; font-weight: 600; }
    tr:nth-child(even) td { background: #f8fafc; }
    img { max-width: 100%; height: auto; border-radius: 6px; }
    a { color: #2563eb; }
    .math-block { background: #f8fafc; padding: 0.75rem; text-align: center; font-family: Georgia, serif; font-style: italic; margin: 1rem 0; border-radius: 6px; }
    .page-break { page-break-after: always; break-after: page; }
    @media print { body { margin: 0; max-width: 100%; } }
  </style>
</head>
<body>
  <article>
    <header><h1>${title}</h1></header>
    ${body}
  </article>
</body>
</html>`;
}

export function buildHtmlFromMarkdown(title: string, markdown: string): string {
  return buildHtmlFromStructuredDocument(parseMarkdownToDocument(markdown, { title }));
}

export interface CsvExportOptions {
  delimiter?: string;
  includeBom?: boolean;
}

export function escapeCsvCell(value: unknown, delimiter = ','): string {
  const str = value === null || value === undefined ? '' : String(value);
  const needsQuotes =
    str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r');
  if (!needsQuotes) return str;
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Generates an RFC 4180 compliant CSV string with optional UTF-8 BOM.
 */
export function buildCsvString(
  headers: string[],
  rows: Array<Array<unknown>>,
  options: CsvExportOptions = {},
): string {
  const delimiter = options.delimiter ?? ',';
  const lines: string[] = [];
  if (headers.length > 0) {
    lines.push(headers.map((h) => escapeCsvCell(h, delimiter)).join(delimiter));
  }
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell, delimiter)).join(delimiter));
  }
  const csv = lines.join('\r\n') + (lines.length > 0 ? '\r\n' : '');
  return options.includeBom ? `\uFEFF${csv}` : csv;
}

export function buildCsvFromStructuredDocument(
  doc: StructuredDocument,
  options: CsvExportOptions = {},
): string {
  const firstTable = doc.blocks.find((b) => b.type === 'table');
  if (firstTable && firstTable.type === 'table') {
    return buildCsvString(
      firstTable.headers.map((h) => inlineRunsToPlainText(h)),
      firstTable.rows.map((r) => r.map((c) => inlineRunsToPlainText(c))),
      options,
    );
  }
  return buildCsvString(
    ['Block', 'Content'],
    doc.blocks.map((b) => [
      b.type,
      'runs' in b ? inlineRunsToPlainText(b.runs) : 'code' in b ? b.code : '',
    ]),
    options,
  );
}

export function downloadHtmlDocument(content: string, filename: string, title?: string): void {
  const html = buildHtmlFromMarkdown(title || filename.replace(/\.html?$/i, ''), content);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  downloadBlob(blob, filename.endsWith('.html') ? filename : `${filename}.html`);
}

export function downloadCsvDocument(
  headers: string[],
  rows: Array<Array<unknown>>,
  filename: string,
  options: CsvExportOptions = { includeBom: true },
): void {
  const csv = buildCsvString(headers, rows, options);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}
