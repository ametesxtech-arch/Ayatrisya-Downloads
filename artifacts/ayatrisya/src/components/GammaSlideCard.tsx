import type { Slide } from '@/lib/pptx-export';
import type { PresentationTemplate } from '@/lib/presentation-templates';

interface GammaSlideCardProps {
  slide: Slide;
  index: number;
  total: number;
  template: PresentationTemplate;
  compact?: boolean;
  onClick?: () => void;
  active?: boolean;
}

function splitBullets(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.replace(/^[•\-*]\s*/, '').trim())
    .filter(Boolean);
}

export function GammaSlideCard({
  slide,
  index,
  total,
  template,
  compact = false,
  onClick,
  active = false,
}: GammaSlideCardProps) {
  const bullets = splitBullets(slide.body);
  const bgSize =
    template.pattern === 'grid'
      ? '32px 32px, 32px 32px, cover'
      : template.pattern === 'dots'
      ? '20px 20px, cover'
      : 'cover';

  const cardSurfaceStyle = {
    background: `#${template.cardBgHex}`,
    borderColor: `#${template.cardBorderHex}`,
    color: `#${template.bodyHex}`,
  };

  const renderHeader = () => (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="h-6 w-1.5 rounded-full shrink-0"
          style={{ background: `#${template.accentHex}` }}
        />
        <div className="min-w-0">
          {slide.category && (
            <span
              className="block text-[10px] font-bold uppercase tracking-widest mb-0.5"
              style={{ color: `#${template.accentHex}` }}
            >
              {slide.category}
            </span>
          )}
          <h3
            className="text-lg sm:text-2xl font-extrabold tracking-tight leading-tight"
            style={{ color: `#${template.titleHex}` }}
          >
            {slide.title}
          </h3>
        </div>
      </div>
      <span
        className="shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-mono font-semibold"
        style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
      >
        {String(index + 1).padStart(2, '0')}
      </span>
    </div>
  );

  return (
    <div
      onClick={onClick}
      aria-label={`Slide ${index + 1}: ${slide.title}`}
      className={`relative aspect-video w-full rounded-2xl border overflow-hidden shadow-2xl flex flex-col justify-between transition-all ${
        compact ? 'p-4 sm:p-6' : 'p-6 sm:p-10'
      } ${onClick ? 'cursor-pointer hover:scale-[1.005]' : ''} ${
        active ? 'ring-2 ring-violet-400' : ''
      }`}
      style={{
        background: template.bgGradient,
        backgroundSize: bgSize,
        borderColor: `#${template.cardBorderHex}`,
        color: `#${template.titleHex}`,
        fontFamily: template.fontFamily,
      }}
    >
      {/* Top subtle accent bar */}
      <div
        className="absolute inset-x-0 top-0 h-1"
        style={{ background: `linear-gradient(90deg, #${template.accentHex}, transparent)` }}
      />

      {/* Slide Content Body */}
      <div className="flex-1 flex flex-col justify-center min-h-0">
        {slide.layout === 'title' ? (
          <div className="flex h-full items-center gap-6">
            <div className="flex flex-1 flex-col justify-center">
              <span
                className="inline-block w-fit rounded-full px-3 py-1 text-[10px] font-bold tracking-widest uppercase mb-3"
                style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
              >
                {slide.category || 'AYATRISYA PRESENTATION'}
              </span>
              <h2
                className="display font-extrabold text-2xl sm:text-4xl md:text-5xl tracking-tight leading-[1.08]"
                style={{ color: `#${template.titleHex}` }}
              >
                {slide.title}
              </h2>
              {(slide.body || slide.subtitle) && (
                <p
                  className="mt-4 text-sm sm:text-base leading-relaxed max-w-xl opacity-90"
                  style={{ color: `#${template.bodyHex}` }}
                >
                  {slide.body || slide.subtitle}
                </p>
              )}
            </div>
            {slide.imageUrl && (
              <div className="hidden sm:block w-[44%] h-[78%] shrink-0">
                <img
                  src={slide.imageUrl}
                  alt={slide.imageCaption || slide.title}
                  className="w-full h-full object-cover rounded-xl border shadow-xl"
                  style={{ borderColor: `#${template.cardBorderHex}` }}
                />
              </div>
            )}
          </div>
        ) : slide.layout === 'section-header' ? (
          <div className="flex h-full flex-col justify-center items-center text-center px-4">
            <span
              className="rounded-full px-3 py-1 text-[10px] uppercase tracking-widest font-bold mb-3"
              style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
            >
              {slide.category || `PART ${String(index + 1).padStart(2, '0')}`}
            </span>
            <h2
              className="display font-extrabold text-2xl sm:text-4xl tracking-tight max-w-2xl"
              style={{ color: `#${template.titleHex}` }}
            >
              {slide.title}
            </h2>
            {slide.body && (
              <p className="mt-3 text-sm sm:text-base opacity-80 max-w-xl" style={{ color: `#${template.bodyHex}` }}>
                {slide.body}
              </p>
            )}
          </div>
        ) : slide.layout === 'image-focus' ? (
          <div className="flex h-full flex-col">
            {renderHeader()}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 flex-1 items-center min-h-0">
              <div className="sm:col-span-6 flex flex-col gap-2.5">
                {(bullets.length > 0 ? bullets : [slide.body]).slice(0, 4).map((pt, i) => (
                  <div
                    key={i}
                    className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2.5"
                    style={cardSurfaceStyle}
                  >
                    <span
                      className="mt-1 size-1.5 rounded-full shrink-0"
                      style={{ background: `#${template.accentHex}` }}
                    />
                    <span>{pt}</span>
                  </div>
                ))}
              </div>
              <div className="sm:col-span-6 h-full max-h-60">
                {slide.imageUrl ? (
                  <img
                    src={slide.imageUrl}
                    alt={slide.imageCaption || slide.title}
                    className="w-full h-full object-cover rounded-xl border shadow-lg"
                    style={{ borderColor: `#${template.cardBorderHex}` }}
                  />
                ) : (
                  <div
                    className="w-full h-full rounded-xl border flex items-center justify-center text-xs opacity-60"
                    style={cardSurfaceStyle}
                  >
                    Visual Focus Area
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : slide.layout === 'metrics' ? (
          <div className="flex h-full flex-col justify-center">
            {renderHeader()}
            <div className={`grid gap-3 ${slide.imageUrl ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
              {(slide.metrics && slide.metrics.length > 0
                ? slide.metrics
                : [
                    { value: '3.4x', label: 'Efficiency Gain', trend: '+42%' },
                    { value: '99.4%', label: 'Reliability', trend: 'Verified' },
                    { value: '24/7', label: 'Coverage', trend: 'Global' },
                  ]
              )
                .slice(0, 3)
                .map((m, i) => (
                  <div
                    key={i}
                    className="rounded-xl border p-4 flex flex-col justify-between shadow-sm"
                    style={cardSurfaceStyle}
                  >
                    <div
                      className="text-2xl sm:text-3xl font-extrabold tracking-tight"
                      style={{ color: `#${template.accentHex}` }}
                    >
                      {m.value}
                    </div>
                    <div className="mt-2 text-xs font-semibold" style={{ color: `#${template.titleHex}` }}>
                      {m.label}
                    </div>
                    {m.trend && (
                      <span
                        className="mt-2 inline-block w-fit rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                      >
                        {m.trend}
                      </span>
                    )}
                  </div>
                ))}
              {slide.imageUrl && (
                <div className="rounded-xl overflow-hidden border" style={{ borderColor: `#${template.cardBorderHex}` }}>
                  <img src={slide.imageUrl} alt={slide.title} className="w-full h-full min-h-28 max-h-44 object-cover" />
                </div>
              )}
            </div>
          </div>
        ) : slide.layout === 'two-column' || slide.layout === 'comparison' ? (
          <div className="flex h-full flex-col justify-center">
            {renderHeader()}
            <div className={`grid gap-3 ${slide.imageUrl ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
              <div className="rounded-xl border p-4 text-xs shadow-sm" style={cardSurfaceStyle}>
                <div
                  className="mb-2 inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase"
                  style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                >
                  {slide.columns?.leftTitle || (slide.layout === 'comparison' ? 'Approach A' : 'Key Perspective')}
                </div>
                <p className="leading-relaxed whitespace-pre-line">
                  {slide.columns?.leftBody || bullets.slice(0, Math.ceil(bullets.length / 2)).join('\n') || slide.body}
                </p>
              </div>
              <div className="rounded-xl border p-4 text-xs shadow-sm" style={cardSurfaceStyle}>
                <div
                  className="mb-2 inline-block rounded-md px-2 py-0.5 text-[10px] font-bold uppercase"
                  style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                >
                  {slide.columns?.rightTitle || (slide.layout === 'comparison' ? 'Approach B' : 'Impact & Outcome')}
                </div>
                <p className="leading-relaxed whitespace-pre-line">
                  {slide.columns?.rightBody || bullets.slice(Math.ceil(bullets.length / 2)).join('\n') || ''}
                </p>
              </div>
              {slide.imageUrl && (
                <div className="rounded-xl overflow-hidden border" style={{ borderColor: `#${template.cardBorderHex}` }}>
                  <img src={slide.imageUrl} alt={slide.title} className="w-full h-full min-h-28 max-h-48 object-cover" />
                </div>
              )}
            </div>
          </div>
        ) : slide.layout === 'timeline' || slide.layout === 'process' ? (
          <div className="flex h-full flex-col justify-center">
            {renderHeader()}
            <div className={`grid gap-3 ${slide.imageUrl ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
              {(slide.timeline && slide.timeline.length > 0
                ? slide.timeline
                : bullets.slice(0, 3).map((b, i) => ({
                    step: `0${i + 1}`,
                    title: b.split(':')[0] || `Stage ${i + 1}`,
                    description: b.includes(':') ? b.split(':').slice(1).join(':').trim() : b,
                  }))
              )
                .slice(0, 3)
                .map((s, i) => (
                  <div
                    key={i}
                    className="rounded-xl border p-4 text-xs relative shadow-sm"
                    style={cardSurfaceStyle}
                  >
                    <span
                      className="inline-flex items-center justify-center rounded-lg px-2 py-0.5 font-mono text-[10px] font-bold mb-2"
                      style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                    >
                      {s.step || `0${i + 1}`}
                    </span>
                    <h4 className="font-bold text-sm mb-1" style={{ color: `#${template.titleHex}` }}>
                      {s.title}
                    </h4>
                    <p className="opacity-80 leading-relaxed text-[11px]">{s.description}</p>
                  </div>
                ))}
              {slide.imageUrl && (
                <div className="rounded-xl overflow-hidden border" style={{ borderColor: `#${template.cardBorderHex}` }}>
                  <img src={slide.imageUrl} alt={slide.title} className="w-full h-full min-h-28 max-h-44 object-cover" />
                </div>
              )}
            </div>
          </div>
        ) : slide.layout === 'table' && slide.table && slide.table.headers.length > 0 ? (
          <div className="flex h-full flex-col justify-center">
            {renderHeader()}
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: `#${template.cardBorderHex}` }}>
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}>
                    {slide.table.headers.map((h, i) => (
                      <th key={i} className="px-3 py-2 font-bold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {slide.table.rows.slice(0, 5).map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="border-t"
                      style={{
                        borderColor: `#${template.cardBorderHex}`,
                        background: rIdx % 2 === 0 ? `#${template.cardBgHex}` : 'transparent',
                        color: `#${template.bodyHex}`,
                      }}
                    >
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3 py-2">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col justify-center">
            {renderHeader()}
            {slide.imageUrl ? (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 flex-1 items-center min-h-0">
                <div className="sm:col-span-7 flex flex-col gap-2.5">
                  {(bullets.length > 0 ? bullets : [slide.body]).slice(0, 4).map((l, i) => (
                    <div
                      key={i}
                      className="rounded-xl border px-4 py-3 text-xs shadow-sm flex items-start gap-3"
                      style={cardSurfaceStyle}
                    >
                      <span
                        className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md font-mono text-[10px] font-bold"
                        style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                      >
                        {i + 1}
                      </span>
                      <p className="leading-relaxed font-medium">{l}</p>
                    </div>
                  ))}
                </div>
                <div className="sm:col-span-5 h-full max-h-60">
                  <img
                    src={slide.imageUrl}
                    alt={slide.imageCaption || slide.title}
                    className="w-full h-full object-cover rounded-xl border shadow-lg"
                    style={{ borderColor: `#${template.cardBorderHex}` }}
                  />
                </div>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3">
                {(bullets.length > 0 ? bullets : [slide.body]).slice(0, 3).map((l, i) => (
                  <div
                    key={i}
                    className="rounded-xl border p-4 text-xs shadow-sm flex flex-col justify-between"
                    style={cardSurfaceStyle}
                  >
                    <div>
                      <span
                        className="inline-flex size-5 items-center justify-center rounded-md font-mono text-[10px] font-bold mb-2"
                        style={{ background: `#${template.badgeBgHex}`, color: `#${template.badgeTextHex}` }}
                      >
                        0{i + 1}
                      </span>
                      <p className="leading-relaxed font-medium">{l}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer with Inline Source */}
      <div
        className="mt-4 pt-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-[10px] opacity-80"
        style={{ borderColor: `#${template.cardBorderHex}`, color: `#${template.bodyHex}` }}
      >
        <span className="truncate max-w-[75%]">
          {slide.source ? slide.source : 'Ayatrisya Presentation Engine'}
        </span>
        <span className="font-mono">
          {index + 1} / {total}
        </span>
      </div>
    </div>
  );
}
