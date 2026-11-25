import { downloadBlob } from '@/storage/backup';
import {
  inlineRunsToPlainText,
  parseMarkdownToDocument,
  sanitizeExportUrl,
  type InlineRun,
  type StructuredDocument,
} from './export/document-model';

export interface PDFExportOptions {
  title: string;
  author?: string;
  subject?: string;
  fontSize?: number;
  lineHeight?: number;
  margin?: number;
}

const WINANSI_SPECIAL: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

const UNICODE_ASCII_FALLBACKS: Record<string, string> = {
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '≈': '~=',
  '→': '->',
  '←': '<-',
  '↔': '<->',
  '⇒': '=>',
  '∑': 'SUM',
  '∏': 'PROD',
  '√': 'sqrt',
  '∞': 'inf',
  '∫': 'int',
  '∂': 'd',
  'Δ': 'Delta',
  'α': 'alpha',
  'β': 'beta',
  'γ': 'gamma',
  'δ': 'delta',
  'θ': 'theta',
  'λ': 'lambda',
  'μ': 'mu',
  'π': 'pi',
  'σ': 'sigma',
  'φ': 'phi',
  'ω': 'omega',
  '✓': '[v]',
  '✔': '[v]',
  '✗': '[x]',
  '✘': '[x]',
  '◦': '-',
  '▪': '*',
  '▸': '>',
};

/**
 * Normalizes any Unicode text into clean WinAnsi-compatible bytes (escaped for PDF literal strings)
 * so Type1 fonts with /WinAnsiEncoding never emit UTF-8 mojibake.
 */
function encodePdfLiteral(text: string): string {
  let out = '';
  const source = String(text ?? '');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const code = ch.charCodeAt(0);
    if (code === 0x5c) {
      out += '\\\\';
    } else if (code === 0x28) {
      out += '\\(';
    } else if (code === 0x29) {
      out += '\\)';
    } else if (code === 0x0d || code === 0x0a || code === 0x09) {
      out += ' ';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (code >= 0xa0 && code <= 0xff) {
      out += String.fromCharCode(code);
    } else if (WINANSI_SPECIAL[code] !== undefined) {
      out += String.fromCharCode(WINANSI_SPECIAL[code]);
    } else if (UNICODE_ASCII_FALLBACKS[ch]) {
      out += UNICODE_ASCII_FALLBACKS[ch];
    } else {
      const decomposed = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      if (decomposed && /^[\x20-\x7e]+$/.test(decomposed)) {
        out += decomposed;
      } else {
        out += '?';
      }
    }
  }
  return out;
}

function stringToLatin1Bytes(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function estimateTextWidthPt(text: string, fontSize: number, fontKey: string): number {
  if (fontKey === 'F5') return text.length * fontSize * 0.6;
  const boldMult = fontKey === 'F2' || fontKey === 'F4' ? 1.07 : 1.0;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ') units += 0.28;
    else if ('ilIjtf1.,:;\'"!|[]()'.includes(ch)) units += 0.29;
    else if ('MWmw@%'.includes(ch)) units += 0.78;
    else if (ch >= 'A' && ch <= 'Z') units += 0.67;
    else if (ch >= '0' && ch <= '9') units += 0.56;
    else units += 0.51;
  }
  return units * fontSize * boldMult;
}

interface FlatSpan {
  text: string;
  font: 'F1' | 'F2' | 'F3' | 'F4' | 'F5';
  color: string;
  linkUrl?: string;
}

