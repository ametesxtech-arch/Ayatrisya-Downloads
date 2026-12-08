import { modelClient } from '@/ai/client';
import { repository } from '@/storage/repository';
import type { Slide, SlideLayout, SlideMetric, SlideTimelineStep, SlideTable } from '@/lib/pptx-export';
import { slidesToJson } from '@/components/ItemEditors';
import { PRESENTATION_TEMPLATES } from '@/lib/presentation-templates';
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

interface WebResearchResult {
  facts: Array<{ title: string; extract: string; url: string }>;
  imageUrls: Array<{ url: string; source: string; title: string }>;
}

function extractCoreTopic(prompt: string): string {
  const cleaned = prompt
    .replace(/\b(make|create|generate|build|design|write|prepare|give|me|please|can|you|i|want|need|also|add|some|more|texts?|detailed|explanations?|explain|images?|pictures?|photos?|visuals?|sources?|citations?|in\s+between|pages?|slides?|ppt|pptx|presentation|deck|about|on|for|with|and|of|the|a|an)\b/gi, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || prompt.trim();
}

/**
 * Fetches real, factual web summaries and clean topic-matched photographs
 * from Wikipedia (filtering out diagrams, icons, logos, and unrelated hits).
 */
async function fetchRealWebResearch(query: string, signal?: AbortSignal): Promise<WebResearchResult> {
  const cleanQuery = extractCoreTopic(query);
  const queryWords = cleanQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);

  const facts: WebResearchResult['facts'] = [];
  const imageUrls: WebResearchResult['imageUrls'] = [];
  const seenUrls = new Set<string>();

  try {
    const wikiEndpoint =
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanQuery)}` +
      `&gsrlimit=6&prop=pageimages|extracts|info&inprop=url&pithumbsize=1200&exintro=1&explaintext=1&exsentences=4&format=json&origin=*`;
    const res = await fetch(wikiEndpoint, { signal: signal ?? AbortSignal.timeout(4500) });
    if (res.ok) {
      const json = (await res.json()) as any;
      const pages = Object.values(json?.query?.pages || {}) as any[];
      pages.sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      for (const page of pages) {
        const title = String(page.title || '');
        const extract = String(page.extract || '');
        const haystack = `${title} ${extract}`.toLowerCase();
        const isRelevant = queryWords.length === 0 || queryWords.some((w) => haystack.includes(w));
        if (!isRelevant) continue;

        if (extract && title && page.fullurl) {
          facts.push({
            title,
            extract: extract.slice(0, 450),
            url: String(page.fullurl),
          });
        }
        const thumb = page?.thumbnail?.source;
        const width = Number(page?.thumbnail?.width || 0);
        if (
          typeof thumb === 'string' &&
          /\.(jpe?g|png|webp)(\?|$)/i.test(thumb) &&
          !/logo|icon|flag|map|diagram|chart|graph|coat_of_arms|signature|symbol/i.test(thumb) &&
          (width === 0 || width >= 400) &&
          !seenUrls.has(thumb)
        ) {
          seenUrls.add(thumb);
          imageUrls.push({
            url: thumb,
            source: `Wikipedia: ${title}`,
            title,
          });
        }
      }
    }
  } catch {
    // Best-effort Wikipedia search
  }

  return { facts, imageUrls };
}

async function fetchSlideSpecificImage(
  slideQuery: string,
  coreTopic: string,
  signal?: AbortSignal
): Promise<{ url: string; source: string } | null> {
  const combinedQuery = `${slideQuery} ${coreTopic}`.trim();
  try {
    const wikiEndpoint =
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(combinedQuery)}` +
      `&gsrlimit=4&prop=pageimages&pithumbsize=1200&format=json&origin=*`;
    const res = await fetch(wikiEndpoint, { signal: signal ?? AbortSignal.timeout(3500) });
    if (res.ok) {
      const json = (await res.json()) as any;
      const pages = Object.values(json?.query?.pages || {}) as any[];
      pages.sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      for (const page of pages) {
        const thumb = page?.thumbnail?.source;
        const width = Number(page?.thumbnail?.width || 0);
        if (
          typeof thumb === 'string' &&
          /\.(jpe?g|png|webp)(\?|$)/i.test(thumb) &&
          !/logo|icon|flag|map|diagram|chart|graph|coat_of_arms|signature|symbol/i.test(thumb) &&
          (width === 0 || width >= 400)
        ) {
          return { url: thumb, source: `Wikipedia: ${String(page.title || coreTopic)}` };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseDeckJsonStrict(raw: string): {
  title: string;
  themeDescription?: string;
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
} {
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  const jsonText = (cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned).replace(/,\s*([}\]])/g, '$1');
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.slides) || parsed.slides.length === 0) {
    throw new Error('Model response did not contain a valid slides array.');
  }
  return parsed;
}

