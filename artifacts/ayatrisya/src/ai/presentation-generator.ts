import { modelClient } from '@/ai/client';
import { repository } from '@/storage/repository';
import type { Slide, SlideLayout, SlideMetric, SlideTimelineStep, SlideTable } from '@/lib/pptx-export';
import { slidesToJson } from '@/components/ItemEditors';
import { PRESENTATION_TEMPLATES, getPresentationTemplateById } from '@/lib/presentation-templates';
import type { ProjectItem } from '@/storage/types';

export interface GeneratedPresentationResult {
  title: string;
  themeDescription: string;
  slides: Slide[];
  slidesJson: string;
  item?: ProjectItem;
}

export interface PresentationGenerationProgress {
  step: 'planning' | 'generating_slides' | 'assembling' | 'saving' | 'completed' | 'error';
  totalSlides: number;
  completedSlides: number;
  currentSlideTitle?: string;
  error?: string;
}

const VALID_LAYOUTS: SlideLayout[] = [
  'title',
  'section-header',
  'two-column',
  'metrics',
  'timeline',
  'process',
  'comparison',
  'table',
  'image-focus',
  'card-grid',
  'conclusion',
  'references',
  'bullets',
  'quote',
];

/**
 * Plans and writes structured multi-slide presentations using V1/V2 model routing.
 * Ensures balanced narrative progression: opening, explanatory, comparisons, metrics, and conclusion.
 */
function extractRequestedSlideCount(prompt: string, fallback: number): number {
  const m = prompt.match(/\b(\d{1,2})\s*(?:-\s*)?(?:page|pages|slide|slides)\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 2 && n <= 20) return n;
  }
  return fallback;
}

function selectTemplateForPrompt(prompt: string): string {
  const p = prompt.toLowerCase();
  if (/\b(car|cars|automotive|supercar|racing|motorsport|ev|vehicle)\b/.test(p)) {
    return PRESENTATION_TEMPLATES.find((t) => t.name.includes('Crimson Motorsport'))?.id || 'tpl-041';
  }
  if (/\b(ai|tech|software|code|robot|neural|cyber|quantum)\b/.test(p)) {
    return PRESENTATION_TEMPLATES.find((t) => t.name.includes('Midnight Violet'))?.id || 'tpl-001';
  }
  if (/\b(nature|climate|green|eco|forest|health|bio|enviro?n?ment|earth|planet|sustainab|ocean|solar|ecology)\b/.test(p)) {
    return PRESENTATION_TEMPLATES.find((t) => t.name.includes('Emerald Obsidian'))?.id || 'tpl-021';
  }
  if (/\b(finance|market|bank|business|startup|revenue)\b/.test(p)) {
    return PRESENTATION_TEMPLATES.find((t) => t.name.includes('Cobalt Indigo'))?.id || 'tpl-111';
  }
  return PRESENTATION_TEMPLATES[0].id;
}

const TOPIC_PHOTO_COLLECTIONS: Array<{ match: RegExp; urls: string[] }> = [
  {
    match: /\b(enviro?n?ment|nature|climate|green|eco|forest|earth|planet|sustainab|ocean|solar|renewable|carbon|biodiversity)\b/i,
    urls: [
      'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1473341304170-971dccb5ac1e?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1509391366360-2e959784a276?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1466611653911-95081537e5b7?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1518173946687-a4c8892bbd9f?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?auto=format&fit=crop&w=1200&q=80',
    ],
  },
  {
    match: /\b(car|cars|automotive|supercar|racing|motorsport|ev|vehicle|mobility)\b/i,
    urls: [
      'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1544829099-b9a0c07fad1a?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1593941707882-a5bba14938c7?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1552519507-da3b142c6e3d?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1580273916550-e323be2ae537?auto=format&fit=crop&w=1200&q=80',
    ],
  },
  {
    match: /\b(ai|tech|software|code|robot|neural|cyber|quantum|data|cloud)\b/i,
    urls: [
      'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1677442136019-21780ecad995?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1531297484001-80022131f5a1?auto=format&fit=crop&w=1200&q=80',
    ],
  },
];

