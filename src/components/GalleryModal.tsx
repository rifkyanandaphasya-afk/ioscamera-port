import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Loader2, Play, Sparkles, Trash2, X } from 'lucide-react';
import { AiSceneAnalysis, MediaItem } from '../types/camera';
import { triggerDownload } from '../lib/gallery';

interface GalleryModalProps {
  open: boolean;
  items: MediaItem[];
  initialIndex: number;
  onClose: () => void;
  onDelete: (id: string) => void;
  onReanalyze?: (item: MediaItem) => Promise<AiSceneAnalysis | null>;
}

const TONE_NAMES = ['Standar', 'iOS', 'VIVID'] as const;

export const GalleryModal: React.FC<GalleryModalProps> = ({
  open,
  items,
  initialIndex,
  onClose,
  onDelete,
  onReanalyze,
}) => {
  const [index, setIndex] = useState(initialIndex);
  const [playingLive, setPlayingLive] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);

  useEffect(() => {
    setIndex(Math.max(0, Math.min(initialIndex, items.length - 1)));
    setPlayingLive(false);
  }, [initialIndex, items.length, open]);

  if (!open || items.length === 0) return null;
  const item = items[index] ?? items[0];

  const handlePrev = () => {
    setPlayingLive(false);
    setIndex((i) => (i > 0 ? i - 1 : items.length - 1));
  };

  const handleNext = () => {
    setPlayingLive(false);
    setIndex((i) => (i < items.length - 1 ? i + 1 : 0));
  };

  const handleRunAi = async () => {
    if (!onReanalyze || item.kind === 'video' || analyzing) return;
    setAnalyzing(true);
    try {
      await onReanalyze(item);
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label="Galeri"
    >
      {/* Liquid Glass Top Bar */}
      <div className="cam-scrim-top flex h-[62px] shrink-0 items-center justify-between px-3 border-b border-white/10">
        <button
          type="button"
          onClick={onClose}
          className="cam-glass flex h-11 w-11 items-center justify-center rounded-full cursor-pointer"
          aria-label="Tutup galeri"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="min-w-0 px-2 text-center">
          <div className="truncate text-[13px] font-semibold">{item.name}</div>
          <div className="text-[11px] text-white/60 tabular-nums">
            {index + 1} / {items.length}
            {item.meta ? ` · ${item.meta}` : ''}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {item.kind !== 'video' && onReanalyze && (
            <button
              type="button"
              onClick={() => void handleRunAi()}
              disabled={analyzing}
              className="cam-glass flex h-11 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold text-[#FFD60A] cursor-pointer disabled:opacity-60"
              aria-label="Analisis Gemini AI"
            >
              {analyzing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">AI</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => triggerDownload(item)}
            className="cam-glass flex h-11 w-11 items-center justify-center rounded-full cursor-pointer"
            aria-label="Unduh"
          >
            <Download className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => {
              onDelete(item.id);
              if (items.length <= 1) onClose();
            }}
            className="cam-glass flex h-11 w-11 items-center justify-center rounded-full text-[#FF3B30] cursor-pointer"
            aria-label="Hapus"
          >
            <Trash2 className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main Media Stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-3">
        {item.kind === 'video' ? (
          <video
            key={item.url}
            src={item.url}
            controls
            autoPlay
            playsInline
            className="max-h-full max-w-full rounded-2xl object-contain"
          />
        ) : playingLive && item.liveVideoUrl ? (
          <video
            key={item.liveVideoUrl}
            src={item.liveVideoUrl}
            autoPlay
            playsInline
            onEnded={() => setPlayingLive(false)}
            className="max-h-full max-w-full rounded-2xl object-contain"
          />
        ) : (
          <img
            src={item.url}
            alt={item.name}
            className="max-h-full max-w-full rounded-2xl object-contain"
          />
        )}

        {item.kind === 'live' && item.liveVideoUrl && (
          <button
            type="button"
            onClick={() => setPlayingLive((p) => !p)}
            className="cam-glass-active absolute top-4 left-4 flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-bold text-[#FFD60A] cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {playingLive ? 'Berhenti' : 'LIVE'}
          </button>
        )}

        {/* Gemini AI Analysis Card */}
        {item.aiAnalysis && (
          <div className="cam-panel absolute bottom-4 left-4 right-4 mx-auto max-w-lg px-4 py-3 text-left">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <span className="font-bold text-[#FFD60A]">
                {item.aiAnalysis.scene} · {item.aiAnalysis.lighting}
              </span>
              <span className="font-mono text-[11px] text-white/65 tabular-nums">
                Tone {TONE_NAMES[item.aiAnalysis.recommendedTone]} · EV{' '}
                {item.aiAnalysis.exposureAdjust >= 0 ? '+' : ''}
                {item.aiAnalysis.exposureAdjust.toFixed(2)}
              </span>
            </div>
            {item.aiAnalysis.caption && (
              <p className="text-[13px] font-medium text-white">{item.aiAnalysis.caption}</p>
            )}
            <p className="mt-1 text-[12px] text-white/65">{item.aiAnalysis.compositionTip}</p>
          </div>
        )}

        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrev}
              className="cam-glass absolute left-3 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full text-white cursor-pointer"
              aria-label="Sebelumnya"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              className="cam-glass absolute right-3 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full text-white cursor-pointer"
              aria-label="Berikutnya"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}
      </div>

      {/* Thumbnail Strip */}
      {items.length > 1 && (
        <div className="flex shrink-0 items-center justify-center gap-2 overflow-x-auto border-t border-white/10 px-4 py-3">
          {items.map((it, i) => (
            <button
              key={it.id}
              type="button"
              onClick={() => {
                setPlayingLive(false);
                setIndex(i);
              }}
              className={`h-12 w-12 shrink-0 overflow-hidden rounded-xl border-2 transition-all cursor-pointer ${
                i === index
                  ? 'border-[#FFD60A] scale-105'
                  : 'border-white/15 opacity-60 hover:opacity-100'
              }`}
            >
              <img src={it.thumbUrl} alt={it.name} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
