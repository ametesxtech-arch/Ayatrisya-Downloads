/**
 * Ayatrisya Neural Vision — Advanced Image Prompt Enhancement Engine (v2.5)
 * 
 * Transforms raw user requests into rich, vivid, cinematic, and photorealistic
 * narrative descriptive prompts following modern state-of-the-art diffusion principles
 * (FLUX.1, SDXL, Imagen 3, Midjourney v6).
 * 
 * Key Pillars:
 * 1. Physical Anatomy & Material Realism (subsurface scattering, authentic cloth textures, visible pores, corneal catchlights)
 * 2. Optical Camera Physics (anamorphic widescreen, 85mm f/1.2 portrait bokeh, 24mm tilt-shift architectural clarity)
 * 3. Volumetric Environmental Lighting (Rembrandt key light, golden hour atmospheric haze, chromatic caustics, rim highlights)
 * 4. Compositional Storytelling (rule of thirds, leading lines, organic motion, atmospheric particles)
 * 5. Style-Specific Negative Prompting (eliminates structural deformities, plastic skin, unwanted artifacts)
 */

export interface PromptEnhancementOptions {
  style?: string;
  aspectRatio?: string;
  intensity?: 'natural' | 'cinematic' | 'hyper-detailed';
  keepOriginalIntent?: boolean;
}

export interface EnhancedPromptResult {
  originalPrompt: string;
  enhancedPrompt: string;
  negativePrompt: string;
  detectedSubject: string;
  detectedStyle: string;
  enhancementSummary: string;
}

// Subject detection patterns
const SUBJECT_PATTERNS = [
  { type: 'portrait', regex: /\b(woman|man|girl|boy|person|portrait|face|model|warrior|wizard|astronaut|cyborg|knight|queen|king|elderly|child|samurai|ninja|monk|priest|pilot|scientist)\b/i },
  { type: 'animal', regex: /\b(cat|dog|cow|bull|calf|goat|sheep|pig|chicken|duck|rabbit|monkey|panda|giraffe|zebra|kangaroo|penguin|tiger|lion|wolf|bird|dragon|horse|fox|bear|elephant|eagle|owl|kitten|puppy|fish|whale|creature|monster|phoenix|panther|cheetah|leopard|deer|stag|falcon|hawk|dolphin|shark)\b/i },
  { type: 'vehicle', regex: /\b(car|supercar|hypercar|spaceship|motorcycle|plane|ship|boat|train|cyberpunk car|jet|rover|mech|mecha|submarine|yacht|aircraft)\b/i },
  { type: 'landscape', regex: /\b(mountain|forest|ocean|beach|lake|desert|waterfall|sunset|sunrise|canyon|valley|island|jungle|stars|galaxy|nebula|glacier|aurora|cliffs|fjord)\b/i },
  { type: 'cityscape', regex: /\b(city|cyberpunk|tokyo|street|building|skyline|futuristic city|village|castle|alley|interior|room|cafe|cabin|metropolis|bazaar|market)\b/i },
  { type: 'architecture', regex: /\b(house|villa|skyscraper|museum|temple|cathedral|ruins|bridge|monument|penthouse|palace|pagoda|observatory|pavilion)\b/i },
  { type: 'food', regex: /\b(coffee|burger|cake|ramen|pizza|sushi|cocktail|dessert|tea|pasta|fruit|feast|steak|pastry|bread|wine|soup)\b/i },
  { type: 'macro', regex: /\b(flower|petal|insect|butterfly|drop|droplet|crystal|gem|jewelry|watch|eye|snowflake|leaf)\b/i },
];