function flattenInlineRuns(
  runs: InlineRun[],
  opts: { bold?: boolean; italic?: boolean; color?: string; linkUrl?: string } = {},
): FlatSpan[] {
  const out: FlatSpan[] = [];
  const baseColor = opts.color || '0.18 0.21 0.27';

  for (const run of runs) {
    switch (run.type) {
      case 'text': {
        const font =
          opts.bold && opts.italic ? 'F4' : opts.bold ? 'F2' : opts.italic ? 'F3' : 'F1';
        out.push({ text: run.text, font, color: baseColor, linkUrl: opts.linkUrl });
        break;
      }
      case 'bold':
        out.push(...flattenInlineRuns(run.children, { ...opts, bold: true }));
        break;
      case 'italic':
        out.push(...flattenInlineRuns(run.children, { ...opts, italic: true }));
        break;
      case 'strike':
        out.push(...flattenInlineRuns(run.children, opts));
        break;
      case 'code':
        out.push({ text: run.text, font: 'F5', color: '0.26 0.22 0.79', linkUrl: opts.linkUrl });
        break;
      case 'math':
        out.push({ text: run.tex, font: 'F3', color: '0.19 0.18 0.51', linkUrl: opts.linkUrl });
        break;
      case 'link': {
        const safe = sanitizeExportUrl(run.url);
        out.push(
          ...flattenInlineRuns(run.label, {
            ...opts,
            color: '0.15 0.39 0.92',
            linkUrl: safe !== '#' ? safe : undefined,
          }),
        );
        break;
      }
      case 'image':
        out.push({ text: `[Image: ${run.alt || 'image'}]`, font: 'F3', color: '0.39 0.45 0.55' });
        break;
    }
  }
  return out;
}

function wrapSpansToLines(spans: FlatSpan[], maxWidthPt: number, fontSize: number): FlatSpan[][] {
  const lines: FlatSpan[][] = [];
  let currentLine: FlatSpan[] = [];
  let currentWidth = 0;

  const pushNewLine = () => {
    lines.push(currentLine);
    currentLine = [];
    currentWidth = 0;
  };

  for (const span of spans) {
    const words = span.text.split(/(\s+)/);
    for (const token of words) {
      if (!token) continue;
      const tokenWidth = estimateTextWidthPt(token, fontSize, span.font);
      if (currentLine.length > 0 && currentWidth + tokenWidth > maxWidthPt && token.trim().length > 0) {
        pushNewLine();
        if (token.trim().length === 0) continue;
      }

      // Break single oversized token
      if (tokenWidth > maxWidthPt && token.trim().length > 0) {
        let rest = token;
        while (rest.length > 0) {
          const maxChars = Math.max(4, Math.floor((maxWidthPt - currentWidth) / (fontSize * 0.55)));
          const slice = rest.slice(0, maxChars);
          rest = rest.slice(maxChars);
          currentLine.push({ ...span, text: slice });
          currentWidth += estimateTextWidthPt(slice, fontSize, span.font);
          if (rest.length > 0) pushNewLine();
        }
      } else {
        const prev = currentLine[currentLine.length - 1];
        if (
          prev &&
          prev.font === span.font &&
          prev.color === span.color &&
          prev.linkUrl === span.linkUrl
        ) {
          prev.text += token;
        } else {
          currentLine.push({ ...span, text: token });
        }
        currentWidth += tokenWidth;
      }
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push(currentLine);
  }
  return lines;
}

function wrapMonospaceLines(code: string, maxWidthPt: number, fontSize: number): string[] {
  const maxChars = Math.max(20, Math.floor(maxWidthPt / (fontSize * 0.6)));
  const out: string[] = [];
  for (const raw of code.split('\n')) {
    if (raw.length <= maxChars) {
      out.push(raw);
    } else {
      for (let i = 0; i < raw.length; i += maxChars) {
        out.push(raw.slice(i, i + maxChars));
      }
    }
  }
  return out;
}

interface PdfLinkAnnotation {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  url: string;
}

interface PdfImageResource {
  name: string;
  objId: number;
  width: number;
  height: number;
  bytes: Uint8Array;
}

function parseJpegImage(url: string): { bytes: Uint8Array; width: number; height: number } | null {
  const m = url.match(/^data:image\/jpe?g;base64,(.+)$/i);
  if (!m) return null;
  const clean = m[1].replace(/\s+/g, '');
  const bytes =
    typeof Buffer !== 'undefined'
      ? new Uint8Array(Buffer.from(clean, 'base64'))
      : Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xc0 || marker === 0xc2) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return width > 0 && height > 0 ? { bytes, width, height } : null;
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) {
      offset += 2;
      continue;
    }
    const len = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (len < 2) break;
    offset += 2 + len;
  }
  return null;
}

