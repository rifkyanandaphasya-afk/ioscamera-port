import React from 'react';
import { CameraInfoData } from '../types/camera';
import { formatZoom } from '../lib/gallery';

interface InfoDialogProps {
  open: boolean;
  info: CameraInfoData;
  onClose: () => void;
}

/**
 * Clean camera diagnostics dialog showing only real web device capabilities.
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
    ['Jumlah kamera', `${info.deviceCount} perangkat`],
    [
      'Zoom',
      `${formatZoom(info.zoomMin)}x – ${formatZoom(info.zoomMax)}x (${
        info.hardwareZoom ? 'optik + digital' : 'digital'
      })`,
    ],
    [
      'Resolusi aktif',
      info.activeWidth > 0
        ? `${info.activeWidth}x${info.activeHeight} (${mp} MP)`
        : 'belum aktif',
    ],
    ['FPS', info.fpsText],
    ['Kualitas video', info.qualText],
    ['Flash / Torch', info.torchOk ? 'didukung perangkat' : 'simulasi layar'],
    ['Stabilizer & Horizon', info.gyroOk ? 'giroskop + EIS aktif' : 'EIS digital'],
    ['Improve Gambar', 'Pemrosesan Lokal (Gratis · Offline)'],
    ['10x Telephoto', 'rekonstruksi optik lokal'],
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