/**
 * Plans and writes structured Ayatrisya presentations using real web research,
 * real AI content generation (zero mock content), and real web/AI-generated photography.
 */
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

  const coreTopic = extractCoreTopic(prompt);
  const effectiveSlideCount = extractRequestedSlideCount(prompt, targetSlideCount ?? 6);
  const preferAiImages = /\b(generate\s+images?|ai\s+images?|create\s+images?|draw)\b/i.test(prompt);
  const wantsDetailedText = /\b(more\s+texts?|detailed|in-?depth|explain|explanations?|comprehensive|long|elaborate)\b/i.test(prompt);
  const wantsSources = /\b(source|sources|citation|citations|reference|references)\b/i.test(prompt) || true;
  const defaultTemplateId = selectTemplateForPrompt(prompt);

  onProgress?.({
    step: 'planning',
    totalSlides: effectiveSlideCount,
    completedSlides: 0,
    currentSlideTitle: `Researching real facts & visuals for "${coreTopic}"…`,
  });

  const webResearch = await fetchRealWebResearch(coreTopic, signal);
  const researchContext =
    webResearch.facts.length > 0
      ? `\n\nVERIFIED WEB RESEARCH CONTEXT ON "${coreTopic}" (use these real facts and cite their exact URLs/titles in "source"):\n${webResearch.facts
          .slice(0, 6)
          .map((f, i) => `[${i + 1}] ${f.title} (${f.url}): ${f.extract}`)
          .join('\n')}`
      : '';

  const depthInstruction = wantsDetailedText
    ? 'The user explicitly asked for DETAILED EXPLANATIONS and MORE TEXT. Write rich, informative, multi-sentence explanations (2-3 detailed sentences per point/column) packed with real facts, numbers, and examples.'
    : 'Write clear, high-signal, factual points tailored specifically to the topic.';

  const planPrompt = `You are the Ayatrisya Presentation Architect.
PRIMARY USER INSTRUCTION (follow every requirement strictly):
"${prompt}"

Core Topic: "${coreTopic}"
EXACT Target slide count: ${effectiveSlideCount} slides (return EXACTLY ${effectiveSlideCount} slides in the "slides" array).
${researchContext}

Design & Content Rules:
1. Stay 100% focused on "${coreTopic}" and the user's exact request. NEVER invent unrelated topics or generic placeholder filler.
2. ${depthInstruction}
3. Use diverse modern slide layouts from: "title", "image-focus", "metrics", "comparison", "two-column", "timeline", "process", "table", "card-grid", "conclusion".
   - For "metrics": provide 3 real quantitative facts in "metrics": [{"value":"...","label":"...","trend":"..."}].
   - For "comparison" or "two-column": provide "columns": {"leftTitle":"...","leftBody":"...","rightTitle":"...","rightBody":"..."}.
   - For "timeline" or "process": provide 3 stages in "timeline": [{"step":"01","title":"...","description":"..."}].
   - For "table": provide "table": {"headers":[...],"rows":[[...]]}.
   - For "card-grid" or "image-focus": provide 3 newline-separated points in "body".
4. Include a specific "imagePrompt" (2-4 Wikipedia/photo search words strictly about that slide AND "${coreTopic}", e.g. "${coreTopic} engine", "${coreTopic} electric") on EVERY slide.${wantsSources ? '\n5. Include a concise real "source" citation on EVERY slide.' : ''}

Return ONLY valid JSON:
{
  "title": "Compelling Deck Title",
  "themeDescription": "Visual style description",
  "slides": [
    {
      "title": "Slide Title",
      "category": "SECTION TAG",
      "body": "Concise narrative or newline-separated points",
      "layout": "title",
      "imagePrompt": "keyword query for real photo",
      "source": "Source: ..."
    }
  ]
}`;

  let parsedData: ReturnType<typeof parseDeckJsonStrict> | null = null;
  let lastParseError: unknown;

  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptPrompt =
      attempt === 0
        ? planPrompt
        : `${planPrompt}\n\nCRITICAL: Your previous output was not valid JSON. Output ONLY a raw JSON object starting with { and ending with }. No markdown fences, no commentary.`;
    const responseText = await modelClient.generateResponse(
      [{ role: 'user', content: attemptPrompt }],
      { model, mode, signal }
    );
    try {
      parsedData = parseDeckJsonStrict(responseText);
      break;
    } catch (err) {
      lastParseError = err;
    }
  }

  if (!parsedData) {
    throw new Error(
      `Presentation generation failed: the AI model returned invalid JSON (${
        lastParseError instanceof Error ? lastParseError.message : 'parse error'
      }). Please retry.`
    );
  }

  const rawSlides = parsedData.slides.slice(0, effectiveSlideCount);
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

  // Attach real web photographs (from Wikipedia / Wikimedia Commons) or AI-generated images
  await Promise.all(
    rawSlides.map(async (raw, index) => {
      if (signal?.aborted) return;
      const slide = slides[index];
      if (!slide) return;
      const imgQuery = raw.imagePrompt || `${slide.title} ${prompt}`;
      onProgress?.({
        step: 'generating_slides',
        totalSlides: slides.length,
        completedSlides: index,
        currentSlideTitle: `Fetching real visual for ${slide.title}`,
      });

      // 1. If user explicitly asked to generate AI images, try AI image generation first
      if (preferAiImages) {
        try {
          const generated = await modelClient.generateImage(`${slide.title}, ${imgQuery}, editorial photography`, {
            model,
            format: 'JPEG',
            aspectRatio: '16:9',
            signal,
          });
          const base64 = await blobToBase64(generated.blob);
          slide.imageUrl = `data:${generated.blob.type || 'image/jpeg'};base64,${base64}`;
          slide.imageCaption = slide.title;
          return;
        } catch {
          // Fall through to real web image search
        }
      }

      // 2. Search Wikipedia for this specific slide + core topic, or use topic-verified research image
      const slideSpecific = await fetchSlideSpecificImage(imgQuery, coreTopic, signal);
      const webCandidate = slideSpecific || webResearch.imageUrls[index];
      if (webCandidate) {
        slide.imageUrl = webCandidate.url;
        slide.imageCaption = slide.title;
        if (!slide.source) {
          slide.source = `Image: ${webCandidate.source}`;
        }
        return;
      }

      // 3. Final fallback: try AI image generation if web search returned zero images
      if (!preferAiImages) {
        try {
          const generated = await modelClient.generateImage(`${slide.title}, ${imgQuery}, editorial photography`, {
            model,
            format: 'JPEG',
            aspectRatio: '16:9',
            signal,
          });
          const base64 = await blobToBase64(generated.blob);
          slide.imageUrl = `data:${generated.blob.type || 'image/jpeg'};base64,${base64}`;
          slide.imageCaption = slide.title;
        } catch {
          // Leave slide clean without fake SVG box if neither web nor AI image is reachable
        }
      }
    })
  );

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
    themeDescription: parsedData.themeDescription || 'Ayatrisya Presentation',
    slides,
    slidesJson: jsonContent,
    item: savedItem,
  };
}

