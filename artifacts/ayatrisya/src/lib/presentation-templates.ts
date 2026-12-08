export type TemplatePattern =
  | 'mesh'
  | 'grid'
  | 'dots'
  | 'diagonal'
  | 'aurora'
  | 'rings'
  | 'waves'
  | 'spotlight'
  | 'horizon'
  | 'minimal';

export interface PresentationTemplate {
  id: string;
  name: string;
  category:
    | 'Executive'
    | 'Tech & AI'
    | 'Creative & Media'
    | 'Academic & Science'
    | 'Luxury & Automotive'
    | 'Finance & SaaS'
    | 'Nature & Clean'
    | 'Neon & Gaming';
  pattern: TemplatePattern;
  isDark: boolean;
  bgHex: string;
  bgSecondaryHex: string;
  bgGradient: string;
  cardBgHex: string;
  cardBorderHex: string;
  titleHex: string;
  bodyHex: string;
  accentHex: string;
  badgeBgHex: string;
  badgeTextHex: string;
  fontFamily: string;
}

interface ColorFamily {
  name: string;
  category: PresentationTemplate['category'];
  isDark: boolean;
  bgHex: string;
  bgSecondaryHex: string;
  cardBgHex: string;
  cardBorderHex: string;
  titleHex: string;
  bodyHex: string;
  accentHex: string;
  badgeBgHex: string;
  badgeTextHex: string;
  fontFamily: string;
}

