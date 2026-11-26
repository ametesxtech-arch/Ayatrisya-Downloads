import React from 'react';
// @ts-ignore
globalThis.React = React;
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectImageRequest } from '@/lib/image-intent';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { VisualGalleryRenderer } from '@/components/interactive-blocks/VisualGalleryRenderer';

describe('Rich AI Responses & Visual Web Research (Tests A–F)', () => {
  it('TEST A & E: distinguishes real picture/reference searches from AI image generation', () => {
    const testA = detectImageRequest("Show me real pictures of Blender's 3D modelling interface.");
    expect(testA.isImageRequest).toBe(false);

    const testE = detectImageRequest('Show me pictures of futuristic cities.');
    expect(testE.isImageRequest).toBe(false);

    const testD = detectImageRequest('Generate an image of a futuristic city.');
    expect(testD.isImageRequest).toBe(true);
    expect(testD.cleanPrompt.toLowerCase()).toContain('futuristic city');
  });

  it('TEST A & B: renders VisualGalleryRenderer with captions, source attribution, and safe links', () => {
    const html = renderToStaticMarkup(
      <VisualGalleryRenderer
        images={[
          {
            title: 'Blender 4.0 Modelling Viewport',
            imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/0/0c/Blender_logo_no_text.svg',
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Blender_logo_no_text.svg',
            sourceName: 'Wikimedia Commons',
            caption: 'Official Blender 3D interface reference',
          },
        ]}
      />,
    );
    expect(html).toContain('Visual References');
    expect(html).toContain('Wikimedia Commons');
    expect(html).toContain('Official Blender 3D interface reference');
    expect(html).toContain('Source');
  });

  it('TEST B, C & F: renders tables, headings, emojis, LaTeX math, visual-gallery blocks, and Python code blocks', () => {
    const md = [
      '## 🔍 Blender vs FreeCAD',
      '',
      '| Tool | Focus | License |',
      '| --- | --- | --- |',
      '| Blender | 3D Modelling & Animation 🎨 | GPL |',
      '| FreeCAD | Parametric CAD ⚙️ | LGPL |',
      '',
      'Compression ratio formula: $r = \\frac{V_d + V_c}{V_c}$',
      '',
      '```python',
      'import bpy',
      'bpy.ops.mesh.primitive_cube_add(size=2)',
      '```',
      '',
      '```visual-gallery',
      JSON.stringify({
        version: '1.0',
        type: 'visual_gallery',
        images: [
          {
            title: 'Blender Viewport',
            imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Blender_logo_no_text.svg',
            sourceUrl: 'https://www.blender.org',
            sourceName: 'blender.org',
          },
        ],
      }),
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(<MarkdownRenderer content={md} />);
    expect(html).toContain('<table');
    expect(html).toContain('Blender');
    expect(html).toContain('FreeCAD');
    expect(html).toContain('katex');
    expect(html).toContain('bpy.ops.mesh.primitive_cube_add');
    expect(html).toContain('Visual References');
    expect(html).toContain('blender.org');
  });
});
