import { downloadBlob } from '@/storage/backup';
import {
  parseMarkdownToDocument,
  sanitizeExportUrl,
  type InlineRun,
  type StructuredDocument,
} from './export/document-model';
import { buildZipArchive, parseAndValidateZipArchive, type ZipFileEntry } from './zip-export';

/**
 * Strips XML-illegal control characters and escapes XML special characters.
 */
function escapeXml(text: string): string {
  const safe = String(text ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface RelEntry {
  id: string;
  type: string;
  target: string;
  external?: boolean;
}

interface MediaEntry {
  path: string;
  ext: string;
  bytes: Uint8Array;
  widthEmu: number;
  heightEmu: number;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getPngDimensions(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length < 24) return null;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  return w > 0 && h > 0 ? { w, h } : null;
}

function getJpegDimensions(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xc0 || marker === 0xc2) {
      const h = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const w = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return w > 0 && h > 0 ? { w, h } : null;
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

function scaleImageToEmu(pxW: number, pxH: number): { widthEmu: number; heightEmu: number } {
  const maxWidthEmu = 5486400; // 6.0 inches
  const maxHeightEmu = 4572000; // 5.0 inches
  const rawW = pxW * 9525;
  const rawH = pxH * 9525;
  const ratio = Math.min(1, maxWidthEmu / rawW, maxHeightEmu / rawH);
  return {
    widthEmu: Math.max(91440, Math.round(rawW * ratio)),
    heightEmu: Math.max(91440, Math.round(rawH * ratio)),
  };
}

interface DocxRenderContext {
  nextRelId: number;
  rels: RelEntry[];
  media: MediaEntry[];
  nextDocPrId: number;
}

function addExternalLinkRel(ctx: DocxRenderContext, url: string): string {
  const id = `rId${ctx.nextRelId++}`;
  ctx.rels.push({
    id,
    type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
    target: url,
    external: true,
  });
  return id;
}

function tryAddDataImage(ctx: DocxRenderContext, url: string): { relId: string; widthEmu: number; heightEmu: number } | null {
  const match = url.match(/^data:image\/(png|jpeg|jpg|gif);base64,(.+)$/i);
  if (!match) return null;
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const bytes = base64ToUint8Array(match[2]);
  if (bytes.length === 0) return null;

  const dims =
    ext === 'png'
      ? getPngDimensions(bytes)
      : ext === 'jpg'
        ? getJpegDimensions(bytes)
        : null;
  const { widthEmu, heightEmu } = scaleImageToEmu(dims?.w ?? 640, dims?.h ?? 360);

  const imgIndex = ctx.media.length + 1;
  const target = `media/image${imgIndex}.${ext}`;
  const id = `rId${ctx.nextRelId++}`;
  ctx.media.push({
    path: `word/${target}`,
    ext,
    bytes,
    widthEmu,
    heightEmu,
  });
  ctx.rels.push({
    id,
    type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
    target,
  });
  return { relId: id, widthEmu, heightEmu };
}

function renderDrawingXml(ctx: DocxRenderContext, relId: string, widthEmu: number, heightEmu: number, alt: string): string {
  const docPrId = ctx.nextDocPrId++;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${widthEmu}" cy="${heightEmu}"/><wp:docPr id="${docPrId}" name="${escapeXml(alt || `Image ${docPrId}`)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(alt || 'image')}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

interface RunStyle {
  colorHex: string;
  sizeHalfPt: number;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
}

function renderInlineRuns(ctx: DocxRenderContext, runs: InlineRun[], style: RunStyle): string {
  return runs
    .map((run): string => {
      switch (run.type) {
        case 'text': {
          if (!run.text) return '';
          return `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>${style.bold ? '<w:b/>' : ''}${style.italic ? '<w:i/>' : ''}${style.strike ? '<w:strike/>' : ''}<w:sz w:val="${style.sizeHalfPt}"/><w:szCs w:val="${style.sizeHalfPt}"/><w:color w:val="${style.colorHex}"/></w:rPr><w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
        }
        case 'bold':
          return renderInlineRuns(ctx, run.children, { ...style, bold: true });
        case 'italic':
          return renderInlineRuns(ctx, run.children, { ...style, italic: true });
        case 'strike':
          return renderInlineRuns(ctx, run.children, { ...style, strike: true });
        case 'code':
          return `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>${style.bold ? '<w:b/>' : ''}<w:sz w:val="${Math.max(18, style.sizeHalfPt - 2)}"/><w:color w:val="4338CA"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:rPr><w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
        case 'math':
          return `<w:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/><w:sz w:val="${style.sizeHalfPt}"/><w:color w:val="312E81"/></w:rPr><w:t xml:space="preserve">${escapeXml(run.tex)}</w:t></w:r>`;
        case 'link': {
          const safeUrl = sanitizeExportUrl(run.url);
          if (safeUrl === '#') {
            return renderInlineRuns(ctx, run.label, style);
          }
          const relId = addExternalLinkRel(ctx, safeUrl);
          const inner = run.label
            .map((child) =>
              renderInlineRuns(ctx, [child], {
                ...style,
                colorHex: '2563EB',
              }),
            )
            .join('');
          return `<w:hyperlink r:id="${relId}">${inner.replace(/<w:rPr>/g, '<w:rPr><w:u w:val="single"/>')}</w:hyperlink>`;
        }
        case 'image': {
          const embedded = tryAddDataImage(ctx, run.url);
          if (embedded) {
            return renderDrawingXml(ctx, embedded.relId, embedded.widthEmu, embedded.heightEmu, run.alt);
          }
          return `<w:r><w:rPr><w:i/><w:sz w:val="${style.sizeHalfPt}"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve">[Image: ${escapeXml(run.alt || run.url)}]</w:t></w:r>`;
        }
      }
    })
    .join('');
}

export function buildDocxFromStructuredDocument(doc: StructuredDocument): Uint8Array {
  const ctx: DocxRenderContext = {
    nextRelId: 5, // rId1=styles, rId2=numbering, rId3=header1, rId4=footer1
    rels: [
      { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
      { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
      { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header', target: 'header1.xml' },
      { id: 'rId4', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer', target: 'footer1.xml' },
    ],
    media: [],
    nextDocPrId: 1,
  };

  const bodyXml: string[] = [];
  const docTitle = doc.metadata.title || 'Document';

  // Title paragraph using Title style
  bodyXml.push(`<w:p>
    <w:pPr><w:pStyle w:val="Title"/><w:spacing w:before="120" w:after="200"/></w:pPr>
    <w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/><w:sz w:val="52"/><w:color w:val="0F172A"/></w:rPr><w:t xml:space="preserve">${escapeXml(docTitle)}</w:t></w:r>
  </w:p>`);

  const headingStyleMap: Record<number, { styleId: string; size: number; color: string; before: number }> = {
    1: { styleId: 'Heading1', size: 36, color: '0F172A', before: 280 },
    2: { styleId: 'Heading2', size: 30, color: '1E293B', before: 240 },
    3: { styleId: 'Heading3', size: 26, color: '334155', before: 200 },
    4: { styleId: 'Heading4', size: 24, color: '334155', before: 160 },
    5: { styleId: 'Heading5', size: 22, color: '475569', before: 140 },
    6: { styleId: 'Heading6', size: 20, color: '475569', before: 120 },
  };

  for (const block of doc.blocks) {
    switch (block.type) {
      case 'heading': {
        const cfg = headingStyleMap[block.level] || headingStyleMap[3];
        bodyXml.push(`<w:p>
          <w:pPr>
            <w:pStyle w:val="${cfg.styleId}"/>
            <w:keepNext/>
            <w:spacing w:before="${cfg.before}" w:after="90"/>
          </w:pPr>
          ${renderInlineRuns(ctx, block.runs, { colorHex: cfg.color, sizeHalfPt: cfg.size, bold: true })}
        </w:p>`);
        break;
      }

      case 'paragraph': {
        const inner = renderInlineRuns(ctx, block.runs, { colorHex: '334155', sizeHalfPt: 22 });
        if (inner) {
          bodyXml.push(`<w:p>
            <w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr>
            ${inner}
          </w:p>`);
        }
        break;
      }

      case 'list': {
        for (const item of block.items) {
          const numId = item.ordered ? 2 : 1;
          const ilvl = Math.min(4, Math.max(0, item.level));
          bodyXml.push(`<w:p>
            <w:pPr>
              <w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>
              <w:spacing w:after="80" w:line="260" w:lineRule="auto"/>
            </w:pPr>
            ${renderInlineRuns(ctx, item.runs, { colorHex: '334155', sizeHalfPt: 22 })}
          </w:p>`);
        }
        break;
      }

      case 'table': {
        const colCount = Math.max(block.headers.length, 1);
        const totalWidth = 9360;
        const colWidth = Math.floor(totalWidth / colCount);
        const alignMap = { left: 'left', center: 'center', right: 'right' } as const;

        let tbl = `<w:tbl>
          <w:tblPr>
            <w:tblW w:w="${totalWidth}" w:type="dxa"/>
            <w:tblBorders>
              <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
              <w:left w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
              <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
              <w:right w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
              <w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
              <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
            </w:tblBorders>
          </w:tblPr>
          <w:tblGrid>`;
        for (let c = 0; c < colCount; c++) {
          tbl += `<w:gridCol w:w="${colWidth}"/>`;
        }
        tbl += `</w:tblGrid>`;

        // Header row
        tbl += `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>`;
        for (let c = 0; c < colCount; c++) {
          const jc = alignMap[block.alignments[c] || 'left'];
          tbl += `<w:tc>
            <w:tcPr>
              <w:tcW w:w="${colWidth}" w:type="dxa"/>
              <w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>
              <w:tcMar><w:top w:w="110" w:type="dxa"/><w:bottom w:w="110" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tcMar>
            </w:tcPr>
            <w:p><w:pPr><w:jc w:val="${jc}"/><w:spacing w:after="0"/></w:pPr>${renderInlineRuns(ctx, block.headers[c] || [], { colorHex: '0F172A', sizeHalfPt: 21, bold: true })}</w:p>
          </w:tc>`;
        }
        tbl += `</w:tr>`;

        // Data rows
        block.rows.forEach((row, rIdx) => {
          const zebra = rIdx % 2 === 1 ? '<w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>' : '';
          tbl += `<w:tr><w:trPr><w:cantSplit/></w:trPr>`;
          for (let c = 0; c < colCount; c++) {
            const jc = alignMap[block.alignments[c] || 'left'];
            tbl += `<w:tc>
              <w:tcPr>
                <w:tcW w:w="${colWidth}" w:type="dxa"/>
                ${zebra}
                <w:tcMar><w:top w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tcMar>
              </w:tcPr>
              <w:p><w:pPr><w:jc w:val="${jc}"/><w:spacing w:after="0"/></w:pPr>${renderInlineRuns(ctx, row[c] || [], { colorHex: '334155', sizeHalfPt: 20 })}</w:p>
            </w:tc>`;
          }
          tbl += `</w:tr>`;
        });

        tbl += `</w:tbl><w:p><w:pPr><w:spacing w:after="140"/></w:pPr></w:p>`;
        bodyXml.push(tbl);
        break;
      }

      case 'blockquote': {
        bodyXml.push(`<w:p>
          <w:pPr>
            <w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="94A3B8"/></w:pBdr>
            <w:ind w:left="360"/>
            <w:spacing w:before="100" w:after="120" w:line="260" w:lineRule="auto"/>
          </w:pPr>
          ${renderInlineRuns(ctx, block.runs, { colorHex: '475569', sizeHalfPt: 22, italic: true })}
        </w:p>`);
        break;
      }

      case 'callout': {
        const borderColor = block.kind === 'WARNING' || block.kind === 'CAUTION' ? 'D97706' : '6366F1';
        const fillColor = block.kind === 'WARNING' || block.kind === 'CAUTION' ? 'FEF3C7' : 'EEF2FF';
        bodyXml.push(`<w:p>
          <w:pPr>
            <w:pBdr><w:left w:val="single" w:sz="24" w:space="12" w:color="${borderColor}"/></w:pBdr>
            <w:shd w:val="clear" w:color="auto" w:fill="${fillColor}"/>
            <w:spacing w:before="140" w:after="140" w:line="260" w:lineRule="auto"/>
            <w:ind w:left="280" w:right="200"/>
          </w:pPr>
          <w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:sz w:val="21"/><w:color w:val="1E1B4B"/></w:rPr><w:t xml:space="preserve">[${block.kind}] </w:t></w:r>
          ${renderInlineRuns(ctx, block.runs, { colorHex: '312E81', sizeHalfPt: 21 })}
        </w:p>`);
        break;
      }

      case 'code': {
        const codeLines = block.code.split('\n');
        const lineRuns = codeLines
          .map((line, idx) => {
            const br = idx > 0 ? '<w:br/>' : '';
            return `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="18"/><w:color w:val="1E293B"/></w:rPr>${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`;
          })
          .join('');
        bodyXml.push(`<w:p>
          <w:pPr>
            <w:pStyle w:val="CodeBlock"/>
            <w:pBdr><w:left w:val="single" w:sz="12" w:space="10" w:color="7C3AED"/></w:pBdr>
            <w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>
            <w:spacing w:before="120" w:after="140" w:line="240" w:lineRule="auto"/>
            <w:ind w:left="240" w:right="240"/>
          </w:pPr>
          ${lineRuns}
        </w:p>`);
        break;
      }

      case 'math': {
        bodyXml.push(`<w:p>
          <w:pPr>
            <w:jc w:val="center"/>
            <w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>
            <w:spacing w:before="120" w:after="120"/>
          </w:pPr>
          <w:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/><w:sz w:val="23"/><w:color w:val="312E81"/></w:rPr><w:t xml:space="preserve">${escapeXml(block.tex)}</w:t></w:r>
        </w:p>`);
        break;
      }

      case 'image': {
        const embedded = tryAddDataImage(ctx, block.url);
        if (embedded) {
          bodyXml.push(`<w:p>
            <w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="80"/></w:pPr>
            ${renderDrawingXml(ctx, embedded.relId, embedded.widthEmu, embedded.heightEmu, block.alt)}
          </w:p>`);
          if (block.alt) {
            bodyXml.push(`<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="140"/></w:pPr><w:r><w:rPr><w:i/><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t>${escapeXml(block.alt)}</w:t></w:r></w:p>`);
          }
        } else {
          const linkRelId = sanitizeExportUrl(block.url) !== '#' ? addExternalLinkRel(ctx, block.url) : '';
          bodyXml.push(`<w:p>
            <w:pPr><w:spacing w:before="100" w:after="120"/></w:pPr>
            ${
              linkRelId
                ? `<w:hyperlink r:id="${linkRelId}"><w:r><w:rPr><w:u w:val="single"/><w:sz w:val="20"/><w:color w:val="2563EB"/></w:rPr><w:t>[Image: ${escapeXml(block.alt || block.url)}]</w:t></w:r></w:hyperlink>`
                : `<w:r><w:rPr><w:i/><w:sz w:val="20"/><w:color w:val="64748B"/></w:rPr><w:t>[Image: ${escapeXml(block.alt || block.url)}]</w:t></w:r>`
            }
          </w:p>`);
        }
        break;
      }

      case 'hr': {
        bodyXml.push(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="120" w:after="120"/></w:pPr></w:p>`);
        break;
      }

      case 'pagebreak': {
        bodyXml.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);
        break;
      }
    }
  }

  if (bodyXml.length === 1) {
    bodyXml.push('<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>');
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${bodyXml.join('\n')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId3"/>
      <w:footerReference w:type="default" r:id="rId4"/>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:color w:val="334155"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="52"/><w:color w:val="0F172A"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="0F172A"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="1E293B"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="334155"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="24"/><w:color w:val="334155"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading5"><w:name w:val="heading 5"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="22"/><w:color w:val="475569"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading6"><w:name w:val="heading 6"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:sz w:val="20"/><w:color w:val="475569"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="18"/></w:rPr></w:style>
</w:styles>`;

  const bulletLvls = [0, 1, 2, 3, 4]
    .map(
      (lvl) => `<w:lvl w:ilvl="${lvl}">
        <w:start w:val="1"/>
        <w:numFmt w:val="bullet"/>
        <w:lvlText w:val="${lvl % 2 === 0 ? '•' : '◦'}"/>
        <w:lvlJc w:val="left"/>
        <w:pPr><w:ind w:left="${720 + lvl * 360}" w:hanging="360"/></w:pPr>
      </w:lvl>`,
    )
    .join('');

  const decimalLvls = [0, 1, 2, 3, 4]
    .map(
      (lvl) => `<w:lvl w:ilvl="${lvl}">
        <w:start w:val="1"/>
        <w:numFmt w:val="decimal"/>
        <w:lvlText w:val="%${lvl + 1}."/>
        <w:lvlJc w:val="left"/>
        <w:pPr><w:ind w:left="${720 + lvl * 360}" w:hanging="360"/></w:pPr>
      </w:lvl>`,
    )
    .join('');

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">${bulletLvls}</w:abstractNum>
  <w:abstractNum w:abstractNumId="2">${decimalLvls}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`;

  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="6" w:color="E2E8F0"/></w:pBdr><w:spacing w:after="80"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="17"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve">${escapeXml(docTitle)}  •  Ayatrisya Workspace</w:t></w:r>
  </w:p>
</w:hdr>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:pBdr><w:top w:val="single" w:sz="4" w:space="10" w:color="E2E8F0"/></w:pBdr>
      <w:jc w:val="right"/>
      <w:spacing w:before="120" w:after="0"/>
    </w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve">Ayatrisya Document Intelligence  •  Page </w:t></w:r>
    <w:fldSimple w:instr="PAGE"/>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve"> of </w:t></w:r>
    <w:fldSimple w:instr="NUMPAGES"/>
  </w:p>
</w:ftr>`;

  const documentRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${ctx.rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type}" Target="${escapeXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`,
    )
    .join('\n  ')}
</Relationships>`;

  const packageRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const mediaExtensions = new Set(ctx.media.map((m) => m.ext));
  const mimeByExt: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    gif: 'image/gif',
  };
  const mediaDefaults = Array.from(mediaExtensions)
    .map((ext) => `<Default Extension="${ext}" ContentType="${mimeByExt[ext] || 'application/octet-stream'}"/>`)
    .join('\n  ');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${mediaDefaults}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

  const entries: ZipFileEntry[] = [
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: packageRelsXml },
    { path: 'word/document.xml', data: documentXml },
    { path: 'word/styles.xml', data: stylesXml },
    { path: 'word/numbering.xml', data: numberingXml },
    { path: 'word/header1.xml', data: headerXml },
    { path: 'word/footer1.xml', data: footerXml },
    { path: 'word/_rels/document.xml.rels', data: documentRelsXml },
    ...ctx.media.map((m) => ({ path: m.path, data: m.bytes })),
  ];

  return buildZipArchive(entries);
}

/**
 * Generates a valid OpenXML (.docx) document from Markdown or structured document text.
 */
export function buildDocxArchive(title: string, markdownContent: string): Uint8Array {
  const doc = parseMarkdownToDocument(markdownContent, { title });
  return buildDocxFromStructuredDocument(doc);
}

/**
 * Downloads a generated DOCX document in the user's browser after structural validation.
 */
export function downloadDocx(content: string, filename: string, title?: string) {
  const resolvedTitle = title || filename.replace(/\.docx$/i, '');
  const bytes = buildDocxArchive(resolvedTitle, content);
  const zipCheck = parseAndValidateZipArchive(bytes);
  if (!zipCheck.valid) {
    throw new Error(`DOCX archive validation failed: ${zipCheck.errors.join('; ')}`);
  }
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  downloadBlob(blob, filename.endsWith('.docx') ? filename : `${filename}.docx`);
}
