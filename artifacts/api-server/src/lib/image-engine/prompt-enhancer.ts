/**
 * Ayatrisya Neural Vision — Backend Prompt Enhancement Engine
 * Automatically transforms raw user prompts into rich, high-fidelity descriptive prompts
 * with photographic realism, optical lens physics, and volumetric lighting.
 * 
 * Copyright (c) AMETESX. All rights reserved.
 */

export interface PromptEnrichmentOptions {
  style?: string;
  aspectRatio?: string;
}

export function enrichImagePrompt(rawPrompt: string, options?: PromptEnrichmentOptions | string): string {
  const prompt = (rawPrompt || "").trim();
  if (!prompt) return prompt;

  const style = typeof options === "string" ? options : options?.style;
  const aspectRatio = typeof options === "object" ? options?.aspectRatio : undefined;

  // If already descriptive (> 18 words) or already directed, preserve user's exact intent without keyword stuffing
  if (prompt.split(/\s+/).length > 18) {
    return prompt;
  }

  // Subject categorization
  const isNonPhoto = /\b(logo|icon|illustration|drawing|sketch|cartoon|anime|manga|3d|pixel art|watercolor|oil painting|vector|diagram|infographic|ui|mockup)\b/i.test(prompt);
  const isPortrait = /\b(woman|man|girl|boy|person|portrait|face|model|astronaut|warrior|samurai|knight|pilot|wizard|cyborg|queen|king)\b/i.test(prompt);
  const isAnimal = /\b(cat|dog|cow|bull|calf|goat|sheep|pig|chicken|tiger|lion|dragon|wolf|fox|horse|bird|eagle|kitten|puppy|bear|panther|cheetah|leopard|owl|falcon|stag|deer|elephant)\b/i.test(prompt);
  const isVehicle = /\b(car|supercar|hypercar|spaceship|motorcycle|plane|ship|cyberpunk car|jet|mecha|rover|yacht)\b/i.test(prompt);
  const isLandscape = /\b(mountain|forest|ocean|beach|lake|desert|waterfall|sunset|sunrise|canyon|galaxy|nebula|glacier|aurora|fjord|meadow|pasture)\b/i.test(prompt);
  const isArchitecture = /\b(house|villa|skyscraper|museum|temple|cathedral|ruins|bridge|monument|penthouse|palace|pavilion|building)\b/i.test(prompt);
  const isCityscape = /\b(city|cyberpunk|tokyo|street|skyline|futuristic city|village|alley|metropolis|bazaar)\b/i.test(prompt);
  const isFood = /\b(coffee|burger|cake|ramen|pizza|sushi|cocktail|dessert|tea|pasta|fruit|steak|dish)\b/i.test(prompt);
  const isMacro = /\b(flower|petal|insect|butterfly|drop|droplet|crystal|gem|jewelry|watch|snowflake)\b/i.test(prompt);

  // Style-specific override
  if (style === "anime" || style === "manga") {
    return `${prompt}, clean Japanese anime illustration, expressive lighting, crisp line art, balanced color harmony`;
  }
  if (style === "3d-animated") {
    return `${prompt}, polished 3D animated feature render, soft global illumination, clean tactile materials`;
  }
  if (style === "digital-painting" || style === "concept-art") {
    return `${prompt}, expressive digital concept art, harmonious lighting, atmospheric depth`;
  }
  if (style === "cyberpunk") {
    return `${prompt}, atmospheric neon cyberpunk scene, rain reflections, moody cinematic lighting`;
  }
  if (style === "dark-fantasy") {
    return `${prompt}, dramatic dark fantasy painting, rich chiaroscuro lighting, weathered textures`;
  }
  if (style === "vintage-film") {
    return `${prompt}, vintage 35mm analog film photograph, warm natural tones, subtle grain`;
  }
  if (isNonPhoto) {
    return `${prompt}, clean cohesive composition, crisp detail, balanced lighting`;
  }

  let subjectEnhancement = "";
  if (isPortrait) {
    subjectEnhancement = "natural lifelike portrait, expressive eyes, soft daylight, authentic background depth";
  } else if (isAnimal) {
    subjectEnhancement = "natural wildlife or outdoor photograph, warm daylight, crisp coat and facial detail, soft background depth";
  } else if (isVehicle) {
    subjectEnhancement = "crisp automotive photograph on a scenic road at golden hour, realistic reflections";
  } else if (isArchitecture) {
    subjectEnhancement = "clean architectural photograph, balanced daylight, crisp geometry and authentic materials";
  } else if (isCityscape) {
    subjectEnhancement = "vivid urban photograph, natural ambient light, authentic street-level detail";
  } else if (isLandscape) {
    subjectEnhancement = "sweeping natural landscape photograph, warm sunlight, layered atmospheric depth";
  } else if (isFood) {
    subjectEnhancement = "appetizing natural food photograph, soft window light, crisp textures, shallow depth of field";
  } else if (isMacro) {
    subjectEnhancement = "sharp close-up macro photograph, fine surface texture, soft background blur";
  } else {
    subjectEnhancement = "natural, cohesive scene, balanced daylight, sharp detail and realistic textures";
  }

  let aspectHint = "";
  if (aspectRatio === "16:9") {
    aspectHint = ", wide 16:9 framing";
  } else if (aspectRatio === "9:16") {
    aspectHint = ", vertical 9:16 framing";
  }

  return `${prompt}, ${subjectEnhancement}${aspectHint}`;
}

export const DEFAULT_NEGATIVE_PROMPT =
  "blurry, deformed, bad anatomy, bad hands, missing fingers, extra fingers, mutated limbs, poorly drawn face, disfigured, distorted, plastic skin, doll-like, low quality, worst quality, jpeg artifacts, watermark, signature, username, cropped, out of frame";