// Style-specific aesthetic frameworks
const STYLE_FRAMEWORKS: Record<string, {
  medium: string;
  lighting: string;
  optics: string;
  renderNotes: string;
}> = {
  photorealistic: {
    medium: 'high-end commercial editorial photography, Hasselblad H6D-100c medium format camera with 85mm f/1.2 lens',
    lighting: 'natural directional daylight, gentle softbox fill, warm organic ambient illumination, realistic specular highlights',
    optics: 'crisp edge-to-edge focus on central subject, smooth natural circular bokeh roll-off, authentic depth of field',
    renderNotes: 'ultra-realistic tactile textures, fine skin pores, subsurface scattering, authentic micro-textures, 8k photographic masterwork',
  },
  cinematic: {
    medium: '35mm Panavision anamorphic motion picture still, Kodak Vision3 500T 5219 film stock, master film director color grading',
    lighting: 'dramatic three-point lighting, atmospheric volumetric haze, glowing rim light, deep cinematic contrast with soft shadow roll-off',
    optics: 'anamorphic horizontal lens flare, subtle optical vignetting, cinematic 2.39:1 widescreen framing, shallow focus',
    renderNotes: 'blockbuster Hollywood film production quality, atmospheric depth, cinematic mist and particle dust, evocative storytelling',
  },
  anime: {
    medium: 'modern Japanese theatrical anime illustration, inspired by Makoto Shinkai and Ufotable cinema productions',
    lighting: 'luminous golden hour sunlight, sunbeams piercing through clouds, vibrant glowing highlights and colorful rim light',
    optics: 'painterly wide-angle perspective, dynamic hand-drawn composition, dreamy atmospheric perspective',
    renderNotes: 'clean precise linework, multi-layered cel shading, richly detailed painted backgrounds, ethereal vibrant sky',
  },
  '3d-animated': {
    medium: 'premium 3D animated feature film render, Pixar and DreamWorks studio animation aesthetic, RenderMan illumination',
    lighting: 'warm studio key lighting, soft subsurface scattering through skin and materials, soft ambient occlusion',
    optics: 'expressive character camera framing, clean soft tilt-shift depth of field, friendly dynamic angle',
    renderNotes: 'plush tactile surfaces, glossy lively eye highlights, polished high-budget CGI render, charming storytelling charm',
  },
  'digital-painting': {
    medium: 'masterpiece digital concept art, trending on ArtStation and Behance, layered digital oil and impasto brushwork',
    lighting: 'dramatic chiaroscuro lighting, radiant color temperature contrast between cool shadows and warm highlights',
    optics: 'painterly depth, atmospheric fog, dynamic rule-of-thirds composition, sweeping leading lines',
    renderNotes: 'expressive textured brushwork, rich harmonious color palette, high fantasy concept art detail, award-winning illustration',
  },
  cyberpunk: {
    medium: 'neo-Tokyo sci-fi cinematic render, Unreal Engine 5 with real-time ray-traced reflections',
    lighting: 'vivid neon signage in magenta, cyan, and electric amber reflecting off rain-slicked wet pavement, misty volumetric smog',
    optics: 'wide-angle dynamic street-level perspective, subtle chromatic aberration on bright neon edges',
    renderNotes: 'intricate holographic displays, hyper-detailed futuristic mechanical greebles, gritty atmospheric realism, 8k resolution',
  },
  'dark-fantasy': {
    medium: 'dark fantasy oil masterpiece, inspired by Caravaggio and Frank Frazetta, gothic atmospheric oil painting',
    lighting: 'dramatic candlelight and burning embers, deep velvety shadows, ominous ethereal moonbeams, striking golden highlights',
    optics: 'intense brooding focal depth, powerful cinematic silhouette framing, majestic scale',
    renderNotes: 'intricate weathered armor textures, mystical ambient smoke, dark gothic elegance, museum-grade classical realism',
  },
  'vintage-film': {
    medium: 'vintage 1970s analog film photography, authentic Kodachrome 64 color palette, Leica M3 rangefinder camera',
    lighting: 'warm nostalgic sunlight, hazy afternoon glow, organic lens flares, soft desaturated shadow tones',
    optics: 'classic 50mm f/1.4 prime lens aesthetic, authentic organic film grain, natural optical falloff',
    renderNotes: 'timeless retro atmosphere, tactile analog imperfections, authentic nostalgic warmth, archival magazine quality',
  },
  architectural: {
    medium: 'architectural design photography, Architectural Digest editorial feature, Canon TS-E 24mm f/3.5L II tilt-shift lens',
    lighting: 'sculptural architectural illumination, clean geometric shadows, warm interior ambient lights balanced with blue hour twilight',
    optics: 'perfect vertical perspective lines with zero keystone distortion, expansive wide-angle framing, crisp architectural detail',
    renderNotes: 'tactile raw concrete, brushed black steel, warm Scandinavian oak, immaculate glass reflections, pristine modern luxury',
  },
};

/**
 * Automatically crafts a rich, high-fidelity descriptive prompt
 * using the Ayatrisya Neural Vision prompting engine.
 */