const COLOR_FAMILIES: ColorFamily[] = [
  { name: 'Midnight Violet', category: 'Tech & AI', isDark: true, bgHex: '0B0F19', bgSecondaryHex: '1E1B4B', cardBgHex: '161F30', cardBorderHex: '2E3A59', titleHex: 'F8FAFC', bodyHex: 'CBD5E1', accentHex: '8B5CF6', badgeBgHex: '4C1D95', badgeTextHex: 'EDE9FE', fontFamily: 'Segoe UI' },
  { name: 'Alabaster Executive', category: 'Executive', isDark: false, bgHex: 'F8FAFC', bgSecondaryHex: 'E2E8F0', cardBgHex: 'FFFFFF', cardBorderHex: 'CBD5E1', titleHex: '0F172A', bodyHex: '334155', accentHex: '2563EB', badgeBgHex: 'DBEAFE', badgeTextHex: '1E40AF', fontFamily: 'Calibri' },
  { name: 'Emerald Obsidian', category: 'Nature & Clean', isDark: true, bgHex: '041611', bgSecondaryHex: '064E3B', cardBgHex: '0A2920', cardBorderHex: '115E46', titleHex: 'ECFDF5', bodyHex: 'A7F3D0', accentHex: '10B981', badgeBgHex: '065F46', badgeTextHex: 'D1FAE5', fontFamily: 'Segoe UI' },
  { name: 'Cyber Magenta', category: 'Neon & Gaming', isDark: true, bgHex: '0E041A', bgSecondaryHex: '3B0764', cardBgHex: '1C0A33', cardBorderHex: '581C87', titleHex: 'FAF5FF', bodyHex: 'E9D5FF', accentHex: 'E879F9', badgeBgHex: '701A75', badgeTextHex: 'FAE8FF', fontFamily: 'Trebuchet MS' },
  { name: 'Crimson Motorsport', category: 'Luxury & Automotive', isDark: true, bgHex: '12080A', bgSecondaryHex: '450A0A', cardBgHex: '1F0E12', cardBorderHex: '7F1D1D', titleHex: 'FEF2F2', bodyHex: 'FECACA', accentHex: 'EF4444', badgeBgHex: '991B1B', badgeTextHex: 'FEE2E2', fontFamily: 'Segoe UI' },
  { name: 'Champagne Gold', category: 'Luxury & Automotive', isDark: true, bgHex: '11100C', bgSecondaryHex: '422006', cardBgHex: '1E1B13', cardBorderHex: '713F12', titleHex: 'FEFCE8', bodyHex: 'FEF08A', accentHex: 'EAB308', badgeBgHex: '854D0E', badgeTextHex: 'FEF9C3', fontFamily: 'Georgia' },
  { name: 'Arctic Slate', category: 'Finance & SaaS', isDark: false, bgHex: 'F1F5F9', bgSecondaryHex: 'CBD5E1', cardBgHex: 'FFFFFF', cardBorderHex: '94A3B8', titleHex: '0F172A', bodyHex: '475569', accentHex: '0284C7', badgeBgHex: 'E0F2FE', badgeTextHex: '0369A1', fontFamily: 'Arial' },
  { name: 'Deep Ocean', category: 'Academic & Science', isDark: true, bgHex: '061322', bgSecondaryHex: '0C4A6E', cardBgHex: '0B2239', cardBorderHex: '0369A1', titleHex: 'F0F9FF', bodyHex: 'BAE6FD', accentHex: '38BDF8', badgeBgHex: '075985', badgeTextHex: 'E0F2FE', fontFamily: 'Segoe UI' },
  { name: 'Warm Sand', category: 'Creative & Media', isDark: false, bgHex: 'FAF6F0', bgSecondaryHex: 'EDE0D4', cardBgHex: 'FFFFFF', cardBorderHex: 'DDB892', titleHex: '2D241E', bodyHex: '5C4B3E', accentHex: 'C2410C', badgeBgHex: 'FFEDD5', badgeTextHex: '9A3412', fontFamily: 'Georgia' },
  { name: 'Carbon Graphite', category: 'Luxury & Automotive', isDark: true, bgHex: '111216', bgSecondaryHex: '27272A', cardBgHex: '181920', cardBorderHex: '3F3F46', titleHex: 'FAFAFA', bodyHex: 'D4D4D8', accentHex: 'F97316', badgeBgHex: '7C2D12', badgeTextHex: 'FFEDD5', fontFamily: 'Segoe UI' },
  { name: 'Nordic Mint', category: 'Nature & Clean', isDark: false, bgHex: 'F0FDF9', bgSecondaryHex: 'CCFBF1', cardBgHex: 'FFFFFF', cardBorderHex: '99F6E4', titleHex: '134E4A', bodyHex: '115E59', accentHex: '0D9488', badgeBgHex: 'CCFBF1', badgeTextHex: '0F766E', fontFamily: 'Calibri' },
  { name: 'Cobalt Indigo', category: 'Finance & SaaS', isDark: true, bgHex: '090D24', bgSecondaryHex: '1E3A8A', cardBgHex: '121A40', cardBorderHex: '1D4ED8', titleHex: 'EFF6FF', bodyHex: 'BFDBFE', accentHex: '60A5FA', badgeBgHex: '1E40AF', badgeTextHex: 'DBEAFE', fontFamily: 'Segoe UI' },
  { name: 'Sunset Coral', category: 'Creative & Media', isDark: true, bgHex: '1A0B12', bgSecondaryHex: '831843', cardBgHex: '2A111D', cardBorderHex: '9D174D', titleHex: 'FFF1F2', bodyHex: 'FECDD3', accentHex: 'FB7185', badgeBgHex: '9F1239', badgeTextHex: 'FFE4E6', fontFamily: 'Trebuchet MS' },
  { name: 'Ivory Editorial', category: 'Academic & Science', isDark: false, bgHex: 'FFFDF9', bgSecondaryHex: 'F3EFE6', cardBgHex: 'FFFFFF', cardBorderHex: 'D6D3CD', titleHex: '1C1917', bodyHex: '44403C', accentHex: '7C3AED', badgeBgHex: 'EDE9FE', badgeTextHex: '5B21B6', fontFamily: 'Georgia' },
  { name: 'Laser Cyan', category: 'Neon & Gaming', isDark: true, bgHex: '03131A', bgSecondaryHex: '164E63', cardBgHex: '082430', cardBorderHex: '0E7490', titleHex: 'ECFEFF', bodyHex: 'A5F3FC', accentHex: '22D3EE', badgeBgHex: '155E75', badgeTextHex: 'CFFAFE', fontFamily: 'Segoe UI' },
  { name: 'Forest Sage', category: 'Nature & Clean', isDark: true, bgHex: '0C1710', bgSecondaryHex: '14532D', cardBgHex: '14261B', cardBorderHex: '166534', titleHex: 'F0FDF4', bodyHex: 'BBF7D0', accentHex: '4ADE80', badgeBgHex: '166534', badgeTextHex: 'DCFCE7', fontFamily: 'Calibri' },
  { name: 'Royal Plum', category: 'Executive', isDark: true, bgHex: '150A1F', bgSecondaryHex: '4C1D95', cardBgHex: '221233', cardBorderHex: '6D28D9', titleHex: 'F5F3FF', bodyHex: 'DDD6FE', accentHex: 'A78BFA', badgeBgHex: '5B21B6', badgeTextHex: 'EDE9FE', fontFamily: 'Segoe UI' },
  { name: 'Copper Espresso', category: 'Luxury & Automotive', isDark: true, bgHex: '140E0B', bgSecondaryHex: '431407', cardBgHex: '221712', cardBorderHex: '9A3412', titleHex: 'FFF7ED', bodyHex: 'FED7AA', accentHex: 'FB923C', badgeBgHex: '9A3412', badgeTextHex: 'FFEDD5', fontFamily: 'Georgia' },
  { name: 'Pearl Lavender', category: 'Creative & Media', isDark: false, bgHex: 'FAF8FF', bgSecondaryHex: 'EDE9FE', cardBgHex: 'FFFFFF', cardBorderHex: 'DDD6FE', titleHex: '1E1B4B', bodyHex: '4C1D95', accentHex: '7C3AED', badgeBgHex: 'EDE9FE', badgeTextHex: '5B21B6', fontFamily: 'Calibri' },
  { name: 'Steel Monochrome', category: 'Executive', isDark: true, bgHex: '0D0F12', bgSecondaryHex: '1F2937', cardBgHex: '161B22', cardBorderHex: '374151', titleHex: 'F9FAFB', bodyHex: 'D1D5DB', accentHex: '9CA3AF', badgeBgHex: '374151', badgeTextHex: 'F3F4F6', fontFamily: 'Arial' },
  { name: 'Amber Telemetry', category: 'Tech & AI', isDark: true, bgHex: '141006', bgSecondaryHex: '78350F', cardBgHex: '221B0A', cardBorderHex: 'B45309', titleHex: 'FFFBEB', bodyHex: 'FDE68A', accentHex: 'F59E0B', badgeBgHex: '92400E', badgeTextHex: 'FEF3C7', fontFamily: 'Segoe UI' },
  { name: 'Skyline Blue', category: 'Finance & SaaS', isDark: false, bgHex: 'F5F9FF', bgSecondaryHex: 'DBEAFE', cardBgHex: 'FFFFFF', cardBorderHex: 'BFDBFE', titleHex: '0F172A', bodyHex: '334155', accentHex: '1D4ED8', badgeBgHex: 'DBEAFE', badgeTextHex: '1E3A8A', fontFamily: 'Segoe UI' },
  { name: 'Rose Quartz', category: 'Creative & Media', isDark: false, bgHex: 'FFF7F8', bgSecondaryHex: 'FFE4E6', cardBgHex: 'FFFFFF', cardBorderHex: 'FECDD3', titleHex: '4C0519', bodyHex: '881337', accentHex: 'E11D48', badgeBgHex: 'FFE4E6', badgeTextHex: '9F1239', fontFamily: 'Georgia' },
  { name: 'Volcanic Ember', category: 'Neon & Gaming', isDark: true, bgHex: '160705', bgSecondaryHex: '7C2D12', cardBgHex: '270E09', cardBorderHex: 'C2410C', titleHex: 'FFF7ED', bodyHex: 'FDBA74', accentHex: 'F97316', badgeBgHex: '9A3412', badgeTextHex: 'FFEDD5', fontFamily: 'Trebuchet MS' },
  { name: 'Bioinformatics Teal', category: 'Academic & Science', isDark: true, bgHex: '041517', bgSecondaryHex: '134E4A', cardBgHex: '092529', cardBorderHex: '0F766E', titleHex: 'F0FDFA', bodyHex: '99F6E4', accentHex: '2DD4BF', badgeBgHex: '115E59', badgeTextHex: 'CCFBF1', fontFamily: 'Segoe UI' },
  { name: 'Swiss Grid Paper', category: 'Academic & Science', isDark: false, bgHex: 'FAFAFA', bgSecondaryHex: 'E4E4E7', cardBgHex: 'FFFFFF', cardBorderHex: 'D4D4D8', titleHex: '18181B', bodyHex: '3F3F46', accentHex: 'DC2626', badgeBgHex: 'FEE2E2', badgeTextHex: '991B1B', fontFamily: 'Arial' },
  { name: 'Electric Lime', category: 'Neon & Gaming', isDark: true, bgHex: '0A1205', bgSecondaryHex: '365314', cardBgHex: '14210A', cardBorderHex: '4D7C0F', titleHex: 'F7FEE7', bodyHex: 'D9F99D', accentHex: 'A3E635', badgeBgHex: '3F6212', badgeTextHex: 'ECFCCB', fontFamily: 'Trebuchet MS' },
  { name: 'Velvet Sapphire', category: 'Executive', isDark: true, bgHex: '070D1D', bgSecondaryHex: '1E3A8A', cardBgHex: '0E1936', cardBorderHex: '2563EB', titleHex: 'F8FAFC', bodyHex: 'CBD5E1', accentHex: '3B82F6', badgeBgHex: '1D4ED8', badgeTextHex: 'DBEAFE', fontFamily: 'Segoe UI' },
  { name: 'Botanical Olive', category: 'Nature & Clean', isDark: false, bgHex: 'F7F8F3', bgSecondaryHex: 'E7EAE0', cardBgHex: 'FFFFFF', cardBorderHex: 'CBD5C0', titleHex: '1F291A', bodyHex: '43523B', accentHex: '4D7C0F', badgeBgHex: 'ECFCCB', badgeTextHex: '365314', fontFamily: 'Georgia' },
  { name: 'Quantum Obsidian', category: 'Tech & AI', isDark: true, bgHex: '07090E', bgSecondaryHex: '312E81', cardBgHex: '111622', cardBorderHex: '4338CA', titleHex: 'F8FAFC', bodyHex: 'C7D2FE', accentHex: '818CF8', badgeBgHex: '3730A3', badgeTextHex: 'E0E7FF', fontFamily: 'Segoe UI' },
];

