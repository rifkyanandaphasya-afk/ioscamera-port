import React from 'react';
import { CameraInfoData } from '../types/camera';
import { formatZoom } from '../lib/gallery';

interface InfoDialogProps {
  open: boolean;
  info: CameraInfoData;
  onClose: () => void;
}

/**
 * Port of MainActivity.showInfo() styled with Liquid Glass.
 */
export const InfoDialog: React.FC<InfoDialogProps> = ({ open, info, onClose }) => {
  if (!open) return null;

  const mp =
    info.activeWidth > 0 && info.activeHeight > 0
      ? ((info.activeWidth * info.activeHeight) / 1e6).toFixed(1)
      : '0.0';

  const rows: Array<[string, string]> = [
    ['Kamera', info.facingLabel],
    ['Perangkat aktif', info.activeDeviceLabel || '-'],
    ['Lensa terdeteksi', `${info.deviceCount} (${info.lensText})`],
    [
      'Zoom',
      `${formatZoom(info.zoomMin)}x – ${formatZoom(info.zoomMax)}x (${
        info.hardwareZoom ? 'optik/driver + digital' : 'digital'
      })`,
    ],
    [
      'Foto aktif',
      info.activeWidth > 0
        ? `${info.activeWidth}x${info.activeHeight} (${mp} MP)`
        : 'belum aktif',
    ],
    ['FPS', info.fpsText],
    ['Kualitas video', info.qualText],
    ['Flash / Torch', info.torchOk ? 'didukung perangkat' : 'simulasi layar'],
    ['AI Cam', 'Gemini (gemini-helium via server)'],
    ['OIS', info.oisOk ? 'software shutter gate' : 'tidak dilaporkan browser'],
    ['EIS', 'digital tremor damping + overscan'],
    ['Giroskop & Horizon', info.gyroOk ? 'aktif' : 'tidak terdeteksi'],
    ['Night', info.nightLabel],
    ['Mode HQ software', info.hqLabel],
    ['ImageCapture API', info.imageCaptureOk ? 'didukung' : 'fallback canvas'],
    ['Model ESR', info.esrLabel],
    ['RAW (DNG)', info.rawText],
    ['Ekstensi', info.extText],
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-dialog-title"
    >
      <div
        className="cam-modal-glass animate-panel-in w-full max-w-md overflow-hidden rounded-[28px] text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-white/12 px-5 py-4">
          <h2 id="info-dialog-title" className="text-[17px] font-bold">
            Info kamera
          </h2>
        </div>

        <div className="max-h-[65vh] overflow-y-auto px-5 py-3">
          <dl className="divide-y divide-white/10 text-[13px]">
            {rows.map(([label, val]) => (
              <div key={label} className="flex items-start justify-between gap-4 py-2.5">
                <dt className="shrink-0 text-white/62">{label}</dt>
                <dd className="text-right font-mono text-[12px] font-medium text-white tabular-nums break-words">
                  {val}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="flex justify-end border-t border-white/12 p-3">
          <button
            type="button"
            onClick={onClose}
            className="cam-chip cam-chip-active min-h-[44px] min-w-[92px] px-5 text-[14px] font-bold text-[#FFD60A] transition-transform active:scale-95 cursor-pointer"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
};
