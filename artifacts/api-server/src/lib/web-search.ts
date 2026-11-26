// Web Search and Visual Internet Retrieval Engine for Ayatrisya AI
// Parent Company: Ametesx

export type SearchResult = {
  title: string;
  snippet: string;
  link: string;
};

export type ImageSearchResult = {
  title: string;
  imageUrl: string;
  thumbnailUrl?: string;
  sourceUrl: string;
  sourceName: string;
  caption?: string;
};

const imageCache = new Map<string, { expiresAt: number; results: ImageSearchResult[] }>();
const IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;

export async function searchInternet(query: string, maxResults = 5): Promise<SearchResult[]> {
  const cleanQuery = query.trim().slice(0, 150);
  if (!cleanQuery) return [];

  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`;
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) return [];

    const html = await response.text();
    const results: SearchResult[] = [];

    const linkMatches = [...html.matchAll(/<a[^>]*class="result__snippet"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    const titleMatches = [...html.matchAll(/<a[^>]*class="result__url"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];

    for (let i = 0; i < Math.min(linkMatches.length, maxResults); i++) {
      const rawSnippet = linkMatches[i][2] ?? "";
      const rawUrl = linkMatches[i][1] ?? "";
      const rawTitle = titleMatches[i]?.[2] ?? cleanQuery;

      const snippet = rawSnippet.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      const title = rawTitle.replace(/<[^>]+>/g, "").trim();

      if (snippet.length > 10) {
        let link = rawUrl;
        const uddgMatch = rawUrl.match(/uddg=([^&]+)/);
        if (uddgMatch) {
          try { link = decodeURIComponent(uddgMatch[1]); } catch {}
        }
        results.push({ title: title || `Result ${i + 1}`, snippet, link });
      }
    }

    return results;
  } catch {
    return [];
  }
}

function normalizeImageLookupQuery(rawQuery: string): string {
  return rawQuery
    .replace(/\b(show\s+me|find|get|fetch|search\s+for|real|genuine|actual|pictures?\s+of|images?\s+of|photos?\s+of|reference\s+images?\s+of|examples?\s+of|please|can\s+you)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || rawQuery.trim().slice(0, 120);
}

async function searchDuckDuckGoImages(query: string, maxResults: number): Promise<ImageSearchResult[]> {
  try {
    const pageRes = await fetch(`https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!pageRes.ok) return [];
    const html = await pageRes.text();
    const vqdMatch = html.match(/vqd=["']?([0-9-]+)["']?/i) || html.match(/vqd=([0-9-]+)/i);
    if (!vqdMatch?.[1]) return [];

    const apiUrl = `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(vqdMatch[1])}&f=,,,,,&p=1`;
    const apiRes = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Referer: "https://duckduckgo.com/",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!apiRes.ok) return [];
    const json = (await apiRes.json()) as { results?: Array<Record<string, unknown>> };
    const out: ImageSearchResult[] = [];
    for (const item of json.results || []) {
      const imageUrl = typeof item.image === "string" ? item.image : "";
      const sourceUrl = typeof item.url === "string" ? item.url : "";
      const title = typeof item.title === "string" ? item.title : query;
      const thumbnailUrl = typeof item.thumbnail === "string" ? item.thumbnail : undefined;
      if (!imageUrl.startsWith("https://") || !sourceUrl.startsWith("http")) continue;
      let sourceName = "Web";
      try {
        sourceName = new URL(sourceUrl).hostname.replace(/^www\./, "");
      } catch {}
      out.push({
        title: title.slice(0, 120),
        imageUrl,
        thumbnailUrl,
        sourceUrl,
        sourceName,
        caption: title.slice(0, 160),
      });
      if (out.length >= maxResults) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function searchWikimediaImages(query: string, maxResults: number): Promise<ImageSearchResult[]> {
  try {
    const apiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=${Math.min(maxResults * 2, 12)}` +
      `&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=800&format=json&origin=*`;
    const res = await fetch(apiUrl, {
      headers: { "User-Agent": "AyatrisyaAI/1.0 (https://ayatrisya.web.app)" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      query?: { pages?: Record<string, { title?: string; imageinfo?: Array<Record<string, any>> }> };
    };
    const pages = Object.values(json.query?.pages || {});
    const out: ImageSearchResult[] = [];
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const imageUrl = String(info.thumburl || info.url || "");
      const sourceUrl = String(info.descriptionurl || info.url || "");
      if (!imageUrl.startsWith("https://") || /\.(ogv|webm|mp4|pdf|djvu)$/i.test(imageUrl)) continue;
      const rawTitle = String(page.title || query).replace(/^File:/i, "").replace(/\.[^.]+$/, "").replace(/_/g, " ");
      const rawDesc = String(info.extmetadata?.ImageDescription?.value || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      out.push({
        title: rawTitle.slice(0, 120),
        imageUrl,
        thumbnailUrl: String(info.thumburl || imageUrl),
        sourceUrl: sourceUrl || imageUrl,
        sourceName: "Wikimedia Commons",
        caption: (rawDesc || rawTitle).slice(0, 160),
      });
      if (out.length >= maxResults) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Retrieves genuine, attributable reference images from the internet (never AI-generated).
 */
export async function searchImages(query: string, maxResults = 4): Promise<ImageSearchResult[]> {
  const cleanQuery = normalizeImageLookupQuery(query);
  if (!cleanQuery) return [];

  const cached = imageCache.get(cleanQuery.toLowerCase());
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results.slice(0, maxResults);
  }

  let results = await searchDuckDuckGoImages(cleanQuery, maxResults);
  if (results.length < 2) {
    const wikiResults = await searchWikimediaImages(cleanQuery, maxResults - results.length);
    const seen = new Set(results.map((r) => r.imageUrl));
    for (const w of wikiResults) {
      if (!seen.has(w.imageUrl)) {
        results.push(w);
        seen.add(w.imageUrl);
      }
    }
  }

  results = results.slice(0, maxResults);
  if (results.length > 0) {
    imageCache.set(cleanQuery.toLowerCase(), {
      expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
      results,
    });
  }
  return results;
}

export function shouldSearchImages(query: string): boolean {
  const lower = query.toLowerCase().trim();
  if (!lower) return false;

  // Never trigger image search for explicit image creation/drawing/generation requests
  if (/^\/(image|img)\s+/i.test(lower)) return false;
  if (/^(?:please\s+)?(?:generate|create|render|draw|paint|sketch)\s+(?:an?\s+)?(?:image|photo|picture|illustration|painting|drawing)\b/i.test(lower)) {
    return false;
  }

  // Explicit visual lookup / reference requests
  if (/\b(show\s+me\s+(?:real\s+|actual\s+)?(?:pictures?|images?|photos?|screenshots?|examples?)|find\s+(?:reference\s+)?(?:images?|pictures?|photos?)|reference\s+images?|real\s+pictures?|interface\s+screenshot|3d\s+model\s+references?)\b/i.test(lower)) {
    return true;
  }

  // Visual explanations, comparisons, architecture, vehicles, engines
  if (/\b(compare\s+.+\s+(?:and|vs\.?)\s+.+|how\s+(?:a|an|does)\s+.+\s+works?|blender|freecad|architecture|car\s+engine)\b/i.test(lower)) {
    return true;
  }

  return false;
}

export function shouldSearchInternet(query: string): boolean {
  const lower = query.toLowerCase().trim();
  if (!lower) return false;

  if (shouldSearchImages(lower)) return true;

  if (/\b(search(ing|ed)?|google|browse|lookup|look\s*up|find)\s+(the\s+)?(web|internet|online)\b/i.test(lower)) return true;
  if (/\b(search\s+(for|in\s+web|online|internet|google)|google\s+for)\b/i.test(lower)) return true;
  if (/\b(latest\s+(news|update|release|information|event|price|development)|breaking\s+news|today('?s)?\s+(news|headline|weather|stock|score))\b/i.test(lower)) return true;
  if (/\b(current\s+(price|status|weather|stock|events?)|who\s+won|stock\s+price\s+of|weather\s+in)\b/i.test(lower)) return true;
  if (/\b(what('?s)?\s+happening\s+with|what\s+happened\s+to|what('?s)?\s+the\s+latest)\b/i.test(lower)) return true;
  if (/\b(compare\s+.+\s+(?:and|vs\.?)\s+.+|official\s+documentation|blender|freecad)\b/i.test(lower)) return true;

  const searchTriggers = [
    "search the web",
    "search internet",
    "search the internet",
    "search for",
    "search in web",
    "google for",
    "latest news",
    "recent news",
    "what is happening",
    "current price",
    "today's",
    "who won",
    "weather today",
    "latest release",
    "current date",
    "what happened to",
    "ametesx",
  ];
  return searchTriggers.some((t) => lower.includes(t));
}

export function formatVisualGalleryBlock(images: ImageSearchResult[]): string {
  if (!images.length) return "";
  const payload = JSON.stringify({
    version: "1.0",
    type: "visual_gallery",
    images,
  });
  return `\n\n\`\`\`visual-gallery\n${payload}\n\`\`\`\n`;
}

/**
 * Formats clean, markdown-compliant source references to append at the end of responses.
 */
export function formatSourcesSection(sources: SearchResult[]): string {
  if (!sources.length) return "";
  const lines = sources.map((s, i) => {
    let hostname = "";
    try {
      hostname = new URL(s.link).hostname.replace(/^www\./, "");
    } catch {
      hostname = s.link;
    }
    const cleanSnippet = s.snippet.slice(0, 150).trim();
    return `${i + 1}. [**${s.title}**](${s.link}) - *${hostname}*${cleanSnippet ? ` · "${cleanSnippet}"` : ""}`;
  });

  return `\n\n---\n### 🌐 Sources & References\n${lines.join("\n")}`;
}