const DEFAULT_EDITORIAL_PHOTOS = [
  'https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1486406146926-c627a92ad1ab?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1507668077129-56e32842fceb?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1519389950473-47ba0277781c?auto=format&fit=crop&w=1200&q=80',
];

function getCuratedTopicImageUrl(topic: string, slideTitle: string, index: number): string {
  const combined = `${topic} ${slideTitle}`;
  const matched = TOPIC_PHOTO_COLLECTIONS.find((c) => c.match.test(combined));
  const pool = matched ? matched.urls : DEFAULT_EDITORIAL_PHOTOS;
  return pool[index % pool.length];
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf('base64,');
      resolve(idx >= 0 ? result.slice(idx + 7) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function generatePresentationFromPrompt(
  prompt: string,
  options: {
    targetSlideCount?: number;
    model?: 'v1-fast' | 'v2-best';
    mode?: 'Normal' | 'Savage' | 'Joke';
    projectId?: string | null;
    tags?: string[];
    saveToWorkspace?: boolean;
    onProgress?: (progress: PresentationGenerationProgress) => void;
    signal?: AbortSignal;
  } = {}
): Promise<GeneratedPresentationResult> {
  const {
    targetSlideCount,
    model = 'v1-fast',
    mode = 'Normal',
    projectId = null,
    tags = ['ai-generated', 'presentation'],
    saveToWorkspace = true,
    onProgress,
    signal,
  } = options;

  const effectiveSlideCount = extractRequestedSlideCount(prompt, targetSlideCount ?? 6);
  const wantsImages = /\b(image|images|photo|photos|picture|pictures|visual|visuals|illustrated)\b/i.test(prompt) || true;
  const wantsSources = /\b(source|sources|citation|citations|reference|references)\b/i.test(prompt);
  const defaultTemplateId = selectTemplateForPrompt(prompt);

  onProgress?.({
    step: 'planning',
    totalSlides: effectiveSlideCount,
    completedSlides: 0,
  });

  const planPrompt = `You are the Ayatrisya Presentation Engine. A user wants to create an executive, modern presentation deck for:
"${prompt}"

EXACT Target slide count: ${effectiveSlideCount} slides (return EXACTLY ${effectiveSlideCount} slides in the "slides" array).

Design & Structure Requirements:
1. Diverse slide types from our 12 layout system:
   - "title": Deck title and subtitle.
   - "section-header": Chapter divider or milestone header.
   - "two-column": Two-column split comparing two perspectives or dimensions.
   - "metrics": KPI metrics (value, label, trend).
   - "timeline": Chronological sequence of milestones.
   - "process": Step-by-step workflow stages (01, 02, 03).
   - "comparison": Side-by-side comparison of conventional vs optimized approach.
   - "table": Structured table matrix.
   - "image-focus": Visual hero layout with image + narrative.
   - "card-grid": SmartArt cards (3 distinct bullet points).
   - "conclusion": Executive summary and next steps.
   - "references": Citations, source data, or appendix notes.

2. Visuals & Sources:
   - Include a vivid, concrete "imagePrompt" on EVERY slide describing a photorealistic or editorial illustration matching that slide's topic.${wantsSources ? '\n   - IMPORTANT: Include a real, concise "source" citation string on EVERY content slide (e.g., "Source: IEA Global EV Outlook 2024", "Source: SAE International") so sources appear inline in between slides.' : ''}
3. Engaging, professional writing with zero fluff.

Return a clean, valid JSON object with this exact structure:
{
  "title": "Main Deck Title",
  "themeDescription": "Dark Cinematic presentation",
  "slides": [
    {
      "title": "Title Slide Headline",
      "body": "Presenter tagline or deck subtitle",
      "layout": "title"
    },
    {
      "title": "Core Architecture Pillars",
      "body": "• High-throughput decoupled engine\\n• Zero-dependency vector graphics\\n• Sub-second response latency",
      "layout": "card-grid"
    },
    {
      "title": "System Performance Metrics",
      "body": "Key quantitative performance indicators",
      "layout": "metrics",
      "metrics": [
        { "value": "99.98%", "label": "Availability", "trend": "+4.2% YoY" },
        { "value": "<12ms", "label": "Latency", "trend": "Sub-second" },
        { "value": "10x", "label": "Speed", "trend": "Accelerated" }
      ]
    },
    {
      "title": "Execution Roadmap",
      "body": "Three-phase delivery strategy",
      "layout": "timeline",
      "timeline": [
        { "step": "01", "title": "Foundation", "description": "Core model routing and security layer" },
        { "step": "02", "title": "Integration", "description": "OpenXML standard verification" },
        { "step": "03", "title": "Scale", "description": "Global edge deployment" }
      ]
    },
    {
      "title": "Executive Summary & Action Plan",
      "body": "Strategic recap and immediate deployment milestones for the team.",
      "layout": "conclusion"
    }
  ]
}
Output ONLY raw valid JSON. Do not wrap in markdown or add conversational filler.`;

  const responseText = await modelClient.generateResponse(
    [{ role: 'user', content: planPrompt }],
    { model, mode, signal }
  );

  let parsedData: {
    title: string;
    themeDescription: string;
    slides: Array<{
      title: string;
      body: string;
      layout?: SlideLayout;
      subtitle?: string;
      category?: string;
      imagePrompt?: string;
      source?: string;
      metrics?: SlideMetric[];
      timeline?: SlideTimelineStep[];
      columns?: { leftTitle?: string; leftBody: string; rightTitle?: string; rightBody: string };
      table?: SlideTable;
    }>;
  };

  try {
    const cleaned = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
    const jsonBlock = cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned;
    parsedData = JSON.parse(jsonBlock);
  } catch {
    const topicTitle = prompt.slice(0, 52) || 'Ayatrisya Presentation';
    parsedData = {
      title: topicTitle,
      themeDescription: 'Gamma-style editorial deck',
      slides: [
        { title: topicTitle, body: 'Visual Overview, Key Insights & Sources', layout: 'title', category: 'OVERVIEW', source: 'Source: Editorial Synthesis' },
        { title: 'Core Landscape & Visual Context', body: `• Strategic overview of ${topicTitle}\n• Primary drivers and real-world impact\n• Modern design and engineering breakthroughs`, layout: 'image-focus', category: 'CONTEXT', source: 'Source: Industry Research' },
        {
          title: 'Key Comparative Dimensions',
          body: 'Side-by-side perspective',
          layout: 'comparison',
          category: 'ANALYSIS',
          columns: {
            leftTitle: 'Traditional Approach',
            leftBody: 'Legacy architectures with higher overhead and slower iteration.',
            rightTitle: 'Modern Evolution',
            rightBody: 'High-efficiency, sustainable, and intelligent systems.',
          },
          source: 'Source: Technical Benchmarks',
        },
        {
          title: 'Evolution & Milestones',
          body: 'Chronological progression',
          layout: 'timeline',
          category: 'TIMELINE',
          timeline: [
            { step: '01', title: 'Foundation', description: 'Early breakthroughs and core standards' },
            { step: '02', title: 'Acceleration', description: 'Mainstream adoption and scaling' },
            { step: '03', title: 'Next Horizon', description: 'Autonomous & sustainable future' },
          ],
          source: 'Source: Historical Archive',
        },
        { title: 'Key Takeaways & Conclusion', body: `• Clear strategic direction for ${topicTitle}\n• Measurable impact and adoption\n• Actionable next steps`, layout: 'conclusion', category: 'SUMMARY', source: 'Source: Executive Summary' },
      ],
    };
  }

  const rawSlides = parsedData.slides.slice(0, effectiveSlideCount);
  const activeTpl = getPresentationTemplateById(defaultTemplateId);
  const slides: Slide[] = rawSlides.map((s) => ({
    id: crypto.randomUUID(),
    title: String(s.title || 'Untitled Slide'),
    subtitle: s.subtitle ? String(s.subtitle) : undefined,
    body: String(s.body || ''),
    layout: s.layout && VALID_LAYOUTS.includes(s.layout) ? s.layout : 'card-grid',
    category: s.category,
    source: s.source ? String(s.source) : undefined,
    templateId: defaultTemplateId,
    metrics: s.metrics,
    timeline: s.timeline,
    columns: s.columns,
    table: s.table,
  }));

  if (wantsImages) {
    await Promise.all(
      rawSlides.slice(0, 6).map(async (raw, index) => {
        if (signal?.aborted) return;
        const slide = slides[index];
        if (!slide) return;
        const imgPrompt = raw.imagePrompt || `${slide.title}, ${prompt}, clean editorial photography, high resolution`;
        onProgress?.({
          step: 'generating_slides',
          totalSlides: slides.length,
          completedSlides: index,
          currentSlideTitle: `Generating visual for ${slide.title}`,
        });
        try {
          const generated = await modelClient.generateImage(imgPrompt, {
            model,
            format: 'PNG',
            aspectRatio: '16:9',
            signal,
          });
          const base64 = await blobToBase64(generated.blob);
          slide.imageDataBase64 = base64;
          slide.imageUrl = `data:${generated.blob.type || 'image/png'};base64,${base64}`;
          slide.imageCaption = slide.title;
        } catch {
          const fallbackUrl = getCuratedTopicImageUrl(prompt, slide.title, index);
          slide.imageUrl = fallbackUrl;
          slide.imageCaption = slide.title;
          try {
            const imgRes = await fetch(fallbackUrl, { signal: AbortSignal.timeout(2500) });
            if (imgRes.ok) {
              const imgBlob = await imgRes.blob();
              slide.imageDataBase64 = await blobToBase64(imgBlob);
            }
          } catch {
            // Keep HTTPS imageUrl for browser preview even if CORS/offline blocks base64 fetch
          }
        }
      })
    );
  }

  const jsonContent = slidesToJson(slides);

  let savedItem: ProjectItem | undefined;
  if (saveToWorkspace) {
    onProgress?.({
      step: 'saving',
      totalSlides: slides.length,
      completedSlides: slides.length,
    });

    savedItem = await repository.saveItem({
      title: parsedData.title,
      kind: 'presentation',
      content: jsonContent,
      projectId,
      tags,
    });
  }

  onProgress?.({
    step: 'completed',
    totalSlides: slides.length,
    completedSlides: slides.length,
  });

  return {
    title: parsedData.title,
    themeDescription: parsedData.themeDescription || 'Standard Presentation',
    slides,
    slidesJson: jsonContent,
    item: savedItem,
  };
}

/**
 * Regenerates an individual slide's title, body, and layout without altering any other slide in the deck.
 */
export async function regenerateSlide(
  slide: Slide,
  userInstruction: string,
  deckTitle: string,
  options: {
    model?: 'v1-fast' | 'v2-best';
    mode?: 'Normal' | 'Savage' | 'Joke';
    signal?: AbortSignal;
  } = {}
): Promise<Slide> {
  const { model = 'v1-fast', mode = 'Normal', signal } = options;

  const prompt = `You are revising slide "${slide.title}" in presentation deck "${deckTitle}".
Current body:
"""
${slide.body}
"""
Current layout: ${slide.layout}

User instruction for updating this slide:
"${userInstruction}"

Allowed layouts: "title", "section-header", "two-column", "metrics", "timeline", "process", "comparison", "table", "image-focus", "card-grid", "conclusion", "references".

Return a clean JSON object with updated title, body, and layout:
{
  "title": "Updated Slide Title",
  "body": "Updated slide body text or points",
  "layout": "${slide.layout}"
}
Output ONLY raw valid JSON.`;

  const updated = await modelClient.generateResponse(
    [{ role: 'user', content: prompt }],
    { model, mode, signal }
  );

  try {
    const cleaned = updated.replace(/```json/gi, '').replace(/```/g, '').trim();
    const res = JSON.parse(cleaned);
    return {
      ...slide,
      title: res.title || slide.title,
      body: res.body || slide.body,
      layout: VALID_LAYOUTS.includes(res.layout) ? res.layout : slide.layout,
    };
  } catch {
    return {
      ...slide,
      body: updated.trim(),
    };
  }
}
