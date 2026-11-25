import { downloadBlob } from '@/storage/backup';
import { buildZipArchive, parseAndValidateZipArchive, type ZipFileEntry } from '../zip-export';
import { inlineRunsToPlainText, parseMarkdownToDocument, type StructuredDocument } from './document-model';

export type XlsxCellValue = string | number | boolean | Date | null | undefined;

export interface XlsxCellSpec {
  value: XlsxCellValue;
  formula?: string;
  format?: 'general' | 'number' | 'currency' | 'percent' | 'date';
}

export interface XlsxSheetInput {
  name: string;
  headers: string[];
  rows: Array<Array<XlsxCellValue | XlsxCellSpec>>;
  freezeHeader?: boolean;
  autoFilter?: boolean;
}

function escapeXml(text: string): string {
  return String(text ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetters(colIdx: number): string {
  let n = colIdx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function dateToExcelSerial(d: Date): number {
  const utc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const epoch = Date.UTC(1899, 11, 30);
  return (utc - epoch) / 86400000;
}

function sanitizeSheetName(name: string, index: number): string {
  const cleaned = String(name || `Sheet${index + 1}`)
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

/**
 * Generates a valid OpenXML (.xlsx) workbook with shared strings, typed cells,
 * formulas, number/currency/percent/date formats, frozen header rows, auto-filters,
 * and auto-calculated column widths.
 */
export function buildXlsxArchive(sheets: XlsxSheetInput[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', headers: ['Empty'], rows: [] }];

  const sharedStrings: string[] = [];
  const sharedStringMap = new Map<string, number>();

  const internString = (s: string): number => {
    const existing = sharedStringMap.get(s);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(s);
    sharedStringMap.set(s, idx);
    return idx;
  };

  // Style indices in xl/styles.xml cellXfs:
  // 0: General body
  // 1: Header (bold, fill #F1F5F9, border)
  // 2: Number (#,##0.00)
  // 3: Currency ($#,##0.00)
  // 4: Percent (0.00%)
  // 5: Date (yyyy-mm-dd)
  const formatToStyleId: Record<string, number> = {
    general: 0,
    number: 2,
    currency: 3,
    percent: 4,
    date: 5,
  };

  const sheetFiles: ZipFileEntry[] = [];
  const sheetXmlMeta: Array<{ name: string; rId: string; sheetId: number; path: string }> = [];
  const usedNames = new Set<string>();

  safeSheets.forEach((sheet, sIdx) => {
    let sheetName = sanitizeSheetName(sheet.name, sIdx);
    if (usedNames.has(sheetName)) {
      sheetName = `${sheetName.slice(0, 27)}_${sIdx + 1}`;
    }
    usedNames.add(sheetName);

    const colCount = Math.max(
      sheet.headers.length,
      ...sheet.rows.map((r) => r.length),
      1,
    );
    const colWidths = new Array<number>(colCount).fill(12);

    const trackWidth = (col: number, text: string) => {
      const len = Math.min(55, Math.max(10, text.length + 4));
      if (len > colWidths[col]) colWidths[col] = len;
    };

    const rowXmls: string[] = [];

    // Header row (Row 1)
    if (sheet.headers.length > 0) {
      const headerCells = sheet.headers.map((h, cIdx) => {
        const text = String(h ?? '');
        trackWidth(cIdx, text);
        const sId = internString(text);
        const ref = `${colIndexToLetters(cIdx)}1`;
        return `<c r="${ref}" t="s" s="1"><v>${sId}</v></c>`;
      });
      rowXmls.push(`<row r="1" ht="22" customHeight="1">${headerCells.join('')}</row>`);
    }

    const startRowNum = sheet.headers.length > 0 ? 2 : 1;

    sheet.rows.forEach((row, rIdx) => {
      const rowNum = startRowNum + rIdx;
      const cellXmls: string[] = [];
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const rawCell = row[cIdx];
        const spec: XlsxCellSpec =
          rawCell !== null && typeof rawCell === 'object' && !(rawCell instanceof Date) && 'value' in rawCell
            ? (rawCell as XlsxCellSpec)
            : { value: rawCell as XlsxCellValue };

        const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
        const styleId = spec.format ? (formatToStyleId[spec.format] ?? 0) : 0;

        if (spec.formula) {
          const cleanFormula = spec.formula.replace(/^=/, '');
          const cached = typeof spec.value === 'number' && Number.isFinite(spec.value) ? `<v>${spec.value}</v>` : '';
          trackWidth(cIdx, String(spec.value ?? cleanFormula));
          cellXmls.push(`<c r="${ref}" s="${styleId || 2}"><f>${escapeXml(cleanFormula)}</f>${cached}</c>`);
          continue;
        }

        const val = spec.value;
        if (val === null || val === undefined) {
          continue;
        }
        if (val instanceof Date && !Number.isNaN(val.getTime())) {
          const serial = dateToExcelSerial(val);
          trackWidth(cIdx, '2026-01-01');
          cellXmls.push(`<c r="${ref}" s="5"><v>${serial}</v></c>`);
        } else if (typeof val === 'number' && Number.isFinite(val)) {
          trackWidth(cIdx, String(val));
          cellXmls.push(`<c r="${ref}" s="${styleId}"><v>${val}</v></c>`);
        } else if (typeof val === 'boolean') {
          cellXmls.push(`<c r="${ref}" t="b" s="${styleId}"><v>${val ? 1 : 0}</v></c>`);
        } else {
          const str = String(val);
          trackWidth(cIdx, str);
          const sId = internString(str);
          cellXmls.push(`<c r="${ref}" t="s" s="${styleId}"><v>${sId}</v></c>`);
        }
      }
      rowXmls.push(`<row r="${rowNum}">${cellXmls.join('')}</row>`);
    });

    const colsXml = colWidths
      .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
      .join('');

    const freezePaneXml =
      sheet.freezeHeader !== false && sheet.headers.length > 0
        ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`
        : '';

    const lastColLetter = colIndexToLetters(Math.max(0, sheet.headers.length - 1));
    const lastRowNum = Math.max(1, startRowNum + sheet.rows.length - 1);
    const autoFilterXml =
      sheet.autoFilter !== false && sheet.headers.length > 0
        ? `<autoFilter ref="A1:${lastColLetter}${lastRowNum}"/>`
        : '';

    const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView${sIdx === 0 ? ' tabSelected="1"' : ''} workbookViewId="0">
      ${freezePaneXml}
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowXmls.join('')}</sheetData>
  ${autoFilterXml}
</worksheet>`;

    const relPath = `worksheets/sheet${sIdx + 1}.xml`;
    sheetFiles.push({ path: `xl/${relPath}`, data: worksheetXml });
    sheetXmlMeta.push({
      name: sheetName,
      rId: `rId${sIdx + 1}`,
      sheetId: sIdx + 1,
      path: relPath,
    });
  });

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
  ${sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('')}
</sst>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3">
    <numFmt numFmtId="164" formatCode="$#,##0.00"/>
    <numFmt numFmtId="165" formatCode="0.00%"/>
    <numFmt numFmtId="166" formatCode="yyyy-mm-dd"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF1E293B"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetXmlMeta.map((s) => `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`).join('')}
  </sheets>
</workbook>`;

  const stylesRelId = `rId${sheetXmlMeta.length + 1}`;
  const sstRelId = `rId${sheetXmlMeta.length + 2}`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetXmlMeta.map((s) => `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.path}"/>`).join('')}
  <Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="${sstRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  const packageRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  ${sheetXmlMeta.map((s) => `<Override PartName="/xl/${s.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
</Types>`;

  return buildZipArchive([
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: packageRelsXml },
    { path: 'xl/workbook.xml', data: workbookXml },
    { path: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { path: 'xl/styles.xml', data: stylesXml },
    { path: 'xl/sharedStrings.xml', data: sharedStringsXml },
    ...sheetFiles,
  ]);
}

function parseAutoTypedCell(raw: string): XlsxCellValue | XlsxCellSpec {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('=')) return { value: null, formula: trimmed };
  if (/^\$-?\d[\d,]*(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed.replace(/[$,]/g, ''));
    if (Number.isFinite(num)) return { value: num, format: 'currency' };
  }
  if (/^-?\d+(\.\d+)?%$/.test(trimmed)) {
    const num = Number(trimmed.slice(0, -1)) / 100;
    if (Number.isFinite(num)) return { value: num, format: 'percent' };
  }
  if (/^-?\d[\d,]*(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed.replace(/,/g, ''));
    if (Number.isFinite(num)) return { value: num, format: Number.isInteger(num) ? 'general' : 'number' };
  }
  return trimmed;
}

/**
 * Extracts tables (or structured blocks) from a StructuredDocument into an XLSX workbook.
 */
export function buildXlsxFromStructuredDocument(doc: StructuredDocument): Uint8Array {
  const sheets: XlsxSheetInput[] = [];
  let tableIdx = 1;
  for (const block of doc.blocks) {
    if (block.type === 'table') {
      sheets.push({
        name: `Table ${tableIdx++}`,
        headers: block.headers.map((h) => inlineRunsToPlainText(h)),
        rows: block.rows.map((r) => r.map((c) => parseAutoTypedCell(inlineRunsToPlainText(c)))),
      });
    }
  }
  if (sheets.length === 0) {
    sheets.push({
      name: doc.metadata.title || 'Document',
      headers: ['Section', 'Content'],
      rows: doc.blocks.map((b, idx) => [
        b.type,
        'runs' in b ? inlineRunsToPlainText(b.runs) : 'code' in b ? b.code : '',
      ]),
    });
  }
  return buildXlsxArchive(sheets);
}

export function buildXlsxFromMarkdown(title: string, markdown: string): Uint8Array {
  return buildXlsxFromStructuredDocument(parseMarkdownToDocument(markdown, { title }));
}

export function downloadXlsx(sheets: XlsxSheetInput[], filename: string): void {
  const bytes = buildXlsxArchive(sheets);
  const check = parseAndValidateZipArchive(bytes);
  if (!check.valid) {
    throw new Error(`XLSX validation failed: ${check.errors.join('; ')}`);
  }
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadBlob(blob, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}