/**
 * Regenerates a single slide via AI for focused polish without changing the rest of the deck.
 */
export async function regenerateSlide(
  slide: Slide,
  instruction: string,
  deckTitle: string,
  options: { model?: 'v1-fast' | 'v2-best'; mode?: 'Normal' | 'Savage' | 'Joke'; signal?: AbortSignal } = {}
): Promise<Partial<Slide>> {
  const { model = 'v1-fast', mode = 'Normal', signal } = options;

  const prompt = `You are polishing a single slide from the presentation "${deckTitle}".
Current slide title: "${slide.title}"
Current layout: "${slide.layout}"
Current body: "${slide.body}"

User instruction: "${instruction}"

Return ONLY valid JSON with updated fields:
{
  "title": "Polished Title",
  "body": "Polished content",
  "layout": "${slide.layout}"
}`;

  const res = await modelClient.generateResponse([{ role: 'user', content: prompt }], { model, mode, signal });
  const cleaned = res.replace(/```json/gi, '').replace(/```/g, '').trim();
  const parsed = JSON.parse(cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned);
  return {
    title: parsed.title ? String(parsed.title) : slide.title,
    body: parsed.body ? String(parsed.body) : slide.body,
    layout: parsed.layout && VALID_LAYOUTS.includes(parsed.layout) ? parsed.layout : slide.layout,
  };
}
