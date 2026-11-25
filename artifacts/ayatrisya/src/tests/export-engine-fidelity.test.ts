import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { parseMarkdownToDocument } from '@/lib/export/document-model';
import { buildDocxArchive, buildDocxFromStructuredDocument } from '@/lib/docx-export';
import { generatePdfDocument, generatePdfFromStructuredDocument } from '@/lib/pdf-export';
import {
  buildZipArchive,
  parseAndValidateZipArchive,
  sanitizeZipEntryPath,
} from '@/lib/zip-export';
import { buildXlsxArchive, buildXlsxFromStructuredDocument } from '@/lib/export/xlsx-export';
import { generatePptx, type Slide } from '@/lib/pptx-export';
import {
  buildCsvFromStructuredDocument,
  buildCsvString,
  buildHtmlFromStructuredDocument,
} from '@/lib/export/html-csv-export';
import { validateExportArtifact } from '@/lib/export/validator';

// 1x1 red PNG
const SAMPLE_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const REALISTIC_LONG_ROWS = Array.from({ length: 48 }, (_, idx) => {
  const n = idx + 1;
  return `| Item-${n} | Comprehensive enterprise deployment milestone number ${n} with extended description | $${(n * 125.5).toFixed(2)} | ${(n * 1.5).toFixed(1)}% |`;
}).join('\n');

export const REALISTIC_TEST_MARKDOWN = `# Ayatrisya Enterprise Export Specification

## 1. Executive Overview

This document validates **bold text**, *italic emphasis*, ***bold italic phrasing***, ~~deprecated notes~~, and \`inline_code()\` formatting. It also tests Unicode typography — including "smart quotes", em-dashes, €100 currency, café accents, and mathematical notation like $E = mc^2$ and $\\alpha + \\beta \\leq \\gamma$.

Visit [Ayatrisya Workspace](https://ayatrisya.web.app) for live documentation.

> [!IMPORTANT]
> Every exported artifact must pass structural validation before download.

> Blockquote verification: "Fidelity across DOCX, PDF, XLSX, PPTX, HTML, CSV, and ZIP is mandatory."

### 1.1 Nested Lists & Sub-items

- Primary capability: Document intelligence
  - Nested sub-item with **bold** and [safe link](https://ayatrisya-canvas.web.app)
  - Nested sub-item with Unicode: 日本語テスト
- Secondary capability: Multi-format rendering

1. First ordered step
   1. Nested ordered step A
   2. Nested ordered step B
2. Second ordered step

### 1.2 Code Block & Display Math

\`\`\`typescript
export function greet(name: string): string {
  // Preserve newlines and indentation
  return \`Hello, \${name}!\`;
}
\`\`\`

$$
\\sum_{i=1}^{n} x_i = \\mu \\cdot n
$$

![Sample Visual](${SAMPLE_PNG_DATA_URI})

\\pagebreak

## 2. Large Multi-Page Financial Table

| ID | Milestone Description (Long Cell Text Test) | Budget | Progress |
| :--- | :--- | ---: | ---: |
${REALISTIC_LONG_ROWS}

### 2.1 Long Narrative Paragraph

${'Ayatrisya unifies Markdown AST parsing with format-specific layout engines so headings, tables, lists, links, images, and code blocks render cleanly without truncation or encoding corruption. '.repeat(6)}
`;

