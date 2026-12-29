import React from 'react';
import { SteadySnapshot } from '../lib/steady';

interface HorizonLevelProps {
  visible: boolean;
  steady: SteadySnapshot;
  stabLabel: string;
  onRequestPermission?: () => void;
  needsPermission?: boolean;
}

/**
 * Live spirit-level horizon & stabilization reticle overlaid on the viewfinder
 * when STAB (O+E, OIS, or EIS) is enabled.
 */
export const HorizonLevel: React.FC<HorizonLevelProps> = ({
  visible,
  steady,
  stabLabel,
  onRequestPermission,
  needsPermission,
}) => {
  if (!visible) return null;

  const angle = Math.max(-45, Math.min(45, steady.rollDeg));
  const aligned = steady.isLevel;
  const lineColor = aligned ? 'bg-[#FFD60A] shadow-[0_0_12px_rgba(255,214,10,0.65)]' : 'bg-white/80';

  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center">
      {/* Center horizon level indicator */}
      {steady.available && (
        <div className="relative flex w-56 items-center justify-center">
          {/* Fixed outer reference ticks */}
          <div className={`h-[1.5px] w-7 rounded-full transition-colors duration-150 ${aligned ? 'bg-[#FFD60A]' : 'bg-white/45'}`} />
          <div className="relative mx-2 flex h-12 w-32 items-center justify-center">
            <div
              className={`h-[2px] w-28 rounded-full transition-colors duration-150 ${lineColor}`}
              style={{
                transform: `rotate(${-angle}deg) translate3d(${steady.eisOffsetX * -8}px, ${steady.eisOffsetY * -8}px, 0)`,
              }}
            />
            <div
              className={`absolute h-2 w-2 rounded-full border transition-colors duration-150 ${
                steady.isCalm ? 'border-[#FFD60A] bg-[#FFD60A]/40' : 'border-white/70 bg-transparent'
              }`}
            />
          </div>
          <div className={`h-[1.5px] w-7 rounded-full transition-colors duration-150 ${aligned ? 'bg-[#FFD60A]' : 'bg-white/45'}`} />
        </div>
      )}

      {/* Compact Liquid Glass stabilizer readout badge */}
      <div className="cam-glass pointer-events-auto mt-3 flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-semibold tracking-wide text-white/95">
        <span
          className={`h-2 w-2 rounded-full transition-colors ${
            !steady.available
              ? 'bg-white/45'
              : steady.isCalm
                ? 'bg-[#FFD60A]'
                : 'bg-white'
          }`}
        />
        <span className="tabular-nums">
          {stabLabel}
          {steady.available
            ? ` · ${steady.isCalm ? 'Stabil' : 'Bergerak'} · ${Math.abs(steady.rollDeg).toFixed(1)}°`
            : ' · EIS Digital'}
        </span>
        {needsPermission && onRequestPermission && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestPermission();
            }}
            className="ml-1 rounded-full bg-[#FFD60A]/25 px-2 py-0.5 text-[10px] font-bold text-[#FFD60A] border border-[#FFD60A]/45 cursor-pointer"
          >
            Aktifkan Sensor
          </button>
        )}
      </div>
    </div>
  );
};
