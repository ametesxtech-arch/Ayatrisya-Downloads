import { parseAndValidateZipArchive } from '../zip-export';

export type SupportedExportFormat = 'docx' | 'pdf' | 'zip' | 'xlsx' | 'pptx' | 'html' | 'csv' | 'markdown';

export interface ExportValidationResult {
  valid: boolean;
  format: SupportedExportFormat;
  sizeBytes: number;
  checksPassed: string[];
  errors: string[];
}

/**
 * Validates any generated export artifact (binary or text) before offering/recording download.
 */
export function validateExportArtifact(
  format: SupportedExportFormat,
  payload: Uint8Array | string,
  expectedSnippets: string[] = [],
): ExportValidationResult {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const checksPassed: string[] = [];
  const errors: string[] = [];

  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return {
      valid: false,
      format,
      sizeBytes: 0,
      checksPassed,
      errors: ['Generated export artifact is empty (0 bytes).'],
    };
  }
  checksPassed.push('non_zero_size');

  if (format === 'zip' || format === 'docx' || format === 'xlsx' || format === 'pptx') {
    const zip = parseAndValidateZipArchive(bytes);
    if (!zip.valid) {
      errors.push(...zip.errors);
    } else {
      checksPassed.push(`zip_central_directory_${zip.entryCount}_entries`);
      const paths = new Set(zip.entries.map((e) => e.path));

      if (format === 'docx') {
        for (const req of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml']) {
          if (!paths.has(req)) errors.push(`DOCX missing required part: ${req}`);
        }
        if (errors.length === 0) checksPassed.push('docx_openxml_parts');
      } else if (format === 'xlsx') {
        for (const req of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml', 'xl/sharedStrings.xml']) {
          if (!paths.has(req)) errors.push(`XLSX missing required part: ${req}`);
        }
        if (!Array.from(paths).some((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p))) {
          errors.push('XLSX missing worksheet XML.');
        }
        if (errors.length === 0) checksPassed.push('xlsx_openxml_parts');
      } else if (format === 'pptx') {
        for (const req of ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml']) {
          if (!paths.has(req)) errors.push(`PPTX missing required part: ${req}`);
        }
        if (!Array.from(paths).some((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))) {
          errors.push('PPTX missing slide XML.');
        }
        if (errors.length === 0) checksPassed.push('pptx_openxml_parts');
      }

      if (expectedSnippets.length > 0) {
        const joined = zip.entries.map((e) => decoder.decode(e.data)).join('\n');
        for (const snippet of expectedSnippets) {
          if (!joined.includes(snippet)) {
            errors.push(`Expected content missing in ${format.toUpperCase()}: "${snippet}"`);
          }
        }
      }
    }
  } else if (format === 'pdf') {
    const text = decoder.decode(bytes);
    if (!text.startsWith('%PDF-')) errors.push('Missing %PDF- header.');
    if (!text.includes('xref')) errors.push('Missing PDF xref table.');
    if (!text.includes('startxref') || !text.includes('%%EOF')) errors.push('Missing PDF startxref/%%EOF trailer.');
    if (!text.includes('/Type /Pages')) errors.push('Missing PDF /Pages tree.');
    if (errors.length === 0) checksPassed.push('pdf_structure_valid');
    for (const snippet of expectedSnippets) {
      if (!text.includes(snippet)) {
        errors.push(`Expected content missing in PDF: "${snippet}"`);
      }
    }
  } else if (format === 'html') {
    const html = decoder.decode(bytes);
    if (!html.includes('<!DOCTYPE html>') || !html.includes('<html') || !html.includes('</html>')) {
      errors.push('HTML missing valid document envelope.');
    } else {
      checksPassed.push('html_envelope_valid');
    }
    if (/<script\b/i.test(html)) {
      errors.push('Untrusted <script> tag detected in static HTML export.');
    }
    for (const snippet of expectedSnippets) {
      if (!html.includes(snippet)) {
        errors.push(`Expected content missing in HTML: "${snippet}"`);
      }
    }
  } else if (format === 'csv') {
    const csv = decoder.decode(bytes);
    if (csv.trim().length === 0) errors.push('CSV contains no rows.');
    else checksPassed.push('csv_non_empty');
  } else if (format === 'markdown') {
    checksPassed.push('markdown_non_empty');
  }

  return {
    valid: errors.length === 0,
    format,
    sizeBytes: bytes.length,
    checksPassed,
    errors,
  };
}