const PATTERNS: Array<{ id: TemplatePattern; label: string; buildBg: (c: ColorFamily) => string }> = [
  {
    id: 'mesh',
    label: 'Mesh',
    buildBg: (c) =>
      `radial-gradient(circle at 15% 20%, #${c.bgSecondaryHex} 0%, transparent 55%), radial-gradient(circle at 85% 80%, #${c.accentHex}33 0%, transparent 50%), linear-gradient(135deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}99 100%)`,
  },
  {
    id: 'grid',
    label: 'Blueprint Grid',
    buildBg: (c) =>
      `linear-gradient(to right, #${c.accentHex}18 1px, transparent 1px), linear-gradient(to bottom, #${c.accentHex}18 1px, transparent 1px), linear-gradient(160deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}88 100%)`,
  },
  {
    id: 'dots',
    label: 'Dot Matrix',
    buildBg: (c) =>
      `radial-gradient(#${c.accentHex}28 1.2px, transparent 1.2px), linear-gradient(145deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}99 100%)`,
  },
  {
    id: 'diagonal',
    label: 'Diagonal Stripes',
    buildBg: (c) =>
      `repeating-linear-gradient(135deg, #${c.accentHex}12 0px, #${c.accentHex}12 2px, transparent 2px, transparent 18px), linear-gradient(135deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}aa 100%)`,
  },
  {
    id: 'aurora',
    label: 'Aurora Glow',
    buildBg: (c) =>
      `radial-gradient(ellipse at top right, #${c.accentHex}40 0%, transparent 60%), radial-gradient(ellipse at bottom left, #${c.bgSecondaryHex}cc 0%, transparent 60%), #${c.bgHex}`,
  },
  {
    id: 'rings',
    label: 'Concentric Rings',
    buildBg: (c) =>
      `repeating-radial-gradient(circle at 88% 18%, #${c.accentHex}1a 0px, #${c.accentHex}1a 1px, transparent 1px, transparent 26px), linear-gradient(135deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}99 100%)`,
  },
  {
    id: 'waves',
    label: 'Horizon Waves',
    buildBg: (c) =>
      `radial-gradient(120% 70% at 50% 110%, #${c.accentHex}38 0%, transparent 60%), linear-gradient(180deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}88 100%)`,
  },
  {
    id: 'spotlight',
    label: 'Studio Spotlight',
    buildBg: (c) =>
      `radial-gradient(circle at 50% 0%, #${c.accentHex}33 0%, transparent 65%), #${c.bgHex}`,
  },
  {
    id: 'horizon',
    label: 'Split Horizon',
    buildBg: (c) =>
      `linear-gradient(125deg, #${c.bgHex} 0%, #${c.bgHex} 58%, #${c.bgSecondaryHex} 58.2%, #${c.bgHex} 100%)`,
  },
  {
    id: 'minimal',
    label: 'Clean Solid',
    buildBg: (c) => `linear-gradient(180deg, #${c.bgHex} 0%, #${c.bgSecondaryHex}55 100%)`,
  },
];

// 30 color families × 10 background patterns = 300 distinct templates
export const PRESENTATION_TEMPLATES: PresentationTemplate[] = COLOR_FAMILIES.flatMap((family, fIdx) =>
  PATTERNS.map((pattern, pIdx) => {
    const index = fIdx * PATTERNS.length + pIdx + 1;
    const id = `tpl-${String(index).padStart(3, '0')}`;
    return {
      id,
      name: `${family.name} · ${pattern.label}`,
      category: family.category,
      pattern: pattern.id,
      isDark: family.isDark,
      bgHex: family.bgHex,
      bgSecondaryHex: family.bgSecondaryHex,
      bgGradient: pattern.buildBg(family),
      cardBgHex: family.cardBgHex,
      cardBorderHex: family.cardBorderHex,
      titleHex: family.titleHex,
      bodyHex: family.bodyHex,
      accentHex: family.accentHex,
      badgeBgHex: family.badgeBgHex,
      badgeTextHex: family.badgeTextHex,
      fontFamily: family.fontFamily,
    };
  })
);

export function getPresentationTemplateById(id?: string): PresentationTemplate {
  return PRESENTATION_TEMPLATES.find((t) => t.id === id) || PRESENTATION_TEMPLATES[0];
}