type LayoutAtom =
  | { kind: 'rich-line'; spans: FlatSpan[]; fontSize: number; lineHeight: number; indentX: number; keepWithNext?: boolean; prefix?: string }
  | { kind: 'code-line'; text: string; fontSize: number; lineHeight: number }
  | { kind: 'callout-line'; spans: FlatSpan[]; fontSize: number; lineHeight: number; borderColor: string; fillColor: string }
  | { kind: 'table-row'; cells: FlatSpan[][][]; isHeader: boolean; rowHeight: number; colWidths: number[]; headerRef?: LayoutAtom }
  | { kind: 'hr'; height: number }
  | { kind: 'spacer'; height: number }
  | { kind: 'pagebreak' }
  | { kind: 'image-jpeg'; imgName: string; drawW: number; drawH: number; caption?: string };

export function generatePdfFromStructuredDocument(
  doc: StructuredDocument,
  options: Partial<PDFExportOptions> = {},
): Uint8Array {
  const title = options.title || doc.metadata.title || 'Document';
  const author = options.author || doc.metadata.author || 'Ayatrisya Workspace';
  const subject = options.subject || doc.metadata.subject || 'Exported Document';

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const marginX = options.margin ?? 50;
  const marginTop = 58;
  const marginBottom = 48;
  const contentWidth = pageWidth - marginX * 2;
  const printableHeight = pageHeight - marginTop - marginBottom;

  const atoms: LayoutAtom[] = [];
  const jpegImages: Array<{ name: string; bytes: Uint8Array; width: number; height: number }> = [];

  for (const block of doc.blocks) {
    switch (block.type) {
      case 'heading': {
        const sizeMap: Record<number, number> = { 1: 16, 2: 13.5, 3: 11.5, 4: 10.5, 5: 10, 6: 9.5 };
        const fontSize = sizeMap[block.level] || 11;
        const lh = fontSize * 1.4;
        const wrapped = wrapSpansToLines(
          flattenInlineRuns(block.runs, { bold: true, color: '0.06 0.09 0.16' }),
          contentWidth,
          fontSize,
        );
        atoms.push({ kind: 'spacer', height: block.level <= 2 ? 8 : 5 });
        wrapped.forEach((lineSpans, idx) => {
          atoms.push({
            kind: 'rich-line',
            spans: lineSpans,
            fontSize,
            lineHeight: lh,
            indentX: 0,
            keepWithNext: idx === wrapped.length - 1,
          });
        });
        atoms.push({ kind: 'spacer', height: 4 });
        break;
      }

      case 'paragraph': {
        const fontSize = 10;
        const wrapped = wrapSpansToLines(flattenInlineRuns(block.runs), contentWidth, fontSize);
        for (const lineSpans of wrapped) {
          atoms.push({ kind: 'rich-line', spans: lineSpans, fontSize, lineHeight: 14.5, indentX: 0 });
        }
        atoms.push({ kind: 'spacer', height: 6 });
        break;
      }

      case 'list': {
        const fontSize = 10;
        let orderedCounter = 0;
        for (const item of block.items) {
          const indentX = 12 + item.level * 14;
          const marker = item.ordered ? `${item.index || ++orderedCounter}. ` : '• ';
          const wrapped = wrapSpansToLines(
            flattenInlineRuns(item.runs),
            contentWidth - indentX - 14,
            fontSize,
          );
          wrapped.forEach((lineSpans, idx) => {
            atoms.push({
              kind: 'rich-line',
              spans: lineSpans,
              fontSize,
              lineHeight: 14.2,
              indentX: idx === 0 ? indentX : indentX + 12,
              prefix: idx === 0 ? marker : undefined,
            });
          });
        }
        atoms.push({ kind: 'spacer', height: 5 });
        break;
      }

      case 'blockquote': {
        const fontSize = 9.8;
        const wrapped = wrapSpansToLines(
          flattenInlineRuns(block.runs, { italic: true, color: '0.28 0.33 0.41' }),
          contentWidth - 20,
          fontSize,
        );
        for (const lineSpans of wrapped) {
          atoms.push({
            kind: 'callout-line',
            spans: lineSpans,
            fontSize,
            lineHeight: 14.5,
            borderColor: '0.58 0.64 0.72',
            fillColor: '0.97 0.98 0.99',
          });
        }
        atoms.push({ kind: 'spacer', height: 6 });
        break;
      }

      case 'callout': {
        const fontSize = 9.5;
        const isWarn = block.kind === 'WARNING' || block.kind === 'CAUTION';
        const prefixed: InlineRun[] = [{ type: 'bold', children: [{ type: 'text', text: `[${block.kind}] ` }] }, ...block.runs];
        const wrapped = wrapSpansToLines(
          flattenInlineRuns(prefixed, { color: isWarn ? '0.47 0.21 0.06' : '0.19 0.18 0.51' }),
          contentWidth - 20,
          fontSize,
        );
        for (const lineSpans of wrapped) {
          atoms.push({
            kind: 'callout-line',
            spans: lineSpans,
            fontSize,
            lineHeight: 14.5,
            borderColor: isWarn ? '0.85 0.47 0.02' : '0.39 0.40 0.95',
            fillColor: isWarn ? '1.00 0.97 0.90' : '0.93 0.95 1.00',
          });
        }
        atoms.push({ kind: 'spacer', height: 6 });
        break;
      }

      case 'code': {
        const fontSize = 8.8;
        const lines = wrapMonospaceLines(block.code, contentWidth - 18, fontSize);
        atoms.push({ kind: 'spacer', height: 3 });
        for (const cl of lines) {
          atoms.push({ kind: 'code-line', text: cl, fontSize, lineHeight: 12.5 });
        }
        atoms.push({ kind: 'spacer', height: 6 });
        break;
      }

      case 'math': {
        const fontSize = 10;
        const wrapped = wrapSpansToLines([{ text: block.tex, font: 'F3', color: '0.19 0.18 0.51' }], contentWidth - 20, fontSize);
        for (const lineSpans of wrapped) {
          atoms.push({
            kind: 'callout-line',
            spans: lineSpans,
            fontSize,
            lineHeight: 15,
            borderColor: '0.39 0.40 0.95',
            fillColor: '0.97 0.98 1.00',
          });
        }
        atoms.push({ kind: 'spacer', height: 6 });
        break;
      }

      case 'table': {
        const colCount = Math.max(block.headers.length, 1);
        const colWidths = Array(colCount).fill(contentWidth / colCount);
        const cellFontSize = 9;
        const cellLineHeight = 12.5;

        const buildRowAtom = (cellsRuns: InlineRun[][], isHeader: boolean, headerRef?: LayoutAtom): LayoutAtom => {
          const wrappedCells = cellsRuns.map((runs, cIdx) => {
            const spans = flattenInlineRuns(runs, {
              bold: isHeader,
              color: isHeader ? '0.06 0.09 0.16' : '0.20 0.25 0.33',
            });
            return wrapSpansToLines(spans, Math.max(30, colWidths[cIdx] - 10), cellFontSize);
          });
          const maxLines = Math.max(1, ...wrappedCells.map((wc) => wc.length));
          const rowHeight = maxLines * cellLineHeight + 8;
          return { kind: 'table-row', cells: wrappedCells, isHeader, rowHeight, colWidths, headerRef };
        };

        const headerAtom = buildRowAtom(block.headers, true);
        atoms.push(headerAtom);
        for (const row of block.rows) {
          atoms.push(buildRowAtom(row, false, headerAtom));
        }
        atoms.push({ kind: 'spacer', height: 8 });
        break;
      }

      case 'image': {
        const parsed = parseJpegImage(block.url);
        if (parsed) {
          const imgName = `Im${jpegImages.length + 1}`;
          jpegImages.push({ name: imgName, ...parsed });
          const maxW = Math.min(contentWidth, 420);
          const maxH = 260;
          const scale = Math.min(1, maxW / parsed.width, maxH / parsed.height);
          atoms.push({
            kind: 'image-jpeg',
            imgName,
            drawW: Math.round(parsed.width * scale),
            drawH: Math.round(parsed.height * scale),
            caption: block.alt,
          });
          atoms.push({ kind: 'spacer', height: 8 });
        } else {
          const safeUrl = sanitizeExportUrl(block.url);
          atoms.push({
            kind: 'rich-line',
            spans: [
              {
                text: `[Image: ${block.alt || block.url}]`,
                font: 'F3',
                color: safeUrl !== '#' ? '0.15 0.39 0.92' : '0.39 0.45 0.55',
                linkUrl: safeUrl !== '#' ? safeUrl : undefined,
              },
            ],
            fontSize: 9.5,
            lineHeight: 14,
            indentX: 0,
          });
          atoms.push({ kind: 'spacer', height: 5 });
        }
        break;
      }

      case 'hr':
        atoms.push({ kind: 'hr', height: 12 });
        break;

      case 'pagebreak':
        atoms.push({ kind: 'pagebreak' });
        break;
    }
  }

  // Paginate atoms with keepWithNext (no orphaned headings) and repeating table headers
  const pages: LayoutAtom[][] = [];
  let currentPage: LayoutAtom[] = [];
  let yUsed = 36; // Page 1 title block

  const atomHeight = (a: LayoutAtom): number => {
    switch (a.kind) {
      case 'rich-line':
      case 'code-line':
      case 'callout-line':
        return a.lineHeight;
      case 'table-row':
        return a.rowHeight;
      case 'hr':
      case 'spacer':
        return a.height;
      case 'image-jpeg':
        return a.drawH + (a.caption ? 16 : 0);
      case 'pagebreak':
        return 0;
    }
  };

  for (let idx = 0; idx < atoms.length; idx++) {
    const atom = atoms[idx];
    if (atom.kind === 'pagebreak') {
      pages.push(currentPage);
      currentPage = [];
      yUsed = 0;
      continue;
    }

    const h = atomHeight(atom);
    const nextH = atom.kind === 'rich-line' && atom.keepWithNext && idx + 1 < atoms.length ? atomHeight(atoms[idx + 1]) + 8 : 0;

    if (currentPage.length > 0 && yUsed + h + nextH > printableHeight) {
      pages.push(currentPage);
      currentPage = [];
      yUsed = 0;

      // Repeat table header row on new page
      if (atom.kind === 'table-row' && !atom.isHeader && atom.headerRef) {
        currentPage.push(atom.headerRef);
        yUsed += atomHeight(atom.headerRef);
      }
    }

    currentPage.push(atom);
    yUsed += h;
  }

  if (currentPage.length > 0 || pages.length === 0) {
    pages.push(currentPage);
  }

  // PDF Object Assembly using byte arrays (accurate xref offsets)
  const totalPages = pages.length;
  const objects: Array<{ id: number; bytes: Uint8Array }> = [];

  // Fixed object IDs:
  // 1: Catalog, 2: Outlines, 3: Pages
  // 4..8: Fonts F1..F5
  // 9..: Images
  let nextObjId = 9;
  const imageResources: PdfImageResource[] = jpegImages.map((img) => {
    const objId = nextObjId++;
    return { name: img.name, objId, width: img.width, height: img.height, bytes: img.bytes };
  });

  const pageObjIds: number[] = [];
  const dateStr = doc.metadata.date || new Date().toISOString().slice(0, 10);

  for (let p = 0; p < totalPages; p++) {
    const pageNum = p + 1;
    const pageObjId = nextObjId++;
    const streamObjId = nextObjId++;
    pageObjIds.push(pageObjId);

    const cmds: string[] = [];
    const linkAnnots: PdfLinkAnnotation[] = [];

    // Header
    cmds.push(`0.6 w 0.86 0.88 0.92 RG`);
    cmds.push(`${marginX} ${pageHeight - marginTop + 10} m ${pageWidth - marginX} ${pageHeight - marginTop + 10} l S`);
    cmds.push(`BT /F1 8.5 Tf 0.42 0.46 0.53 rg 1 0 0 1 ${marginX} ${pageHeight - marginTop + 16} Tm (${encodePdfLiteral(title.slice(0, 58))} | Ayatrisya) Tj ET`);
    cmds.push(`BT /F1 8.5 Tf 0.42 0.46 0.53 rg 1 0 0 1 ${pageWidth - marginX - 58} ${pageHeight - marginTop + 16} Tm (${encodePdfLiteral(dateStr)}) Tj ET`);

    let currentY = pageHeight - marginTop - 12;

    if (pageNum === 1) {
      cmds.push(`BT /F2 18 Tf 0.06 0.09 0.16 rg 1 0 0 1 ${marginX} ${currentY} Tm (${encodePdfLiteral(title.slice(0, 80))}) Tj ET`);
      currentY -= 32;
    }

    const renderSpansAt = (spans: FlatSpan[], startX: number, y: number, fontSize: number) => {
      let x = startX;
      for (const span of spans) {
        if (!span.text) continue;
        const w = estimateTextWidthPt(span.text, fontSize, span.font);
        cmds.push(`BT /${span.font} ${fontSize} Tf ${span.color} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${encodePdfLiteral(span.text)}) Tj ET`);
        if (span.linkUrl) {
          cmds.push(`0.5 w 0.15 0.39 0.92 RG ${x.toFixed(2)} ${(y - 2).toFixed(2)} m ${(x + w).toFixed(2)} ${(y - 2).toFixed(2)} l S`);
          linkAnnots.push({ x1: x, y1: y - 3, x2: x + w, y2: y + fontSize, url: span.linkUrl });
        }
        x += w;
      }
    };

    for (const atom of pages[p]) {
      switch (atom.kind) {
        case 'spacer':
          currentY -= atom.height;
          break;

        case 'hr':
          cmds.push(`0.6 w 0.80 0.84 0.88 RG ${marginX} ${(currentY - 4).toFixed(2)} m ${pageWidth - marginX} ${(currentY - 4).toFixed(2)} l S`);
          currentY -= atom.height;
          break;

        case 'rich-line':
          if (atom.prefix) {
            cmds.push(`BT /F2 ${atom.fontSize} Tf 0.20 0.25 0.33 rg 1 0 0 1 ${(marginX + atom.indentX - 12).toFixed(2)} ${currentY.toFixed(2)} Tm (${encodePdfLiteral(atom.prefix)}) Tj ET`);
          }
          renderSpansAt(atom.spans, marginX + atom.indentX, currentY, atom.fontSize);
          currentY -= atom.lineHeight;
          break;

        case 'code-line':
          cmds.push(`0.97 0.98 0.99 rg ${marginX} ${(currentY - 3).toFixed(2)} ${contentWidth} ${atom.lineHeight.toFixed(2)} re f`);
          cmds.push(`0.49 0.23 0.93 RG 2 w ${marginX} ${(currentY - 3).toFixed(2)} m ${marginX} ${(currentY + atom.lineHeight - 3).toFixed(2)} l S`);
          cmds.push(`BT /F5 ${atom.fontSize} Tf 0.12 0.16 0.23 rg 1 0 0 1 ${(marginX + 8).toFixed(2)} ${currentY.toFixed(2)} Tm (${encodePdfLiteral(atom.text)}) Tj ET`);
          currentY -= atom.lineHeight;
          break;

        case 'callout-line':
          cmds.push(`${atom.fillColor} rg ${marginX} ${(currentY - 3).toFixed(2)} ${contentWidth} ${atom.lineHeight.toFixed(2)} re f`);
          cmds.push(`${atom.borderColor} RG 2 w ${marginX} ${(currentY - 3).toFixed(2)} m ${marginX} ${(currentY + atom.lineHeight - 3).toFixed(2)} l S`);
          renderSpansAt(atom.spans, marginX + 10, currentY, atom.fontSize);
          currentY -= atom.lineHeight;
          break;

        case 'table-row': {
          const topY = currentY + 10;
          const bottomY = topY - atom.rowHeight;
          if (atom.isHeader) {
            cmds.push(`0.94 0.96 0.98 rg ${marginX} ${bottomY.toFixed(2)} ${contentWidth} ${atom.rowHeight.toFixed(2)} re f`);
          }
          cmds.push(`0.5 w 0.80 0.84 0.88 RG ${marginX} ${bottomY.toFixed(2)} ${contentWidth} ${atom.rowHeight.toFixed(2)} re S`);
          let cellX = marginX;
          for (let c = 0; c < atom.cells.length; c++) {
            const cw = atom.colWidths[c] || 60;
            if (c > 0) {
              cmds.push(`0.5 w 0.86 0.89 0.92 RG ${cellX.toFixed(2)} ${bottomY.toFixed(2)} m ${cellX.toFixed(2)} ${topY.toFixed(2)} l S`);
            }
            const cellLines = atom.cells[c];
            cellLines.forEach((lineSpans, lIdx) => {
              renderSpansAt(lineSpans, cellX + 5, topY - 12 - lIdx * 12.5, 9);
            });
            cellX += cw;
          }
          currentY -= atom.rowHeight;
          break;
        }

        case 'image-jpeg': {
          const imgX = marginX + (contentWidth - atom.drawW) / 2;
          const imgBottomY = currentY - atom.drawH + 10;
          cmds.push(`q ${atom.drawW} 0 0 ${atom.drawH} ${imgX.toFixed(2)} ${imgBottomY.toFixed(2)} cm /${atom.imgName} Do Q`);
          currentY -= atom.drawH;
          if (atom.caption) {
            cmds.push(`BT /F3 8.5 Tf 0.39 0.45 0.55 rg 1 0 0 1 ${marginX} ${(currentY - 2).toFixed(2)} Tm (${encodePdfLiteral(atom.caption)}) Tj ET`);
            currentY -= 16;
          }
          break;
        }
      }
    }

    // Footer
    cmds.push(`0.5 w 0.88 0.90 0.93 RG ${marginX} ${marginBottom + 14} m ${pageWidth - marginX} ${marginBottom + 14} l S`);
    cmds.push(`BT /F1 8.5 Tf 0.45 0.50 0.56 rg 1 0 0 1 ${(pageWidth / 2 - 26).toFixed(2)} ${marginBottom} Tm (Page ${pageNum} of ${totalPages}) Tj ET`);

    const streamStr = cmds.join('\n');
    const streamBytes = stringToLatin1Bytes(streamStr);

    const annotIds: number[] = [];
    for (const link of linkAnnots) {
      const aId = nextObjId++;
      annotIds.push(aId);
      objects.push({
        id: aId,
        bytes: stringToLatin1Bytes(
          `${aId} 0 obj\n<< /Type /Annot /Subtype /Link /Rect [${link.x1.toFixed(2)} ${link.y1.toFixed(2)} ${link.x2.toFixed(2)} ${link.y2.toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${encodePdfLiteral(link.url)}) >> >>\nendobj\n`,
        ),
      });
    }

    const xObjDict =
      imageResources.length > 0
        ? ` /XObject << ${imageResources.map((im) => `/${im.name} ${im.objId} 0 R`).join(' ')} >>`
        : '';
    const annotsEntry = annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(' ')}]` : '';

    objects.push({
      id: pageObjId,
      bytes: stringToLatin1Bytes(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Contents ${streamObjId} 0 R /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R /F4 7 0 R /F5 8 0 R >>${xObjDict} >>${annotsEntry} >>\nendobj\n`,
      ),
    });

    objects.push({
      id: streamObjId,
      bytes: stringToLatin1Bytes(
        `${streamObjId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${streamStr}\nendstream\nendobj\n`,
      ),
    });
  }

  const infoObjId = nextObjId++;

  // Add fixed objects
  objects.push(
    { id: 1, bytes: stringToLatin1Bytes(`1 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n`) },
    { id: 2, bytes: stringToLatin1Bytes(`2 0 obj\n<< /Type /Outlines /Count 0 >>\nendobj\n`) },
    { id: 3, bytes: stringToLatin1Bytes(`3 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`) },
    { id: 4, bytes: stringToLatin1Bytes(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`) },
    { id: 5, bytes: stringToLatin1Bytes(`5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`) },
    { id: 6, bytes: stringToLatin1Bytes(`6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>\nendobj\n`) },
    { id: 7, bytes: stringToLatin1Bytes(`7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-BoldOblique /Encoding /WinAnsiEncoding >>\nendobj\n`) },
    { id: 8, bytes: stringToLatin1Bytes(`8 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>\nendobj\n`) },
  );

  for (const im of imageResources) {
    const head = stringToLatin1Bytes(
      `${im.objId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`,
    );
    const tail = stringToLatin1Bytes(`\nendstream\nendobj\n`);
    const combined = new Uint8Array(head.length + im.bytes.length + tail.length);
    combined.set(head, 0);
    combined.set(im.bytes, head.length);
    combined.set(tail, head.length + im.bytes.length);
    objects.push({ id: im.objId, bytes: combined });
  }

  objects.push({
    id: infoObjId,
    bytes: stringToLatin1Bytes(
      `${infoObjId} 0 obj\n<< /Title (${encodePdfLiteral(title)}) /Author (${encodePdfLiteral(author)}) /Subject (${encodePdfLiteral(subject)}) /Producer (Ayatrisya PDF Engine 2.0) >>\nendobj\n`,
    ),
  });

  objects.sort((a, b) => a.id - b.id);

  // Assemble binary PDF with exact byte offsets
  const chunks: Uint8Array[] = [];
  const headerBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  chunks.push(headerBytes);
  let byteOffset = headerBytes.length;

  const xrefOffsets = new Array<number>(infoObjId + 1).fill(0);
  for (const obj of objects) {
    xrefOffsets[obj.id] = byteOffset;
    chunks.push(obj.bytes);
    byteOffset += obj.bytes.length;
  }

  const xrefStart = byteOffset;
  let xrefStr = `xref\n0 ${infoObjId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoObjId; id++) {
    xrefStr += `${String(xrefOffsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer\n<< /Size ${infoObjId + 1} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  const xrefBytes = stringToLatin1Bytes(xrefStr);
  chunks.push(xrefBytes);
  byteOffset += xrefBytes.length;

  const result = new Uint8Array(byteOffset);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}

export function generatePdfDocument(content: string, options: PDFExportOptions): Uint8Array {
  const doc = parseMarkdownToDocument(content, {
    title: options.title,
    author: options.author,
    subject: options.subject,
  });
  return generatePdfFromStructuredDocument(doc, options);
}

/**
 * Downloads a generated PDF document in the user's browser after structural validation.
 */
export function downloadPdf(content: string, filename: string, options: Partial<PDFExportOptions> = {}) {
  const title = options.title || filename.replace(/\.pdf$/i, '');
  const bytes = generatePdfDocument(content, { title, ...options });
  if (bytes.length < 100 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
    throw new Error('PDF validation failed: missing %PDF header or empty payload.');
  }
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  downloadBlob(blob, filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}

export { inlineRunsToPlainText };
