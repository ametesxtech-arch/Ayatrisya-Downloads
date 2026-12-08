import { describe, expect, it } from 'vitest';
import { PRESENTATION_TEMPLATES } from '@/lib/presentation-templates';
import { generatePptx, type Slide } from '@/lib/pptx-export';
import { validateExportArtifact } from '@/lib/export/validator';

describe('Presentation Suite — 300 Templates, Images & PPTX Export', () => {
  it('provides 300 unique templates with distinct backgrounds and palettes', () => {
    expect(PRESENTATION_TEMPLATES).toHaveLength(300);
    const uniqueIds = new Set(PRESENTATION_TEMPLATES.map((t) => t.id));
    const uniqueNames = new Set(PRESENTATION_TEMPLATES.map((t) => t.name));
    expect(uniqueIds.size).toBe(300);
    expect(uniqueNames.size).toBe(300);
    expect(PRESENTATION_TEMPLATES.every((t) => t.bgGradient && t.bgHex)).toBe(true);
  });

  it('exports valid .pptx with custom template colors, inline source, and embedded PNG image', () => {
    const samplePngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const slides: Slide[] = [
      {
        id: 's1',
        title: 'Future of Electric Cars',
        body: 'Solid-state batteries and autonomous drivetrains',
        layout: 'title',
        imageDataBase64: samplePngBase64,
        source: 'Source: IEA Global EV Outlook 2025',
      },
      {
        id: 's2',
        title: 'Key Automotive Pillars',
        body: '• 800V fast charging\n• Software-defined chassis\n• Carbon fiber aero',
        layout: 'card-grid',
        source: 'Source: SAE International',
      },
    ];

    const tpl = PRESENTATION_TEMPLATES.find((t) => t.name.includes('Crimson Motorsport'))!;
    const bytes = generatePptx('Automotive Deck', slides, { template: tpl });
    const validation = validateExportArtifact('pptx', bytes);
    expect(validation.valid).toBe(true);

    const decoded = new TextDecoder('latin1').decode(bytes);
    expect(decoded).toContain('ppt/media/image1.png');
    expect(decoded).toContain('ppt/slides/_rels/slide1.xml.rels');
    expect(decoded).toContain('Source: IEA Global EV Outlook 2025');
    expect(decoded).toContain(tpl.bgHex);
  });
});
