import { downloadBlob } from '@/storage/backup';
import { buildZipArchive, type ZipFileEntry } from './zip-export';

/**
 * Escapes special XML characters for WordprocessingML.
 */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Converts inline Markdown (**bold**, *italic*, `code`, [label](url)) into styled WordprocessingML <w:r> runs.
 */
function renderInlineMarkdownRuns(text: string, colorHex = '334155', fontSize = 22, baseBold = false): string {
  const cleaned = text.replace(/!?\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const runs: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    if (match.index > cursor) {
      const plain = cleaned.slice(cursor, match.index);
      runs.push(
        `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${baseBold ? '<w:b/>' : ''}<w:sz w:val="${fontSize}"/><w:color w:val="${colorHex}"/></w:rPr><w:t xml:space="preserve">${escapeXml(plain)}</w:t></w:r>`,
      );
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      runs.push(
        `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:sz w:val="${fontSize}"/><w:color w:val="${colorHex}"/></w:rPr><w:t xml:space="preserve">${escapeXml(token.slice(2, -2))}</w:t></w:r>`,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      runs.push(
        `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${baseBold ? '<w:b/>' : ''}<w:i/><w:sz w:val="${fontSize}"/><w:color w:val="${colorHex}"/></w:rPr><w:t xml:space="preserve">${escapeXml(token.slice(1, -1))}</w:t></w:r>`,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      runs.push(
        `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="${Math.max(18, fontSize - 2)}"/><w:color w:val="4338CA"/></w:rPr><w:t xml:space="preserve">${escapeXml(token.slice(1, -1))}</w:t></w:r>`,
      );
    }
    cursor = match.index + token.length;
  }

  if (cursor < cleaned.length) {
    runs.push(
      `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${baseBold ? '<w:b/>' : ''}<w:sz w:val="${fontSize}"/><w:color w:val="${colorHex}"/></w:rPr><w:t xml:space="preserve">${escapeXml(cleaned.slice(cursor))}</w:t></w:r>`,
    );
  }

  return runs.join('');
}

/**
 * Generates a valid OpenXML (.docx) document from Markdown or structured document text.
 * Supports headings (H1-H4), tables, lists, code blocks, callouts, and footer page numbering.
 */
export function buildDocxArchive(title: string, markdownContent: string): Uint8Array {
  const lines = markdownContent.split(/\r?\n/);
  const bodyXml: string[] = [];

  // Title paragraph
  bodyXml.push(`
    <w:p>
      <w:pPr>
        <w:pStyle w:val="Title"/>
        <w:spacing w:before="360" w:after="200"/>
      </w:pPr>
      <w:r>
        <w:rPr>
          <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
          <w:b/>
          <w:sz w:val="56"/>
          <w:color w:val="0F172A"/>
        </w:rPr>
        <w:t>${escapeXml(title || 'Document')}</w:t>
      </w:r>
    </w:p>`);

  let inTable = false;
  let tableRows: string[][] = [];

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const colCount = Math.max(...tableRows.map((r) => r.length), 1);
    const colWidth = Math.floor(9360 / colCount); // 9360 twips printable width

    let tblXml = `<w:tbl>
      <w:tblPr>
        <w:tblW w:w="9360" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:right w:val="none"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
          <w:insideV w:val="none"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tblGrid>`;

    for (let c = 0; c < colCount; c++) {
      tblXml += `<w:gridCol w:w="${colWidth}"/>`;
    }
    tblXml += `</w:tblGrid>`;

    tableRows.forEach((row, rIdx) => {
      const isHeader = rIdx === 0;
      tblXml += `<w:tr><w:trPr>${isHeader ? '<w:tblHeader/>' : ''}</w:trPr>`;

      for (let c = 0; c < colCount; c++) {
        const text = row[c] || '';
        tblXml += `
          <w:tc>
            <w:tcPr>
              <w:tcW w:w="${colWidth}" w:type="dxa"/>
              ${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>' : ''}
              <w:tcMar>
                <w:top w:w="120" w:type="dxa"/>
                <w:bottom w:w="120" w:type="dxa"/>
                <w:left w:w="140" w:type="dxa"/>
                <w:right w:w="140" w:type="dxa"/>
              </w:tcMar>
            </w:tcPr>
            <w:p>
              <w:pPr><w:spacing w:after="0"/></w:pPr>
              ${renderInlineMarkdownRuns(text, isHeader ? '0F172A' : '334155', isHeader ? 22 : 20, isHeader)}
            </w:p>
          </w:tc>`;
      }
      tblXml += `</w:tr>`;
    });

    tblXml += `</w:tbl><w:p><w:pPr><w:spacing w:after="160"/></w:pPr></w:p>`;
    bodyXml.push(tblXml);
    tableRows = [];
  };

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    // Check table row
    if (line.startsWith('|') && line.endsWith('|')) {
      if (!inTable) inTable = true;
      // Skip separator |---|---|
      if (line.replace(/[\s|:-]/g, '').length > 0) {
        const cells = line
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim());
        tableRows.push(cells);
      }
      i++;
      continue;
    } else if (inTable) {
      inTable = false;
      flushTable();
    }

    if (!line) {
      bodyXml.push('<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>');
      i++;
      continue;
    }

    // Code block
    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) i++;

      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:pBdr>
              <w:left w:val="single" w:sz="12" w:space="10" w:color="7C3AED"/>
            </w:pBdr>
            <w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>
            <w:spacing w:before="120" w:after="120"/>
            <w:ind w:left="240" w:right="240"/>
          </w:pPr>
          <w:r>
            <w:rPr>
              <w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>
              <w:sz w:val="19"/>
              <w:color w:val="334155"/>
            </w:rPr>
            <w:t xml:space="preserve">${escapeXml(codeLines.join('\n'))}</w:t>
          </w:r>
        </w:p>`);
      continue;
    }

    // Callout
    if (/^>\s*\[!(NOTE|TIP|WARNING|IMPORTANT)\]/i.test(line)) {
      const calloutText: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        calloutText.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:pBdr>
              <w:left w:val="single" w:sz="24" w:space="12" w:color="6366F1"/>
            </w:pBdr>
            <w:shd w:val="clear" w:color="auto" w:fill="EEF2FF"/>
            <w:spacing w:before="140" w:after="140"/>
            <w:ind w:left="280" w:right="200"/>
          </w:pPr>
          <w:r>
            <w:rPr>
              <w:b/>
              <w:sz w:val="21"/>
              <w:color w:val="312E81"/>
            </w:rPr>
            <w:t>${escapeXml(calloutText.join(' '))}</w:t>
          </w:r>
        </w:p>`);
      continue;
    }

    // Headings H1-H6
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      const sizeMap: Record<number, number> = { 1: 44, 2: 32, 3: 26, 4: 24, 5: 22, 6: 20 };
      const colorMap: Record<number, string> = {
        1: '0F172A',
        2: '1E293B',
        3: '334155',
        4: '334155',
        5: '475569',
        6: '475569',
      };
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:spacing w:before="${level <= 2 ? 300 : 200}" w:after="90"/>
          </w:pPr>
          ${renderInlineMarkdownRuns(headingText, colorMap[level] || '334155', sizeMap[level] || 22, true)}
        </w:p>`);
    } else if (/^>\s?/.test(line)) {
      const quoteText = line.replace(/^>\s?/, '');
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:pBdr><w:left w:val="single" w:sz="16" w:space="10" w:color="94A3B8"/></w:pBdr>
            <w:ind w:left="360"/>
            <w:spacing w:before="80" w:after="80"/>
          </w:pPr>
          ${renderInlineMarkdownRuns(quoteText, '475569', 22)}
        </w:p>`);
    } else if (/^[-*]\s+/.test(rawLine.trim())) {
      const indentLevel = Math.min(4, Math.floor((rawLine.match(/^(\s*)/)?.[1].length ?? 0) / 2));
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:ind w:left="${480 + indentLevel * 320}" w:hanging="240"/>
            <w:spacing w:after="80"/>
          </w:pPr>
          <w:r>
            <w:rPr><w:sz w:val="22"/><w:color w:val="334155"/></w:rPr>
            <w:t xml:space="preserve">• </w:t>
          </w:r>
          ${renderInlineMarkdownRuns(line.slice(2).trim(), '334155', 22)}
        </w:p>`);
    } else if (/^\d+\.\s+/.test(line)) {
      const match = line.match(/^(\d+)\.\s+(.+)$/);
      const num = match ? match[1] : '1';
      const text = match ? match[2] : line;
      const indentLevel = Math.min(4, Math.floor((rawLine.match(/^(\s*)/)?.[1].length ?? 0) / 2));
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:ind w:left="${480 + indentLevel * 320}" w:hanging="240"/>
            <w:spacing w:after="80"/>
          </w:pPr>
          <w:r>
            <w:rPr><w:sz w:val="22"/><w:color w:val="334155"/><w:b/></w:rPr>
            <w:t xml:space="preserve">${num}. </w:t>
          </w:r>
          ${renderInlineMarkdownRuns(text, '334155', 22)}
        </w:p>`);
    } else if (line === '---' || line === '\\pagebreak') {
      bodyXml.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    } else {
      bodyXml.push(`
        <w:p>
          <w:pPr>
            <w:spacing w:after="140" w:line="276" w:lineRule="auto"/>
          </w:pPr>
          ${renderInlineMarkdownRuns(line, '334155', 22)}
        </w:p>`);
    }

    i++;
  }

  if (inTable) flushTable();

  // WordprocessingML document structure with section properties and footer reference
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyXml.join('\n')}
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId2"/>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:pBdr>
        <w:top w:val="single" w:sz="4" w:space="10" w:color="E2E8F0"/>
      </w:pBdr>
      <w:jc w:val="right"/>
      <w:spacing w:before="120" w:after="0"/>
    </w:pPr>
    <w:r>
      <w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr>
      <w:t xml:space="preserve">Ayatrisya Document Intelligence  •  Page </w:t>
    </w:r>
    <w:fldSimple w:instr="PAGE"/>
    <w:r>
      <w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr>
      <w:t xml:space="preserve"> of </w:t>
    </w:r>
    <w:fldSimple w:instr="NUMPAGES"/>
  </w:p>
</w:ftr>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

  const documentRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>`;

  const packageRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const entries: ZipFileEntry[] = [
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: packageRelsXml },
    { path: 'word/document.xml', data: documentXml },
    { path: 'word/footer1.xml', data: footerXml },
    { path: 'word/_rels/document.xml.rels', data: documentRelsXml },
  ];

  return buildZipArchive(entries);
}

/**
 * Downloads a generated DOCX document in the user's browser.
 */
export function downloadDocx(content: string, filename: string, title?: string) {
  const bytes = buildDocxArchive(title || filename.replace(/\.docx$/i, ''), content);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  downloadBlob(blob, filename.endsWith('.docx') ? filename : `${filename}.docx`);
}
