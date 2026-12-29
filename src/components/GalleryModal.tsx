import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Play,
  Sparkles,
  Telescope,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { MediaItem } from '../types/camera';
import { DEFAULT_AI_ENHANCE_PROMPT } from '../lib/aiCam';
import { triggerDownload } from '../lib/gallery';

interface GalleryModalProps {
  open: boolean;
  items: MediaItem[];
  initialIndex: number;
  onClose: () => void;
  onDelete: (id: string) => void;
  onEnhanceAi?: (item: MediaItem, prompt: string) => Promise<void>;
  onEnhanceTelephoto?: (item: MediaItem) => Promise<void>;
  onImportPhoto?: (file: File) => Promise<void>;
}

export const GalleryModal: React.FC<GalleryModalProps> = ({
  open,
  items,
  initialIndex,
  onClose,
  onDelete,
  onEnhanceAi,
  onEnhanceTelephoto,
  onImportPhoto,
}) => {
  const [index, setIndex] = useState(initialIndex);
  const [enhancingAi, setEnhancingAi] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState(DEFAULT_AI_ENHANCE_PROMPT);
  const [compareSplit, setCompareSplit] = useState(50);
  const [showCompare, setShowCompare] = useState(true);
  const [playingLive, setPlayingLive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setIndex(Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1))));
    setCompareSplit(50);
    setShowCompare(true);
    setPlayingLive(false);
    setAiPromptOpen(false);
  }, [initialIndex, items.length, open]);

  if (!open) return null;

  const item = items[index] ?? items[0] ?? null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportPhoto) return;
    await onImportPhoto(file);
    setIndex(0);
  };

  const handlePrev = () => {
    setPlayingLive(false);
    setIndex((i) => (i > 0 ? i - 1 : items.length - 1));
  };

  const handleNext = () => {
    setPlayingLive(false);
    setIndex((i) => (i < items.length - 1 ? i + 1 : 0));
  };

  const handleRunAi = async () => {
    if (!item || !onEnhanceAi || item.kind === 'video' || enhancingAi) return;
    setEnhancingAi(true);
    try {
      await onEnhanceAi(item, aiPrompt.trim() || DEFAULT_AI_ENHANCE_PROMPT);
      setAiPromptOpen(false);
      setShowCompare(true);
      setCompareSplit(50);
    } finally {
      setEnhancingAi(false);
    }
  };

  const handleRunTelephoto = async () => {
    if (!item || !onEnhanceTelephoto || item.kind === 'video' || enhancing) return;
    setEnhancing(true);
    try {
      await onEnhanceTelephoto(item);
      setShowCompare(true);
      setCompareSplit(50);
    } finally {
      setEnhancing(false);
    }
  };

  const isEnhanced = Boolean(item?.aiEnhanced || item?.telephotoEnhanced);
  const hasCompare = Boolean(item?.originalUrl && isEnhanced && showCompare);
  const enhancedBadge = item?.aiEnhanced ? 'AI DSLR' : '10x TELEPHOTO';

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label="Galeri"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />

      {/* Liquid Glass Top Bar */}
      <div className="cam-scrim-top flex h-[62px] shrink-0 items-center justify-between gap-2 px-3 border-b border-white/10">
        <button
          type="button"
          onClick={onClose}
          className="cam-glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full cursor-pointer"
          aria-label="Tutup galeri"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="min-w-0 flex-1 px-1 text-center">
          <div className="truncate text-[13px] font-semibold">
            {item ? item.name : 'Galeri'}
          </div>
          {item && (
            <div className="truncate text-[11px] text-white/60 tabular-nums">
              {index + 1} / {items.length}
              {item.meta ? ` · ${item.meta}` : ''}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onImportPhoto && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="cam-glass flex h-10 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold text-white cursor-pointer"
              aria-label="Impor foto"
            >
              <Upload className="h-4 w-4" />
              <span className="hidden sm:inline">Impor</span>
            </button>
          )}
          {item && item.kind !== 'video' && onEnhanceTelephoto && (
            <button
              type="button"
              onClick={() => void handleRunTelephoto()}
              disabled={enhancing}
              className={`flex h-10 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-all cursor-pointer disabled:opacity-60 ${
                item.telephotoEnhanced
                  ? 'cam-glass-active text-[#FFD60A]'
                  : 'cam-glass text-[#FFD60A]'
              }`}
              aria-label="Tingkatkan 10x Telephoto"
            >
              {enhancing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Telescope className="h-4 w-4" />
              )}
              <span>10x Tele</span>
            </button>
          )}
          {item && item.kind !== 'video' && onEnhanceAi && (
            <button
              type="button"
              onClick={() => setAiPromptOpen((v) => !v)}
              disabled={enhancingAi}
              className={`flex h-10 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-all cursor-pointer disabled:opacity-60 ${
                aiPromptOpen || item.aiEnhanced
                  ? 'cam-glass-active text-[#FFD60A]'
                  : 'cam-glass text-white'
              }`}
              aria-label="Perbaiki kualitas dengan AI DSLR"
            >
              {enhancingAi ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#FFD60A]" />
              ) : (
                <Sparkles className="h-4 w-4 text-[#FFD60A]" />
              )}
              <span className="hidden sm:inline">AI DSLR</span>
            </button>
          )}
          {item && (
            <>
              <button
                type="button"
                onClick={() => triggerDownload(item)}
                className="cam-glass flex h-10 w-10 items-center justify-center rounded-full cursor-pointer"
                aria-label="Unduh"
              >
                <Download className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onDelete(item.id)}
                className="cam-glass flex h-10 w-10 items-center justify-center rounded-full text-[#FF3B30] cursor-pointer"
                aria-label="Hapus"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Media Stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-3">
        {!item ? (
          <div className="cam-panel flex max-w-sm flex-col items-center p-6 text-center">
            <Telescope className="mb-3 h-9 w-9 text-[#FFD60A]" />
            <p className="text-[16px] font-bold text-white">Galeri kosong</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/68">
              Ambil foto dari kamera atau impor foto dari perangkat untuk ditingkatkan dengan 10x Optical Telephoto.
            </p>
            {onImportPhoto && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="cam-glass-active mt-5 flex min-h-[44px] items-center gap-2 rounded-full px-6 text-[13px] font-bold text-[#FFD60A] cursor-pointer"
              >
                <Upload className="h-4 w-4" />
                Pilih Foto
              </button>
            )}
          </div>
        ) : item.kind === 'video' || (item.kind === 'live' && playingLive && item.liveVideoUrl) ? (
          <video
            key={item.kind === 'live' ? item.liveVideoUrl : item.url}
            src={item.kind === 'live' ? item.liveVideoUrl : item.url}
            controls={item.kind === 'video'}
            autoPlay
            loop={item.kind === 'live'}
            playsInline
            muted={item.kind === 'live'}
            className="max-h-full max-w-full rounded-2xl object-contain"
          />
        ) : hasCompare && item.originalUrl ? (
          <div className="relative flex max-h-full max-w-full items-center justify-center select-none">
            <div className="relative overflow-hidden rounded-2xl">
              <img
                src={item.url}
                alt={`${item.name} (10x Telephoto)`}
                className="block max-h-[72vh] max-w-[92vw] object-contain"
                draggable={false}
              />
              <img
                src={item.originalUrl}
                alt={`${item.name} (Asli)`}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                style={{ clipPath: `inset(0 ${100 - compareSplit}% 0 0)` }}
                draggable={false}
              />
              <div
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#FFD60A] shadow-[0_0_12px_rgba(255,214,10,0.8)]"
                style={{ left: `${compareSplit}%` }}
              />
              <span className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/65 px-2.5 py-1 text-[10px] font-bold text-white/90 backdrop-blur-sm">
                ASLI
              </span>
              <span className="pointer-events-none absolute top-3 right-3 rounded-full bg-[#FFD60A]/25 border border-[#FFD60A]/55 px-2.5 py-1 text-[10px] font-bold text-[#FFD60A] backdrop-blur-sm">
                {enhancedBadge}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={compareSplit}
                onChange={(e) => setCompareSplit(Number(e.target.value))}
                aria-label="Bandingkan sebelum dan sesudah"
                className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
              />
            </div>
          </div>
        ) : (
          <img
            src={item.url}
            alt={item.name}
            className="max-h-full max-w-full rounded-2xl object-contain"
          />
        )}

        {item?.kind === 'live' && item.liveVideoUrl && (
          <button
            type="button"
            onClick={() => setPlayingLive((p) => !p)}
            className={`absolute top-4 left-4 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold tracking-wide cursor-pointer ${
              playingLive ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
            }`}
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            <span>{playingLive ? 'LIVE AKTIF' : 'PUTAR LIVE'}</span>
          </button>
        )}

        {item?.originalUrl && isEnhanced && (
          <button
            type="button"
            onClick={() => setShowCompare((s) => !s)}
            className="cam-glass absolute top-4 right-4 rounded-full px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
          >
            {showCompare ? 'Hasil Saja' : 'Bandingkan'}
          </button>
        )}

        {item && item.kind !== 'video' && onEnhanceAi && aiPromptOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunAi();
            }}
            className="cam-panel absolute bottom-4 left-4 right-4 z-20 mx-auto max-w-lg p-3"
          >
            <div className="mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#FFD60A]">
                <Sparkles className="h-3.5 w-3.5" />
                AI DSLR · Lokal (Gratis)
              </span>
              <button
                type="button"
                onClick={() => setAiPrompt(DEFAULT_AI_ENHANCE_PROMPT)}
                className="text-[10px] font-semibold text-white/60 hover:text-white cursor-pointer"
              >
                Reset prompt
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder={DEFAULT_AI_ENHANCE_PROMPT}
                maxLength={400}
                className="min-w-0 flex-1 rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-[12px] text-white placeholder:text-white/40 focus:border-[#FFD60A]/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={enhancingAi}
                className="cam-chip cam-chip-active flex h-9 shrink-0 items-center gap-1.5 px-3.5 text-[12px] font-bold text-[#FFD60A] cursor-pointer disabled:opacity-60"
              >
                {enhancingAi && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{enhancingAi ? 'Memproses...' : 'Proses'}</span>
              </button>
            </div>
          </form>
        )}

        {item?.aiEnhanced && item.aiPrompt && !aiPromptOpen && (
          <div className="cam-panel absolute bottom-4 left-4 right-4 mx-auto max-w-lg px-3.5 py-2 text-left">
            <div className="flex items-center gap-2 text-[11px]">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#FFD60A]" />
              <span className="truncate text-white/85">
                <strong className="text-[#FFD60A]">AI DSLR:</strong> {item.aiPrompt}
              </span>
            </div>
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
