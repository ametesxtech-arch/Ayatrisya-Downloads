import React, { useState } from 'react';
import { ExternalLink, Image as ImageIcon, LayoutGrid, Maximize2, Columns, X } from 'lucide-react';
import { isSafeUrl } from '../markdown/markdown-normalizer';

export interface VisualReferenceItem {
  title: string;
  imageUrl: string;
  thumbnailUrl?: string;
  sourceUrl: string;
  sourceName: string;
  caption?: string;
}

function VisualReferenceCard({
  item,
  carouselMode,
  onExpand,
}: {
  item: VisualReferenceItem;
  carouselMode: boolean;
  onExpand: (item: VisualReferenceItem) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);

  const safeImg = isSafeUrl(item.thumbnailUrl || item.imageUrl)
    ? item.thumbnailUrl || item.imageUrl
    : null;
  const safeSource = isSafeUrl(item.sourceUrl) ? item.sourceUrl : '#';

  if (!safeImg && broken) return null;

  return (
    <div
      className={`group flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#141720] transition hover:border-violet-400/35 ${
        carouselMode ? 'w-64 shrink-0 snap-start' : 'w-full'
      }`}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-black/40">
        {!loaded && !broken && (
          <div className="absolute inset-0 animate-pulse bg-white/[0.06]" />
        )}
        {!broken && safeImg ? (
          <>
            <img
              src={safeImg}
              alt={item.caption || item.title}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoaded(true)}
              onError={() => setBroken(true)}
              onClick={() => onExpand(item)}
              className={`h-full w-full cursor-pointer object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
                loaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
            <button
              type="button"
              onClick={() => onExpand(item)}
              aria-label={`Expand ${item.title}`}
              className="absolute right-2 top-2 rounded-lg bg-black/65 p-1.5 text-slate-200 opacity-0 backdrop-blur-xs transition group-hover:opacity-100 hover:bg-black/85 cursor-pointer"
            >
              <Maximize2 size={13} />
            </button>
          </>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-3 text-center text-slate-400">
            <ImageIcon size={20} className="text-slate-500" />
            <span className="line-clamp-2 text-[11px]">{item.title}</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <p className="line-clamp-2 text-xs font-medium leading-snug text-slate-200">
          {item.caption || item.title}
        </p>
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="truncate rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-slate-300">
            {item.sourceName}
          </span>
          <a
            href={safeSource}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 text-violet-300 hover:text-violet-200 hover:underline"
          >
            <span>Source</span>
            <ExternalLink size={11} />
          </a>
        </div>
      </div>
    </div>
  );
}

export function VisualGalleryRenderer({ images }: { images: VisualReferenceItem[] }) {
  const [carouselMode, setCarouselMode] = useState(false);
  const [expanded, setExpanded] = useState<VisualReferenceItem | null>(null);

  if (!images || images.length === 0) return null;

  return (
    <div
      className="my-3 rounded-2xl border border-white/10 bg-[#101219] p-3"
      data-testid="visual-gallery"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
          <ImageIcon size={14} className="text-violet-400" />
          <span>Visual References</span>
          <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[10px] text-slate-300">
            {images.length}
          </span>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-0.5">
          <button
            type="button"
            onClick={() => setCarouselMode(false)}
            aria-label="Grid view"
            className={`rounded p-1 cursor-pointer ${
              !carouselMode ? 'bg-violet-600/30 text-violet-200' : 'text-slate-400 hover:text-white'
            }`}
          >
            <LayoutGrid size={13} />
          </button>
          <button
            type="button"
            onClick={() => setCarouselMode(true)}
            aria-label="Carousel view"
            className={`rounded p-1 cursor-pointer ${
              carouselMode ? 'bg-violet-600/30 text-violet-200' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Columns size={13} />
          </button>
        </div>
      </div>

      {carouselMode ? (
        <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
          {images.map((item, idx) => (
            <VisualReferenceCard
              key={`${item.imageUrl}-${idx}`}
              item={item}
              carouselMode
              onExpand={setExpanded}
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-2">
          {images.map((item, idx) => (
            <VisualReferenceCard
              key={`${item.imageUrl}-${idx}`}
              item={item}
              carouselMode={false}
              onExpand={setExpanded}
            />
          ))}
        </div>
      )}

      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={() => setExpanded(null)}
        >
          <div
            className="relative flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#12141c] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <div className="min-w-0 pr-3">
                <h3 className="truncate text-sm font-semibold text-white">{expanded.title}</h3>
                <p className="text-[11px] text-slate-400">{expanded.sourceName}</p>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(null)}
                aria-label="Close image preview"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-black/50 p-3">
              <img
                src={isSafeUrl(expanded.imageUrl) ? expanded.imageUrl : expanded.thumbnailUrl}
                alt={expanded.caption || expanded.title}
                className="max-h-[68vh] max-w-full rounded-lg object-contain"
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-white/10 px-4 py-3 text-xs">
              <p className="line-clamp-2 text-slate-300">{expanded.caption || expanded.title}</p>
              {isSafeUrl(expanded.sourceUrl) && (
                <a
                  href={expanded.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 font-medium text-white hover:bg-violet-500"
                >
                  <span>Open Original Source</span>
                  <ExternalLink size={12} />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
