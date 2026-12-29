import React from 'react';
import { Info } from 'lucide-react';
import { CameraMode, LensEntry, ToneLevel } from '../types/camera';

interface SettingsPanelProps {
  visible: boolean;
  mode: CameraMode;
  aiOn: boolean;
  toneLevel: ToneLevel;
  stabOn: boolean;
  teleOn: boolean;
  liveOn: boolean;
  nightOn: boolean;
  burstOn: boolean;
  gridOn: boolean;
  soundOn: boolean;
  onToggleAi: () => void;
  onCycleTone: () => void;
  onToggleStab: () => void;
  onToggleTele: () => void;
  onToggleLive: () => void;
  onToggleNight: () => void;
  onToggleBurst: () => void;
  onToggleGrid: () => void;
  onToggleSound: () => void;
  onOpenInfo: () => void;
  lenses?: LensEntry[];
  activeDeviceId?: string | null;
  onSelectLens?: (lens: LensEntry) => void;
}

const TONE_LABELS = ['TONE', 'iOS', 'VIVID', 'Apple 2 Log'] as const;

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  visible,
  mode,
  aiOn,
  toneLevel,
  stabOn,
  teleOn,
  liveOn,
  nightOn,
  burstOn,
  gridOn,
  soundOn,
  onToggleAi,
  onCycleTone,
  onToggleStab,
  onToggleTele,
  onToggleLive,
  onToggleNight,
  onToggleBurst,
  onToggleGrid,
  onToggleSound,
  onOpenInfo,
  lenses = [],
  activeDeviceId = null,
  onSelectLens,
}) => {
  if (!visible) return null;

  const isPhoto = mode === 'PHOTO';

  const chipClass = (active: boolean, disabled = false) =>
    `cam-chip h-[48px] min-w-[44px] flex items-center justify-center text-[12px] font-bold tracking-wide transition-all duration-150 whitespace-nowrap select-none cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FFD60A] ${
      active ? 'cam-chip-active text-[#FFD60A]' : 'text-white'
    } ${disabled ? 'opacity-35' : 'opacity-100'}`;

  return (
    <div
      className="cam-panel animate-panel-in fixed left-3 right-3 bottom-[228px] z-30 mx-auto max-w-[440px] p-2.5"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold text-white/65">Kontrol Kamera</span>
        <button
          type="button"
          onClick={onOpenInfo}
          className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold text-white/75 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <Info className="h-3.5 w-3.5" />
          <span>Info</span>
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <button type="button" className={chipClass(aiOn)} onClick={onToggleAi}>
          IMPROVE
        </button>
        <button
          type="button"
          className={chipClass(toneLevel > 0)}
          onClick={onCycleTone}
        >
          {TONE_LABELS[toneLevel]}
        </button>
        <button type="button" className={chipClass(stabOn)} onClick={onToggleStab}>
          STAB
        </button>
        <button
          type="button"
          className={chipClass(teleOn && mode !== 'VIDEO', mode === 'VIDEO')}
          onClick={onToggleTele}
        >
          10x TELE
        </button>
        <button
          type="button"
          className={chipClass(liveOn && isPhoto, !isPhoto)}
          onClick={onToggleLive}
        >
          LIVE
        </button>
        <button
          type="button"
          className={chipClass(nightOn && isPhoto, !isPhoto)}
          onClick={onToggleNight}
        >
          NIGHT
        </button>
        <button
          type="button"
          className={chipClass(burstOn && isPhoto, !isPhoto)}
          onClick={onToggleBurst}
        >
          HDR+
        </button>
        <button type="button" className={chipClass(gridOn)} onClick={onToggleGrid}>
          GRID
        </button>
        <button type="button" className={chipClass(soundOn)} onClick={onToggleSound}>
          SUARA
        </button>
      </div>
      {lenses.length > 1 && onSelectLens && (
        <div className="mt-2 border-t border-white/10 pt-2">
          <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-white/50">
            Lensa Terdeteksi ({lenses.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {lenses.map((lens, idx) => {
              const selected = activeDeviceId === lens.deviceId;
              const shortTag =
                lens.ratio < 0.85
                  ? '0.5x Ultra'
                  : lens.ratio >= 4
                    ? '5x Tele'
                    : lens.ratio >= 2.2
                      ? '3x Tele'
                      : lens.ratio >= 1.5
                        ? '2x'
                        : lens.ratio === 1
                          ? idx === 0
                            ? '1x Utama'
                            : `Lensa ${idx + 1}`
                          : 'Macro';
              return (
                <button
                  key={lens.deviceId}
                  type="button"
                  onClick={() => onSelectLens(lens)}
                  className={`cam-chip h-9 flex-1 min-w-[78px] px-2.5 text-[11px] font-bold transition-all cursor-pointer truncate ${
                    selected ? 'cam-chip-active text-[#FFD60A]' : 'text-white/85'
                  }`}
                  title={lens.label || `Lensa ${idx + 1}`}
                >
                  {shortTag}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