describe('Ayatrisya Complete Export Engine & Document Fidelity', () => {
  it('parses the realistic test document into a complete StructuredDocument AST', () => {
    const doc = parseMarkdownToDocument(REALISTIC_TEST_MARKDOWN, {
      title: 'Ayatrisya Fidelity Report',
    });
    expect(doc.metadata.title).toBe('Ayatrisya Fidelity Report');
    expect(doc.blocks.some((b) => b.type === 'heading' && b.level === 1)).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'heading' && b.level === 3)).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'list')).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'table' && b.rows.length === 48)).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'code' && b.code.includes('return `Hello'))).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'math')).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'image')).toBe(true);
    expect(doc.blocks.some((b) => b.type === 'pagebreak')).toBe(true);
  });

  it('generates a valid OpenXML DOCX with styles, numbering, hyperlinks, media, code line breaks, and tables', () => {
    const doc = parseMarkdownToDocument(REALISTIC_TEST_MARKDOWN, {
      title: 'Ayatrisya Fidelity Report',
    });
    const docxBytes = buildDocxFromStructuredDocument(doc);
    const validation = validateExportArtifact('docx', docxBytes, [
      'Ayatrisya Fidelity Report',
      'Comprehensive enterprise deployment milestone number 48',
      'https://ayatrisya.web.app',
    ]);
    expect(validation.valid).toBe(true);

    const parsedZip = parseAndValidateZipArchive(docxBytes);
    expect(parsedZip.valid).toBe(true);
    const paths = parsedZip.entries.map((e) => e.path);
    expect(paths).toContain('word/styles.xml');
    expect(paths).toContain('word/numbering.xml');
    expect(paths).toContain('word/header1.xml');
    expect(paths).toContain('word/footer1.xml');
    expect(paths).toContain('word/media/image1.png');

    const decoder = new TextDecoder();
    const docXml = decoder.decode(parsedZip.entries.find((e) => e.path === 'word/document.xml')!.data);
    expect(docXml).toContain('<w:b/>');
    expect(docXml).toContain('<w:i/>');
    expect(docXml).toContain('<w:hyperlink');
    expect(docXml).toContain('<w:tblHeader/>');
    expect(docXml).toContain('<w:cantSplit/>');
    expect(docXml).toContain('<w:br/>');
    expect(docXml).toContain('<w:drawing>');
    expect(docXml).toContain('日本語テスト');
  });

  it('generates a multi-page PDF without 30-char truncation or UTF-8 WinAnsi mojibake', () => {
    const doc = parseMarkdownToDocument(REALISTIC_TEST_MARKDOWN, {
      title: 'Ayatrisya Fidelity Report',
    });
    const pdfBytes = generatePdfFromStructuredDocument(doc);
    const validation = validateExportArtifact('pdf', pdfBytes, [
      'Ayatrisya Fidelity Report',
      'Page 2 of',
    ]);
    expect(validation.valid).toBe(true);

    const pdfLatin1 = Buffer.from(pdfBytes).toString('latin1');
    expect(pdfLatin1).not.toContain('â€”');
    expect(pdfLatin1).not.toContain('â€¢');
    expect(pdfLatin1).toContain('/Subtype /Link');
    expect(pdfLatin1).toContain('https://ayatrisya.web.app');
    expect(pdfLatin1).toContain('Comprehensive enterprise');
    expect(pdfLatin1).toContain('deployment milestone');
    expect(pdfLatin1).toContain('number 48 with extended');
  });

  it('enforces ZIP UTF-8 flags, path traversal rejection, root folder structure, and sensitive-file filtering', () => {
    expect(() => sanitizeZipEntryPath('../secret.txt')).toThrow(/Unsafe ZIP entry path/);
    expect(() => sanitizeZipEntryPath('src/../../etc/passwd')).toThrow(/Unsafe ZIP entry path/);

    const zipBytes = buildZipArchive(
      [
        { path: 'README.md', data: '# Project' },
        { path: 'src/index.ts', data: 'console.log("ok");' },
        { path: 'docs/résumé-日本語.txt', data: 'UTF-8 content' },
        { path: '.env', data: 'SECRET=123' },
        { path: '.DS_Store', data: 'junk' },
      ],
      { rootFolder: 'ayatrisya-project', excludeSensitiveFiles: true },
    );

    const validation = validateExportArtifact('zip', zipBytes);
    expect(validation.valid).toBe(true);

    const parsed = parseAndValidateZipArchive(zipBytes);
    const paths = parsed.entries.map((e) => e.path);
    expect(paths).toContain('ayatrisya-project/README.md');
    expect(paths).toContain('ayatrisya-project/src/index.ts');
    expect(paths).toContain('ayatrisya-project/docs/résumé-日本語.txt');
    expect(paths.some((p) => p.includes('.env'))).toBe(false);
    expect(paths.some((p) => p.includes('.DS_Store'))).toBe(false);
  });

  it('generates a multi-sheet OpenXML XLSX workbook with formulas, currency/percent/date formats, and frozen headers', () => {
    const xlsxBytes = buildXlsxArchive([
      {
        name: 'Financials',
        headers: ['Item', 'Amount', 'Margin', 'Date', 'Total'],
        rows: [
          [
            'Alpha',
            { value: 1250.5, format: 'currency' },
            { value: 0.42, format: 'percent' },
            new Date('2026-11-25T00:00:00Z'),
            { value: 1250.5, formula: 'B2*1.1' },
          ],
          ['Unicode 日本語', 500, 0.15, new Date('2026-11-26T00:00:00Z'), { value: 550, formula: 'B3*1.1' }],
        ],
      },
      {
        name: 'Summary',
        headers: ['Metric', 'Value'],
        rows: [['Grand Total', { value: 1800.5, formula: 'SUM(Financials!B2:B3)' }]],
      },
    ]);

    const validation = validateExportArtifact('xlsx', xlsxBytes, ['B2*1.1', 'Unicode']);
    expect(validation.valid).toBe(true);

    const parsed = parseAndValidateZipArchive(xlsxBytes);
    const sheet1 = new TextDecoder().decode(
      parsed.entries.find((e) => e.path === 'xl/worksheets/sheet1.xml')!.data,
    );
    expect(sheet1).toContain('state="frozen"');
    expect(sheet1).toContain('<autoFilter');
    expect(sheet1).toContain('<f>B2*1.1</f>');

    const fromDoc = buildXlsxFromStructuredDocument(
      parseMarkdownToDocument(REALISTIC_TEST_MARKDOWN, { title: 'Doc' }),
    );
    expect(validateExportArtifact('xlsx', fromDoc).valid).toBe(true);
  });

  it('generates a valid PPTX presentation using the shared UTF-8 ZIP engine', () => {
    const slides: Slide[] = [
      { id: 's1', title: 'Ayatrisya Overview', subtitle: '2026 Report', body: 'Executive summary', layout: 'title' },
      {
        id: 's2',
        title: 'Key Metrics',
        body: 'Growth highlights',
        layout: 'metrics',
        metrics: [
          { value: '99.9%', label: 'Fidelity' },
          { value: '7', label: 'Formats' },
        ],
      },
    ];
    const pptxBytes = generatePptx('Ayatrisya Overview', slides);
    const validation = validateExportArtifact('pptx', pptxBytes, ['Ayatrisya Overview', 'Key Metrics']);
    expect(validation.valid).toBe(true);
  });

  it('generates XSS-safe HTML and RFC 4180 CSV exports', () => {
    const doc = parseMarkdownToDocument(
      `${REALISTIC_TEST_MARKDOWN}\n\n[Bad](javascript:alert(1))`,
      { title: 'HTML & CSV Check' },
    );
    const html = buildHtmlFromStructuredDocument(doc);
    const htmlVal = validateExportArtifact('html', html, ['HTML &amp; CSV Check', '<table>']);
    expect(htmlVal.valid).toBe(true);
    expect(html).not.toContain('javascript:alert');

    const csv = buildCsvString(
      ['Name', 'Note'],
      [['Alice, Jr.', 'Line 1\n"Quoted"']],
      { includeBom: true },
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"Alice, Jr.","Line 1\n""Quoted"""');
    expect(validateExportArtifact('csv', csv).valid).toBe(true);
    expect(validateExportArtifact('csv', buildCsvFromStructuredDocument(doc)).valid).toBe(true);
  });

  it('rejects corrupted or empty export artifacts in the validation pipeline', () => {
    expect(validateExportArtifact('pdf', new Uint8Array(0)).valid).toBe(false);
    expect(validateExportArtifact('pdf', '%PDF-1.4\nbroken').valid).toBe(false);
    expect(validateExportArtifact('docx', new Uint8Array([0x50, 0x4b, 0x03, 0x04])).valid).toBe(false);
    expect(validateExportArtifact('html', '<html><script>alert(1)</script></html>').valid).toBe(false);
  });

  it('writes sample artifacts when WRITE_EXPORT_SAMPLES=1 for external engine verification', () => {
    if (process.env.WRITE_EXPORT_SAMPLES !== '1') return;
    const outDir = resolve(process.env.EXPORT_SAMPLES_DIR || './tmp-export-samples');
    mkdirSync(outDir, { recursive: true });

    const doc = parseMarkdownToDocument(REALISTIC_TEST_MARKDOWN, {
      title: 'Ayatrisya Fidelity Report',
    });
    writeFileSync(resolve(outDir, 'sample.docx'), buildDocxArchive('Ayatrisya Fidelity Report', REALISTIC_TEST_MARKDOWN));
    writeFileSync(resolve(outDir, 'sample.pdf'), generatePdfDocument(REALISTIC_TEST_MARKDOWN, { title: 'Ayatrisya Fidelity Report' }));
    writeFileSync(resolve(outDir, 'sample.xlsx'), buildXlsxFromStructuredDocument(doc));
    writeFileSync(
      resolve(outDir, 'sample.pptx'),
      generatePptx('Ayatrisya Fidelity Report', [
        { id: '1', title: 'Ayatrisya Fidelity Report', subtitle: 'Export Verification', body: 'Slide 1', layout: 'title' },
        { id: '2', title: 'Architecture', body: '• Shared Markdown AST\n• Validated OpenXML\n• Clean PDF Layout', layout: 'bullets' },
      ]),
    );
    writeFileSync(resolve(outDir, 'sample.html'), buildHtmlFromStructuredDocument(doc), 'utf8');
    writeFileSync(resolve(outDir, 'sample.csv'), buildCsvFromStructuredDocument(doc, { includeBom: true }), 'utf8');
    writeFileSync(
      resolve(outDir, 'sample-project.zip'),
      buildZipArchive(
        [
          { path: 'README.md', data: '# Ayatrisya Sample Project\n' },
          { path: 'src/app.ts', data: 'export const version = "2.0.0";\n' },
          { path: 'docs/unicode-日本語.md', data: 'Unicode filename test\n' },
        ],
        { rootFolder: 'ayatrisya-project', excludeSensitiveFiles: true },
      ),
    );
  });
});
