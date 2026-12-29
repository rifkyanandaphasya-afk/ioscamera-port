import React from 'react';
import { CameraMode, EsrLevel, StabLevel, ToneLevel } from '../types/camera';

interface SettingsPanelProps {
  visible: boolean;
  mode: CameraMode;
  live: boolean;
  aiOn: boolean;
  toneLevel: ToneLevel;
  stabLevel: StabLevel;
  nightOn: boolean;
  burstOn: boolean;
  esrLevel: EsrLevel;
  maxRes: boolean;
  gridOn: boolean;
  soundOn: boolean;
  onToggleLive: () => void;
  onToggleAi: () => void;
  onCycleTone: () => void;
  onCycleStab: () => void;
  onToggleNight: () => void;
  onToggleBurst: () => void;
  onCycleEsr: () => void;
  onToggleMax: () => void;
  onToggleGrid: () => void;
  onToggleSound: () => void;
  onOpenInfo: () => void;
}

const TONE_LABELS = ['TONE', 'iOS', 'VIVID'] as const;
const STAB_LABELS = ['STAB', 'O+E', 'OIS', 'EIS'] as const;
const ESR_LABELS = ['ESR', 'ESR-C', 'ESR-T'] as const;

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  visible,
  mode,
  live,
  aiOn,
  toneLevel,
  stabLevel,
  nightOn,
  burstOn,
  esrLevel,
  maxRes,
  gridOn,
  soundOn,
  onToggleLive,
  onToggleAi,
  onCycleTone,
  onCycleStab,
  onToggleNight,
  onToggleBurst,
  onCycleEsr,
  onToggleMax,
  onToggleGrid,
  onToggleSound,
  onOpenInfo,
}) => {
  if (!visible) return null;

  const isPhoto = mode === 'PHOTO';

  const chipClass = (active: boolean, disabled = false) =>
    `cam-chip h-[46px] min-w-[44px] flex items-center justify-center text-[12px] font-bold tracking-wide transition-all duration-150 whitespace-nowrap select-none cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FFD60A] ${
      active ? 'cam-chip-active text-[#FFD60A]' : 'text-white'
    } ${disabled ? 'opacity-40' : 'opacity-100'}`;

  return (
    <div
      className="cam-panel animate-panel-in fixed left-3 right-3 bottom-[228px] z-30 mx-auto max-w-[448px] p-2.5"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between px-2 text-[11px] font-semibold text-white/60">
        <span>Kontrol Kamera</span>
        <span className="tabular-nums">{mode}</span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          className={chipClass(live && isPhoto, !isPhoto)}
          onClick={onToggleLive}
        >
          LIVE
        </button>
        <button type="button" className={chipClass(aiOn)} onClick={onToggleAi}>
          AI CAM
        </button>
        <button
          type="button"
          className={chipClass(toneLevel > 0)}
          onClick={onCycleTone}
        >
          {TONE_LABELS[toneLevel]}
        </button>
        <button
          type="button"
          className={chipClass(stabLevel > 0)}
          onClick={onCycleStab}
        >
          {STAB_LABELS[stabLevel]}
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
        <button
          type="button"
          className={chipClass(esrLevel > 0)}
          onClick={onCycleEsr}
        >
          {ESR_LABELS[esrLevel]}
        </button>
        <button
          type="button"
          className={chipClass(maxRes)}
          onClick={onToggleMax}
        >
          MAX
        </button>
        <button
          type="button"
          className={chipClass(gridOn)}
          onClick={onToggleGrid}
        >
          GRID
        </button>
        <button
          type="button"
          className={chipClass(soundOn)}
          onClick={onToggleSound}
        >
          SUARA
        </button>
        <button
          type="button"
          className={chipClass(false)}
          onClick={onOpenInfo}
        >
          INFO
        </button>
      </div>
    </div>
  );
};