export function enhanceImagePrompt(
  input: string,
  options?: PromptEnhancementOptions
): EnhancedPromptResult {
  const raw = input.trim();
  if (!raw) {
    return {
      originalPrompt: '',
      enhancedPrompt: '',
      negativePrompt: '',
      detectedSubject: 'general',
      detectedStyle: 'photorealistic',
      enhancementSummary: 'Empty prompt provided.',
    };
  }

  // Detect style
  const requestedStyle = (options?.style || 'photorealistic').toLowerCase();
  const styleConfig = STYLE_FRAMEWORKS[requestedStyle] || STYLE_FRAMEWORKS.photorealistic;

  // Detect subject type
  let detectedSubjectType = 'general';
  for (const p of SUBJECT_PATTERNS) {
    if (p.regex.test(raw)) {
      detectedSubjectType = p.type;
      break;
    }
  }

  // If prompt is already detailed (> 20 words), preserve the user's exact creative direction
  const wordCount = raw.split(/\s+/).length;
  if (wordCount > 20) {
    return {
      originalPrompt: raw,
      enhancedPrompt: raw,
      negativePrompt: getNegativePromptForStyle(requestedStyle),
      detectedSubject: detectedSubjectType,
      detectedStyle: requestedStyle,
      enhancementSummary: 'Preserved detailed user prompt with clean composition.',
    };
  }

  // Respect non-photographic styles explicitly requested by the user
  const isNonPhoto = /\b(logo|icon|illustration|drawing|sketch|cartoon|anime|manga|3d|pixel art|watercolor|oil painting|vector|diagram|infographic|ui|mockup)\b/i.test(raw);
  if (isNonPhoto || requestedStyle !== 'photorealistic') {
    const styleNote =
      requestedStyle === 'anime' || requestedStyle === 'manga'
        ? 'clean anime illustration, expressive lighting, crisp linework, balanced color palette'
        : requestedStyle === '3d-animated'
          ? 'polished 3D render, soft global illumination, clean material shading'
          : requestedStyle === 'digital-painting' || requestedStyle === 'concept-art'
            ? 'rich digital illustration, expressive brushwork, harmonious lighting and depth'
            : 'clean, cohesive visual composition with sharp detail and balanced lighting';
    return {
      originalPrompt: raw,
      enhancedPrompt: `${raw}, ${styleNote}`,
      negativePrompt: getNegativePromptForStyle(requestedStyle),
      detectedSubject: detectedSubjectType,
      detectedStyle: requestedStyle,
      enhancementSummary: `Directed ${requestedStyle} composition cleanly.`,
    };
  }

  // Concise, natural-language scene direction (avoids keyword-stuffing artifacts)
  let sceneDirection = '';
  switch (detectedSubjectType) {
    case 'portrait':
      sceneDirection = `A natural, lifelike portrait of ${raw}, expressive eyes, balanced natural daylight, authentic setting with soft background depth`;
      break;
    case 'animal':
      sceneDirection = `A natural, detailed photograph of ${raw} in a fitting outdoor environment, warm natural daylight, sharp coat and facial detail, soft background depth`;
      break;
    case 'vehicle':
      sceneDirection = `A crisp, dynamic photograph of ${raw} on an open scenic road at golden hour, realistic reflections, natural lighting and depth`;
      break;
    case 'landscape':
      sceneDirection = `A sweeping, natural landscape photograph of ${raw}, layered atmospheric depth, warm natural sunlight, rich realistic terrain`;
      break;
    case 'cityscape':
      sceneDirection = `A vivid street-level photograph of ${raw}, natural ambient lighting, authentic architectural detail, balanced depth`;
      break;
    case 'architecture':
      sceneDirection = `A clean architectural photograph of ${raw}, balanced natural daylight, crisp structural geometry and authentic materials`;
      break;
    case 'food':
      sceneDirection = `An appetizing, natural food photograph of ${raw}, warm diffused daylight, crisp fresh textures, shallow depth of field`;
      break;
    case 'macro':
      sceneDirection = `A sharp close-up photograph of ${raw}, delicate surface texture, soft natural lighting, smooth background blur`;
      break;
    default:
      sceneDirection = `A clean, natural, highly detailed depiction of ${raw}, cohesive setting, balanced natural lighting, sharp focus and realistic textures`;
      break;
  }

  const enhancedPrompt = sceneDirection;
  const negativePrompt = getNegativePromptForStyle(requestedStyle);

  return {
    originalPrompt: raw,
    enhancedPrompt,
    negativePrompt,
    detectedSubject: detectedSubjectType,
    detectedStyle: requestedStyle,
    enhancementSummary: `Directed natural ${detectedSubjectType} composition.`,
  };
}

/**
 * Alias for backward compatibility without the external name
 */
export const enhancePromptLikeChatGPT = enhanceImagePrompt;

/**
 * Returns optimized negative prompts to eliminate common generation defects.
 */
export function getNegativePromptForStyle(style?: string): string {
  const baseNegatives = [
    'blurry',
    'deformed',
    'bad anatomy',
    'bad hands',
    'missing fingers',
    'extra fingers',
    'mutated hands',
    'poorly drawn face',
    'disfigured',
    'distorted',
    'extra limbs',
    'cloned face',
    'gross proportions',
    'malformed limbs',
    'missing arms',
    'missing legs',
    'extra arms',
    'extra legs',
    'fused fingers',
    'too many fingers',
    'long neck',
    'low quality',
    'worst quality',
    'jpeg artifacts',
    'signature',
    'watermark',
    'username',
    'cropped',
    'out of frame',
  ];

  if (style === 'photorealistic' || style === 'cinematic' || style === 'architectural') {
    baseNegatives.push('cartoon', 'anime', '3d render', 'illustration', 'doll', 'plastic skin', 'oversaturated');
  } else if (style === 'anime' || style === 'manga') {
    baseNegatives.push('photorealistic', '3d realistic', 'photograph');
  } else if (style === '3d-animated') {
    baseNegatives.push('photorealistic photograph', 'flat 2d sketch', 'ugly wireframe');
  }

  return baseNegatives.join(', ');
}
