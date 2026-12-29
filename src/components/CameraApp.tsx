import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Images,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Timer,
  Video,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  ALL_VIDEO_OPTIONS,
  CameraInfoData,
  CameraMode,
  FlashMode,
  LensEntry,
  LensFacing,
  MediaItem,
  RATIOS,
  RatioOption,
  ToneLevel,
  VideoOption,
} from '../types/camera';
import { SteadyMonitor, SteadySnapshot } from '../lib/steady';
import { getPreviewToneFilter } from '../lib/tone';
import {
  applyLog2Grain,
  applyPortraitBokeh,
  enhanceImageData,
} from '../lib/enhancer';
import { mergeFrames } from '../lib/stacker';
import { enhanceTelephoto10x } from '../lib/telephotoEnhance';
import {
  DEFAULT_AI_ENHANCE_PROMPT,
  IMPROVE_PRESETS,
  dataUrlToBlob,
  enhanceImageWithAi,
} from '../lib/aiCam';
import {
  canvasToBlob,
  formatDuration,
  formatZoom,
  makeStamp,
  makeThumbnailUrl,
  pickVideoMime,
} from '../lib/gallery';
import { playRecordTone, playShutterSound } from '../lib/sound';
import { GridOverlay } from './GridOverlay';
import { HorizonLevel } from './HorizonLevel';
import { SettingsPanel } from './SettingsPanel';
import { InfoDialog } from './InfoDialog';
import { GalleryModal } from './GalleryModal';

const MODES: CameraMode[] = ['VIDEO', 'PHOTO', 'PORTRAIT'];
const MODE_LABELS: Record<CameraMode, string> = {
  VIDEO: 'VIDEO',
  PHOTO: 'FOTO',
  PORTRAIT: 'POTRET',
};
const TIMER_STEPS = [0, 3, 10] as const;
const TONE_NAMES = ['Standar', 'iOS', 'VIVID', 'Apple 2 Log'] as const;

type ExtendedTrackCapabilities = MediaTrackCapabilities & {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
};

type ExtendedConstraintSet = MediaTrackConstraintSet & {
  zoom?: number;
  torch?: boolean;
};

type ExtendedTrackSettings = MediaTrackSettings & {
  zoom?: number;
};

function parseRatio(r: RatioOption): number {
  if (r === '16:9') return 16 / 9;
  if (r === '1:1') return 1;
  return 4 / 3;
}

function defaultInfo(): CameraInfoData {
  return {
    facingLabel: 'belakang',
    deviceCount: 0,
    activeDeviceLabel: '',
    zoomMin: 1,
    zoomMax: 10,
    hardwareZoom: false,
    activeWidth: 0,
    activeHeight: 0,
    fpsText: '30 fps',
    qualText: 'FHD·30',
    torchOk: false,
    gyroOk: false,
  };
}

function defaultSteadySnapshot(): SteadySnapshot {
  return {
    available: false,
    orientationAvailable: false,
    permissionState: 'unknown',
    motion: 0,
    isCalm: true,
    rollDeg: 0,
    pitchDeg: 0,
    isLevel: true,
    eisOffsetX: 0,
    eisOffsetY: 0,
    eisRollDeg: 0,
  };
}

export const CameraApp: React.FC = () => {
  // Core camera states
  const [facing, setFacing] = useState<LensFacing>('environment');
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [lenses, setLenses] = useState<LensEntry[]>([]);
  const [mode, setMode] = useState<CameraMode>('PHOTO');
  const [flashMode, setFlashMode] = useState<FlashMode>('OFF');
  const [torchOn, setTorchOn] = useState(false);
  const [rIdx, setRIdx] = useState(0); // 0=4:3, 1=16:9, 2=1:1
  const [timerSec, setTimerSec] = useState(0);
  const [vOpts, setVOpts] = useState<VideoOption[]>(ALL_VIDEO_OPTIONS.slice(0, 3));
  const [vIdx, setVIdx] = useState(1);

  // Settings panel toggles (streamlined)
  const [panelOpen, setPanelOpen] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [toneLevel, setToneLevel] = useState<ToneLevel>(3); // default LOG 2 (Apple Log 2 Restore)
  const [stabOn, setStabOn] = useState(false);
  const [teleOn, setTeleOn] = useState(false);
  const [liveOn, setLiveOn] = useState(false);
  const [nightOn, setNightOn] = useState(false);
  const [burstOn, setBurstOn] = useState(false);
  const [gridOn, setGridOn] = useState(false);
  const [soundOn, setSoundOn] = useState(true);

  // FLUX Kontext AI DSLR state
  const [aiPrompt, setAiPrompt] = useState(DEFAULT_AI_ENHANCE_PROMPT);
  const [aiScanning, setAiScanning] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Zoom & Focus state
  const [zoom, setZoom] = useState(1);
  const [hwZoomRange, setHwZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [focusRing, setFocusRing] = useState<{ x: number; y: number; key: number } | null>(null);
  const [steadySnap, setSteadySnap] = useState<SteadySnapshot>(defaultSteadySnapshot);
  const [needsMotionPerm, setNeedsMotionPerm] = useState(false);

  // Capture / Recording / Status UI
  const [streamReady, setStreamReady] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [flashBurst, setFlashBurst] = useState(false);
  const [screenTorch, setScreenTorch] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Dialogs & Media gallery
  const [infoOpen, setInfoOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [camInfo, setCamInfo] = useState<CameraInfoData>(defaultInfo);

  // Refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);
  const mediaItemsRef = useRef<MediaItem[]>([]);
  const steadyRef = useRef<SteadyMonitor | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const recRafRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recStartRef = useRef<number>(0);
  const recStartZoomRef = useRef<number>(1);
  const recMirrorRef = useRef<boolean>(false);
  const zoomRef = useRef<number>(1);
  const aiPromptRef = useRef<string>(DEFAULT_AI_ENHANCE_PROMPT);
  const stabOnRef = useRef<boolean>(false);
  const toneLevelRef = useRef<ToneLevel>(3);
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const didAutoPickMainRef = useRef<boolean>(false);

  useEffect(() => {
    mediaItemsRef.current = mediaItems;
  }, [mediaItems]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    aiPromptRef.current = aiPrompt;
  }, [aiPrompt]);

  useEffect(() => {
    stabOnRef.current = stabOn;
  }, [stabOn]);

  useEffect(() => {
    toneLevelRef.current = toneLevel;
  }, [toneLevel]);

  const showToast = useCallback((msg: string, duration = 2400) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, duration);
  }, []);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    videoTrackRef.current = null;
  }, []);

  const addMediaItem = useCallback((item: MediaItem) => {
    setMediaItems((prev) => [item, ...prev]);
  }, []);

  // Init gyroscope / steady monitor
  useEffect(() => {
    const mon = new SteadyMonitor();
    steadyRef.current = mon;
    mon.start();
    setNeedsMotionPerm(mon.needsPermissionGesture());
    const unsub = mon.subscribe((snap) => {
      setSteadySnap(snap);
      setNeedsMotionPerm(mon.needsPermissionGesture());
    });
    return () => {
      unsub();
      mon.stop();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (countdownTimerRef.current) window.clearInterval(countdownTimerRef.current);
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (recRafRef.current) cancelAnimationFrame(recRafRef.current);
      stopStream();
      mediaItemsRef.current.forEach((it) => {
        URL.revokeObjectURL(it.url);
        if (it.originalUrl) URL.revokeObjectURL(it.originalUrl);
        if (it.liveVideoUrl) URL.revokeObjectURL(it.liveVideoUrl);
      });
    };
  }, [stopStream]);

  // Apply zoom smoothly (hardware zoom when available + software preview transform fallback)
  const applyZoomValue = useCallback(
    async (raw: number) => {
      const clamped = Math.max(0.5, Math.min(10, raw));
      setZoom(clamped);
      const track = videoTrackRef.current;
      if (track && hwZoomRange) {
        const targetHw = Math.max(hwZoomRange.min, Math.min(hwZoomRange.max, clamped));
        try {
          await track.applyConstraints({
            advanced: [{ zoom: targetHw } as ExtendedConstraintSet],
          });
        } catch {
          // Software preview scaling handles remaining zoom range
        }
      }
    },
    [hwZoomRange]
  );

  // Classify and rank all rear imaging lenses so Main (1x) is always prioritized over ultrawide/macro
  const refreshDevices = useCallback(async (currentTrack?: MediaStreamTrack | null): Promise<LensEntry[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter((d) => d.kind === 'videoinput');
      const backCandidates = videos.filter((d) => {
        const l = d.label.toLowerCase();
        if (l.includes('front') || l.includes('user') || l.includes('depan') || l.includes('selfie')) {
          return false;
        }
        // Skip non-photo helper sensors exposed by some Android Camera2 HALs
        if (/\b(depth|tof|infrared|ir camera|bokeh sensor)\b/.test(l)) {
          return false;
        }
        return true;
      });

      const classify = (d: MediaDeviceInfo): { entry: LensEntry; priority: number } => {
        const l = d.label.toLowerCase();
        // Match explicit ultrawide cues (do NOT match bare "wide" since main 1x lens is often called "back wide")
        if (/ultra|0\.5|0\.6|wide[\s_-]*angle|super[\s_-]*wide|13\s*mm|14\s*mm|16\s*mm/.test(l)) {
          return { entry: { deviceId: d.deviceId, label: d.label, ratio: 0.5 }, priority: 40 };
        }
        if (/5x|120\s*mm|periscope/.test(l)) {
          return { entry: { deviceId: d.deviceId, label: d.label, ratio: 5 }, priority: 50 };
        }
        if (/tele|3x|70\s*mm|75\s*mm|77\s*mm|80\s*mm/.test(l)) {
          return { entry: { deviceId: d.deviceId, label: d.label, ratio: 3 }, priority: 45 };
        }
        if (/2x|50\s*mm/.test(l)) {
          return { entry: { deviceId: d.deviceId, label: d.label, ratio: 2 }, priority: 42 };
        }
        if (/macro/.test(l)) {
          return { entry: { deviceId: d.deviceId, label: d.label, ratio: 0.9 }, priority: 60 };
        }
        // Prioritize main rear camera index 0 (e.g., "camera2 0, facing back") or explicit main label
        let priority = 20;
        if (/\b(main|primary|utama|default|standard)\b/.test(l)) priority = 1;
        else if (/camera2?\s*0\b|back\s*camera\s*0\b|\(0\)/.test(l)) priority = 5;
        else if (/camera2?\s*2\b/.test(l)) priority = 18;
        else if (/camera2?\s*3\b/.test(l)) priority = 25;
        return { entry: { deviceId: d.deviceId, label: d.label, ratio: 1 }, priority };
      };

      const ranked = backCandidates
        .map(classify)
        .sort((a, b) => a.priority - b.priority || a.entry.ratio - b.entry.ratio);

      const found = ranked.map((r) => r.entry);
      setLenses(found);
      setCamInfo((prev) => ({ ...prev, deviceCount: videos.length }));

      // If browser defaulted to an ultrawide/macro lens on Android, automatically switch to Main (1x)
      if (facing === 'environment' && !didAutoPickMainRef.current && found.length > 1) {
        const activeLabel = (currentTrack?.label ?? '').toLowerCase();
        const activeId = (currentTrack?.getSettings?.().deviceId ?? '') || '';
        const isCurrentUltraOrMacro =
          /ultra|0\.5|0\.6|wide[\s_-]*angle|super[\s_-]*wide|macro|13\s*mm|14\s*mm|16\s*mm/.test(
            activeLabel
          );
        const mainCandidate = ranked.find((r) => r.entry.ratio === 1)?.entry;
        if (mainCandidate && mainCandidate.deviceId && mainCandidate.deviceId !== activeId) {
          if (isCurrentUltraOrMacro || ranked[0].priority <= 5) {
            didAutoPickMainRef.current = true;
            setActiveDeviceId(mainCandidate.deviceId);
            showToast('Lensa utama (1x) otomatis dipilih', 1600);
          } else {
            didAutoPickMainRef.current = true;
          }
        } else {
          didAutoPickMainRef.current = true;
        }
      }

      return found;
    } catch {
      return [];
    }
  }, [facing, showToast]);

  // Start / restart camera stream
  const startCamera = useCallback(
    async (targetFacing: LensFacing, deviceId: string | null, videoOpt: VideoOption) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamError('Browser tidak mendukung akses kamera.');
        return;
      }

      stopStream();
      setStreamReady(false);
      setCamError(null);
      setTorchOn(false);

      const videoConstraints: MediaTrackConstraints = deviceId
        ? {
            deviceId: { exact: deviceId },
            width: { ideal: mode === 'VIDEO' ? videoOpt.width : 1920 },
            height: { ideal: mode === 'VIDEO' ? videoOpt.height : 1440 },
            frameRate: { ideal: mode === 'VIDEO' ? videoOpt.fps : 30 },
          }
        : {
            facingMode: { ideal: targetFacing },
            width: { ideal: mode === 'VIDEO' ? videoOpt.width : 1920 },
            height: { ideal: mode === 'VIDEO' ? videoOpt.height : 1440 },
            frameRate: { ideal: mode === 'VIDEO' ? videoOpt.fps : 30 },
          };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: mode === 'VIDEO',
        });

        streamRef.current = stream;
        const vTrack = stream.getVideoTracks()[0] ?? null;
        videoTrackRef.current = vTrack;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        const caps = (vTrack?.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;
        const settings = (vTrack?.getSettings?.() ?? {}) as ExtendedTrackSettings;
        const hasHwZoom = Boolean(caps.zoom && caps.zoom.max > caps.zoom.min);
        const hwRange =
          hasHwZoom && caps.zoom
            ? { min: caps.zoom.min, max: caps.zoom.max }
            : null;
        setHwZoomRange(hwRange);

        const supportedVideoOpts = ALL_VIDEO_OPTIONS.filter((opt) => {
          const capW = typeof caps.width === 'object' ? (caps.width?.max ?? 4096) : 4096;
          const capFps =
            typeof caps.frameRate === 'object' ? (caps.frameRate?.max ?? 60) : 60;
          return opt.width <= Math.max(1920, capW) && opt.fps <= Math.max(30, capFps);
        });
        const nextOpts =
          supportedVideoOpts.length > 0 ? supportedVideoOpts : ALL_VIDEO_OPTIONS.slice(0, 2);
        setVOpts(nextOpts);

        const activeW = settings.width ?? 0;
        const activeH = settings.height ?? 0;
        const activeFps = settings.frameRate ? Math.round(settings.frameRate) : 30;
        const torchSupported = Boolean(caps.torch);

        setCamInfo((prev) => ({
          ...prev,
          facingLabel: targetFacing === 'environment' ? 'belakang' : 'depan',
          activeDeviceLabel: vTrack?.label ?? '',
          zoomMin: hwRange ? Math.min(0.5, hwRange.min) : 1,
          zoomMax: hwRange ? Math.max(10, hwRange.max) : 10,
          hardwareZoom: hasHwZoom,
          activeWidth: activeW,
          activeHeight: activeH,
          fpsText: `${activeFps} fps`,
          qualText: videoOpt.label,
          torchOk: torchSupported,
          gyroOk: Boolean(steadyRef.current?.available),
        }));

        await refreshDevices(vTrack);
        setStreamReady(true);
      } catch (err) {
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Aktifkan izin kamera pada pengaturan browser.'
            : 'Tidak dapat membuka kamera. Pastikan perangkat memiliki kamera aktif.';
        setCamError(msg);
      }
    },
    [mode, refreshDevices, stopStream]
  );

  // Sync camera stream when facing, device, or mode video/photo changes
  const isVideoMode = mode === 'VIDEO';
  const currentVideoOpt = vOpts[Math.min(vIdx, vOpts.length - 1)] ?? ALL_VIDEO_OPTIONS[1];

  useEffect(() => {
    void startCamera(facing, activeDeviceId, currentVideoOpt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, activeDeviceId, isVideoMode, currentVideoOpt.label]);

  // Keep gyro flag updated in camera info
  useEffect(() => {
    setCamInfo((prev) => ({
      ...prev,
      gyroOk: steadySnap.available,
    }));
  }, [steadySnap.available]);

  // Toggle torch hardware (for Video mode)
  const toggleTorch = useCallback(async () => {
    const next = !torchOn;
    const track = videoTrackRef.current;
    if (track && camInfo.torchOk) {
      try {
        await track.applyConstraints({
          advanced: [{ torch: next } as ExtendedConstraintSet],
        });
        setTorchOn(next);
        return;
      } catch {
        // Fallback to screen torch notice
      }
    }
    setTorchOn(next);
    showToast(next ? 'Torch layar aktif' : 'Torch mati', 1200);
  }, [camInfo.torchOk, showToast, torchOn]);

  // Toggle Stabilizer with iOS motion permission request
  const handleToggleStab = useCallback(async () => {
    if (!stabOn) {
      if (steadyRef.current?.needsPermissionGesture()) {
        const perm = await steadyRef.current.requestPermission();
        if (perm === 'denied') {
          showToast('Izin sensor gerak ditolak · menggunakan EIS digital');
        }
      }
      setStabOn(true);
      showToast('Stabilizer aktif');
    } else {
      setStabOn(false);
      showToast('Stabilizer mati', 1200);
    }
  }, [showToast, stabOn]);

  // Compute crop region from video element matching selected aspect ratio & software zoom
  const captureFrameCanvas = useCallback(
    (includeFilters: boolean): HTMLCanvasElement | null => {
      const video = videoRef.current;
      if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return null;

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const targetRatio = mode === 'VIDEO' ? 16 / 9 : parseRatio(RATIOS[rIdx]);
      const isPortraitFrame = vh > vw;
      const desired = isPortraitFrame ? 1 / targetRatio : targetRatio;

      let sx = 0;
      let sy = 0;
      let sw = vw;
      let sh = vh;
      const srcRatio = vw / vh;

      if (srcRatio > desired) {
        sw = vh * desired;
        sx = (vw - sw) / 2;
      } else {
        sh = vw / desired;
        sy = (vh - sh) / 2;
      }

      // Apply software zoom factor beyond hardware zoom
      const hwApplied = hwZoomRange
        ? Math.max(hwZoomRange.min, Math.min(hwZoomRange.max, zoomRef.current))
        : 1;
      const swZoom = Math.max(1, zoomRef.current / hwApplied);
      if (swZoom > 1.01) {
        const nw = sw / swZoom;
        const nh = sh / swZoom;
        sx += (sw - nw) / 2;
        sy += (sh - nh) / 2;
        sw = nw;
        sh = nh;
      }

      const outW = Math.max(1, Math.round(sw));
      const outH = Math.max(1, Math.round(sh));
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      if (facing === 'user') {
        ctx.translate(outW, 0);
        ctx.scale(-1, 1);
      }

      if (includeFilters && toneLevelRef.current > 0) {
        ctx.filter = getPreviewToneFilter(toneLevelRef.current, false);
      }

      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
      ctx.filter = 'none';
      return canvas;
    },
    [facing, hwZoomRange, mode, rIdx]
  );

  // Record a 3-second companion video clip for Live Photo
  const recordLiveClip = useCallback(
    (durationMs = 3000): Promise<Blob | null> => {
      const video = videoRef.current;
      if (!video || video.videoWidth <= 0 || typeof MediaRecorder === 'undefined') {
        return Promise.resolve(null);
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const targetRatio = parseRatio(RATIOS[rIdx]);
      const desired = vh > vw ? 1 / targetRatio : targetRatio;
      let sw = vw;
      let sh = vh;
      if (vw / vh > desired) {
        sw = vh * desired;
      } else {
        sh = vw / desired;
      }
      const scale = Math.min(1, 960 / Math.max(sw, sh));
      const outW = Math.max(16, Math.round(sw * scale));
      const outH = Math.max(16, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx || typeof canvas.captureStream !== 'function') {
        return Promise.resolve(null);
      }

      const mime = pickVideoMime();
      const cStream = canvas.captureStream(24);
      const chunks: Blob[] = [];
      let rafId = 0;
      let stopped = false;

      const draw = () => {
        if (stopped) return;
        const v = videoRef.current;
        if (v && v.videoWidth > 0) {
          const curVw = v.videoWidth;
          const curVh = v.videoHeight;
          let sx = 0;
          let sy = 0;
          let cw = curVw;
          let ch = curVh;
          if (curVw / curVh > desired) {
            cw = curVh * desired;
            sx = (curVw - cw) / 2;
          } else {
            ch = curVw / desired;
            sy = (curVh - ch) / 2;
          }
          const hwApp = hwZoomRange
            ? Math.max(hwZoomRange.min, Math.min(hwZoomRange.max, zoomRef.current))
            : 1;
          const swZ = Math.max(1, zoomRef.current / hwApp);
          if (swZ > 1.01) {
            const nw = cw / swZ;
            const nh = ch / swZ;
            sx += (cw - nw) / 2;
            sy += (ch - nh) / 2;
            cw = nw;
            ch = nh;
          }

          ctx.save();
          ctx.clearRect(0, 0, outW, outH);
          if (facing === 'user') {
            ctx.translate(outW, 0);
            ctx.scale(-1, 1);
          }
          ctx.filter =
            toneLevelRef.current > 0 ? getPreviewToneFilter(toneLevelRef.current, false) : 'none';
          ctx.drawImage(v, sx, sy, cw, ch, 0, 0, outW, outH);
          ctx.filter = 'none';
          ctx.restore();
        }
        rafId = requestAnimationFrame(draw);
      };

      return new Promise((resolve) => {
        let recorder: MediaRecorder;
        try {
          recorder = mime
            ? new MediaRecorder(cStream, { mimeType: mime, videoBitsPerSecond: 4_000_000 })
            : new MediaRecorder(cStream);
        } catch {
          resolve(null);
          return;
        }

        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        recorder.onerror = () => {
          stopped = true;
          cancelAnimationFrame(rafId);
          cStream.getTracks().forEach((t) => t.stop());
          resolve(null);
        };
        recorder.onstop = () => {
          stopped = true;
          cancelAnimationFrame(rafId);
          cStream.getTracks().forEach((t) => t.stop());
          const actualMime = recorder.mimeType || mime || 'video/webm';
          if (chunks.length === 0) {
            resolve(null);
          } else {
            resolve(new Blob(chunks, { type: actualMime }));
          }
        };

        rafId = requestAnimationFrame(draw);
        try {
          recorder.start(200);
          window.setTimeout(() => {
            if (recorder.state !== 'inactive') {
              recorder.stop();
            }
          }, durationMs);
        } catch {
          stopped = true;
          cancelAnimationFrame(rafId);
          cStream.getTracks().forEach((t) => t.stop());
          resolve(null);
        }
      });
    },
    [facing, hwZoomRange, rIdx]
  );

  // Capture photo (single, Portrait bokeh, HDR+ 6-frame, Night 8-frame, optional 10x Telephoto)
  const performCapture = useCallback(async () => {
    if (busy || !streamReady || mode === 'VIDEO') return;
    setBusy(true);

    try {
      // Wait briefly for calm hand when Stabilizer is active
      if (stabOnRef.current && steadyRef.current?.available) {
        setBusyLabel('Menunggu stabil...');
        await steadyRef.current.whenSteady(450, true);
      }

      const isLive = mode === 'PHOTO' && liveOn;
      const isNight = mode === 'PHOTO' && !isLive && nightOn;
      const isHdr = mode === 'PHOTO' && !isLive && !nightOn && burstOn;
      const frameCount = isNight ? 8 : isHdr ? 6 : 1;

      // Start 3-second companion video clip capture concurrently for Live Photo
      const liveBlobPromise = isLive ? recordLiveClip(3000) : null;

      // Flash simulation or screen torch
      const useFlash = flashMode === 'ON' || (flashMode === 'AUTO' && isNight);
      if (useFlash && facing === 'user') {
        setScreenTorch(true);
        await new Promise((r) => setTimeout(r, 120));
      }

      playShutterSound(soundOn);
      setFlashBurst(true);
      window.setTimeout(() => setFlashBurst(false), 100);

      let workCanvas: HTMLCanvasElement | null = null;
      const zShot = zoomRef.current;

      if (frameCount > 1) {
        const frames: ImageData[] = [];
        for (let i = 0; i < frameCount; i++) {
          setBusyLabel(`${isNight ? 'NIGHT' : 'HDR+'} ${i + 1}/${frameCount}`);
          const c = captureFrameCanvas(false);
          if (c) {
            const cCtx = c.getContext('2d');
            if (cCtx) {
              frames.push(cCtx.getImageData(0, 0, c.width, c.height));
            }
          }
          if (i < frameCount - 1) {
            await new Promise((r) => setTimeout(r, isNight ? 65 : 40));
          }
        }
        if (frames.length >= 2) {
          setBusyLabel('Menggabungkan frame...');
          const merged = mergeFrames(frames);
          if (merged) {
            workCanvas = document.createElement('canvas');
            workCanvas.width = merged.width;
            workCanvas.height = merged.height;
            workCanvas.getContext('2d')?.putImageData(merged, 0, 0);
          }
        }
      }

      if (!workCanvas) {
        workCanvas = captureFrameCanvas(false);
      }

      setScreenTorch(false);
      if (!workCanvas) {
        showToast('Gagal mengambil gambar');
        return;
      }

      const wCtx = workCanvas.getContext('2d');
      if (!wCtx) return;

      // Keep original buffer if 10x Telephoto or AI DSLR is enabled for Before/After comparison
      let originalUrl: string | undefined;
      let telephotoEnhanced = false;
      let aiEnhanced = false;
      let usedAiPrompt: string | undefined;
      if (teleOn || aiOn) {
        const origBlob = await canvasToBlob(workCanvas, 0.92);
        originalUrl = URL.createObjectURL(origBlob);
      }

      // Apply tone + smart HDR enhancer
      const imgData = wCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
      const effTone = toneLevelRef.current;

      enhanceImageData(imgData, {
        toneLevel: effTone,
        enhance: isHdr || isNight,
        strength: isNight ? 1.15 : isHdr ? 1.0 : 0.85,
        night: isNight,
      });

      if (effTone === 3) {
        applyLog2Grain(imgData, 6.0);
      }
      wCtx.putImageData(imgData, 0, 0);

      // Software portrait bokeh
      if (mode === 'PORTRAIT') {
        setBusyLabel('Memproses bokeh...');
        const copy = document.createElement('canvas');
        copy.width = workCanvas.width;
        copy.height = workCanvas.height;
        copy.getContext('2d')?.drawImage(workCanvas, 0, 0);
        applyPortraitBokeh(wCtx, copy);
      }

      // Deterministic 10x Optical Periscope Telephoto enhancement
      if (teleOn) {
        setBusyLabel('10x Telephoto...');
        await enhanceTelephoto10x(workCanvas, {
          quality: 'high',
          zoom: zShot,
          onProgress: (done, total) => {
            setBusyLabel(`10x Tele ${Math.round((done / Math.max(1, total)) * 100)}%`);
          },
        });
        telephotoEnhanced = true;
      }

      // Optional local Improve Gambar enhancement
      if (aiOn) {
        const presetToUse = aiPromptRef.current.trim() || DEFAULT_AI_ENHANCE_PROMPT;
        setBusyLabel('Improve Gambar...');
        setAiError(null);
        try {
          const result = await enhanceImageWithAi(workCanvas, presetToUse);
          const aiImg = new Image();
          aiImg.src = result.dataUrl;
          await aiImg.decode();
          workCanvas.width = aiImg.naturalWidth || workCanvas.width;
          workCanvas.height = aiImg.naturalHeight || workCanvas.height;
          workCanvas.getContext('2d')?.drawImage(aiImg, 0, 0);
          aiEnhanced = true;
          usedAiPrompt = result.prompt;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Gagal memproses Improve Gambar';
          setAiError(msg);
          showToast('Improve Gambar gagal, foto asli tetap tersimpan', 2400);
        }
      }

      let liveVideoBlob: Blob | undefined;
      let liveVideoUrl: string | undefined;
      if (liveBlobPromise) {
        setBusyLabel('Merekam Live (3s)...');
        const clip = await liveBlobPromise;
        if (clip) {
          liveVideoBlob = clip;
          liveVideoUrl = URL.createObjectURL(clip);
        }
      }

      const blob = await canvasToBlob(workCanvas, 0.95);
      const url = URL.createObjectURL(blob);
      const thumbUrl = makeThumbnailUrl(workCanvas, 180);
      const tags = [
        MODE_LABELS[mode],
        liveVideoUrl ? 'Live 3s' : null,
        isNight ? 'Night' : isHdr ? 'HDR+' : null,
        telephotoEnhanced ? '10x Tele' : null,
        aiEnhanced ? 'Improve Gambar' : null,
        effTone > 0 ? TONE_NAMES[effTone] : null,
        `${formatZoom(zShot)}x`,
      ].filter(Boolean);

      addMediaItem({
        id: `photo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: liveVideoUrl ? 'live' : 'photo',
        url,
        blob,
        liveVideoBlob,
        liveVideoUrl,
        thumbUrl,
        name: `IMG_${makeStamp()}.jpg`,
        mime: 'image/jpeg',
        width: workCanvas.width,
        height: workCanvas.height,
        createdAt: Date.now(),
        meta: tags.join(' · '),
        aiEnhanced,
        aiPrompt: usedAiPrompt,
        originalUrl: aiEnhanced || telephotoEnhanced ? originalUrl : undefined,
        telephotoEnhanced,
      });

      if (!aiEnhanced && !telephotoEnhanced && originalUrl) {
        URL.revokeObjectURL(originalUrl);
      }

      showToast(
        liveVideoUrl
          ? 'Live Photo (3s) tersimpan'
          : aiEnhanced
            ? 'Hasil Improve Gambar tersimpan'
            : telephotoEnhanced
              ? 'Foto 10x Telephoto tersimpan'
              : 'Foto tersimpan',
        1600
      );
    } catch {
      setScreenTorch(false);
      showToast('Terjadi kesalahan saat memotret');
    } finally {
      setBusy(false);
      setBusyLabel(null);
    }
  }, [
    addMediaItem,
    aiOn,
    burstOn,
    busy,
    captureFrameCanvas,
    facing,
    flashMode,
    liveOn,
    mode,
    nightOn,
    recordLiveClip,
    showToast,
    soundOn,
    streamReady,
    teleOn,
  ]);

  // Video recording with optional real-time EIS stabilization & live tone
  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (recRafRef.current) {
      cancelAnimationFrame(recRafRef.current);
      recRafRef.current = null;
    }
    setRecording(false);
    playRecordTone('stop', soundOn);
  }, [soundOn]);

  const startRecording = useCallback(() => {
    const stream = streamRef.current;
    const video = videoRef.current;
    if (!stream || !video || video.videoWidth <= 0) {
      showToast('Kamera belum siap merekam');
      return;
    }

    const mime = pickVideoMime();
    const outW = Math.min(currentVideoOpt.width, video.videoWidth || currentVideoOpt.width);
    const outH = Math.min(currentVideoOpt.height, video.videoHeight || currentVideoOpt.height);

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    recCanvasRef.current = canvas;
    recStartZoomRef.current = zoomRef.current;
    recMirrorRef.current = facing === 'user';

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderLoop = () => {
      const v = videoRef.current;
      const c = recCanvasRef.current;
      if (!v || !c || v.videoWidth <= 0) {
        recRafRef.current = requestAnimationFrame(renderLoop);
        return;
      }

      const cCtx = c.getContext('2d');
      if (cCtx) {
        cCtx.save();
        cCtx.clearRect(0, 0, c.width, c.height);

        const overscan = stabOnRef.current ? 1.08 : 1;
        const hwApplied = hwZoomRange
          ? Math.max(hwZoomRange.min, Math.min(hwZoomRange.max, zoomRef.current))
          : 1;
        const swZoom = Math.max(1, zoomRef.current / hwApplied) * overscan;

        cCtx.translate(c.width / 2, c.height / 2);
        if (stabOnRef.current && steadyRef.current) {
          const sx = steadyRef.current.eisOffsetX * c.width * 0.028;
          const sy = steadyRef.current.eisOffsetY * c.height * 0.028;
          const rad = (steadyRef.current.eisRollDeg * Math.PI) / 180;
          cCtx.translate(sx, sy);
          cCtx.rotate(rad);
        }
        if (recMirrorRef.current) {
          cCtx.scale(-1, 1);
        }
        cCtx.scale(swZoom, swZoom);

        if (toneLevelRef.current > 0) {
          cCtx.filter = getPreviewToneFilter(toneLevelRef.current, false);
        } else {
          cCtx.filter = 'none';
        }

        const vr = v.videoWidth / v.videoHeight;
        const cr = c.width / c.height;
        let dw = c.width;
        let dh = c.height;
        if (vr > cr) {
          dw = c.height * vr;
        } else {
          dh = c.width / vr;
        }
        cCtx.drawImage(v, -dw / 2, -dh / 2, dw, dh);
        cCtx.filter = 'none';
        cCtx.restore();
      }

      recRafRef.current = requestAnimationFrame(renderLoop);
    };

    recRafRef.current = requestAnimationFrame(renderLoop);

    const canvasStream = canvas.captureStream(currentVideoOpt.fps);
    stream.getAudioTracks().forEach((t) => canvasStream.addTrack(t));

    recChunksRef.current = [];
    const options: MediaRecorderOptions = {
      videoBitsPerSecond: currentVideoOpt.mbps * 1_000_000,
    };
    if (mime) options.mimeType = mime;

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(canvasStream, options);
    } catch {
      recorder = new MediaRecorder(canvasStream);
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        recChunksRef.current.push(e.data);
      }
    };

    recorder.onstop = () => {
      const actualMime = recorder.mimeType || mime || 'video/webm';
      const ext = actualMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(recChunksRef.current, { type: actualMime });
      const url = URL.createObjectURL(blob);
      const duration = (performance.now() - recStartRef.current) / 1000;
      const thumbUrl = makeThumbnailUrl(canvas, 180);

      addMediaItem({
        id: `video_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'video',
        url,
        blob,
        thumbUrl,
        name: `VID_${makeStamp()}.${ext}`,
        mime: actualMime,
        width: canvas.width,
        height: canvas.height,
        createdAt: Date.now(),
        meta: `${currentVideoOpt.label} · ${formatDuration(duration)}${stabOnRef.current ? ' · EIS' : ''}`,
      });
      showToast('Video tersimpan', 1600);
    };

    recorderRef.current = recorder;
    recStartRef.current = performance.now();
    setRecSec(0);
    setRecording(true);
    playRecordTone('start', soundOn);
    recorder.start(500);

    recTimerRef.current = window.setInterval(() => {
      setRecSec(Math.floor((performance.now() - recStartRef.current) / 1000));
    }, 250);
  }, [addMediaItem, currentVideoOpt, facing, hwZoomRange, showToast, soundOn]);

  // Trigger shutter (supports countdown timer)
  const handleShutter = useCallback(() => {
    if (recording) {
      stopRecording();
      return;
    }
    if (countdown !== null) {
      if (countdownTimerRef.current) {
        window.clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      setCountdown(null);
      return;
    }
    if (busy || !streamReady) return;

    const run = () => {
      if (mode === 'VIDEO') {
        startRecording();
      } else {
        void performCapture();
      }
    };

    if (timerSec > 0 && mode !== 'VIDEO') {
      let left = timerSec;
      setCountdown(left);
      countdownTimerRef.current = window.setInterval(() => {
        left -= 1;
        if (left <= 0) {
          if (countdownTimerRef.current) {
            window.clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
          setCountdown(null);
          run();
        } else {
          setCountdown(left);
        }
      }, 1000);
    } else {
      run();
    }
  }, [busy, countdown, mode, performCapture, recording, startRecording, stopRecording, streamReady, timerSec]);

  // FLUX Kontext AI DSLR enhancement on current viewfinder frame
  const handleRunAiFrame = useCallback(async () => {
    if (aiScanning || !streamReady) return;
    const frame = captureFrameCanvas(false);
    if (!frame) return;
    const promptToUse = aiPromptRef.current.trim() || DEFAULT_AI_ENHANCE_PROMPT;
    setAiScanning(true);
    setAiError(null);
    try {
      const origBlob = await canvasToBlob(frame, 0.92);
      const origUrl = URL.createObjectURL(origBlob);

      const result = await enhanceImageWithAi(frame, promptToUse);
      const aiBlob = await dataUrlToBlob(result.dataUrl);
      const aiUrl = URL.createObjectURL(aiBlob);

      const img = new Image();
      img.src = aiUrl;
      await img.decode();
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = img.naturalWidth || frame.width;
      thumbCanvas.height = img.naturalHeight || frame.height;
      thumbCanvas.getContext('2d')?.drawImage(img, 0, 0);
      const thumbUrl = makeThumbnailUrl(thumbCanvas, 180);

      addMediaItem({
        id: `ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'photo',
        url: aiUrl,
        blob: aiBlob,
        thumbUrl,
        name: `IMG_IMP_${makeStamp()}.jpg`,
        mime: aiBlob.type || 'image/jpeg',
        width: thumbCanvas.width,
        height: thumbCanvas.height,
        createdAt: Date.now(),
        meta: `Improve Gambar · ${result.prompt}`,
        aiEnhanced: true,
        aiPrompt: result.prompt,
        originalUrl: origUrl,
      });
      setGalleryOpen(true);
      showToast('Hasil Improve Gambar tersimpan', 1800);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Gagal memproses Improve Gambar');
    } finally {
      setAiScanning(false);
    }
  }, [addMediaItem, aiScanning, captureFrameCanvas, streamReady, showToast]);

  // Gallery actions: Improve Gambar, Import Photo, 10x Telephoto Enhance, Delete
  const handleEnhanceAiMediaItem = useCallback(
    async (item: MediaItem, prompt: string) => {
      try {
        const srcUrl = item.originalUrl || item.url;
        const img = new Image();
        img.src = srcUrl;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')?.drawImage(img, 0, 0);

        const result = await enhanceImageWithAi(c, prompt);
        const aiBlob = await dataUrlToBlob(result.dataUrl);
        const aiUrl = URL.createObjectURL(aiBlob);

        const outImg = new Image();
        outImg.src = aiUrl;
        await outImg.decode();
        const tc = document.createElement('canvas');
        tc.width = outImg.naturalWidth || c.width;
        tc.height = outImg.naturalHeight || c.height;
        tc.getContext('2d')?.drawImage(outImg, 0, 0);
        const thumbUrl = makeThumbnailUrl(tc, 180);

        setMediaItems((prev) =>
          prev.map((it) => {
            if (it.id !== item.id) return it;
            const origUrl = it.originalUrl || it.url;
            if (it.originalUrl && it.url !== it.originalUrl) {
              URL.revokeObjectURL(it.url);
            }
            return {
              ...it,
              url: aiUrl,
              blob: aiBlob,
              thumbUrl,
              width: tc.width,
              height: tc.height,
              originalUrl: origUrl,
              aiEnhanced: true,
              aiPrompt: result.prompt,
              meta: it.meta.includes('Improve Gambar') ? it.meta : `${it.meta} · Improve Gambar`,
            };
          })
        );
        showToast('Improve Gambar selesai', 1800);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gagal memproses Improve Gambar', 2400);
      }
    },
    [showToast]
  );

  const handleImportPhoto = useCallback(
    async (file: File) => {
      try {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = Math.min(2048, img.naturalWidth);
        c.height = Math.round((img.naturalHeight / img.naturalWidth) * c.width);
        c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
        const thumbUrl = makeThumbnailUrl(c, 180);
        addMediaItem({
          id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'photo',
          url,
          blob: file,
          thumbUrl,
          name: file.name || `IMP_${makeStamp()}.jpg`,
          mime: file.type || 'image/jpeg',
          width: img.naturalWidth,
          height: img.naturalHeight,
          createdAt: Date.now(),
          meta: `Impor · ${img.naturalWidth}×${img.naturalHeight}`,
        });
        showToast('Foto diimpor ke galeri', 1500);
      } catch {
        showToast('Gagal membaca file gambar');
      }
    },
    [addMediaItem, showToast]
  );

  const handleEnhanceTelephoto = useCallback(
    async (item: MediaItem) => {
      try {
        const srcUrl = item.originalUrl || item.url;
        const img = new Image();
        img.src = srcUrl;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')?.drawImage(img, 0, 0);

        await enhanceTelephoto10x(c, { quality: 'high', zoom: 10 });
        const enhancedBlob = await canvasToBlob(c, 0.96);
        const enhancedUrl = URL.createObjectURL(enhancedBlob);
        const thumbUrl = makeThumbnailUrl(c, 180);

        setMediaItems((prev) =>
          prev.map((it) => {
            if (it.id !== item.id) return it;
            const origUrl = it.originalUrl || it.url;
            if (it.originalUrl && it.url !== it.originalUrl) {
              URL.revokeObjectURL(it.url);
            }
            return {
              ...it,
              url: enhancedUrl,
              blob: enhancedBlob,
              thumbUrl,
              originalUrl: origUrl,
              telephotoEnhanced: true,
              meta: it.meta.includes('10x Tele') ? it.meta : `${it.meta} · 10x Tele`,
            };
          })
        );
        showToast('Rekonstruksi 10x Telephoto selesai', 1800);
      } catch {
        showToast('Gagal memproses 10x Telephoto');
      }
    },
    [showToast]
  );

  const handleDeleteMedia = useCallback((id: string) => {
    setMediaItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) {
        URL.revokeObjectURL(target.url);
        if (target.originalUrl && target.originalUrl !== target.url) {
          URL.revokeObjectURL(target.originalUrl);
        }
        if (target.liveVideoUrl) {
          URL.revokeObjectURL(target.liveVideoUrl);
        }
      }
      return prev.filter((it) => it.id !== id);
    });
  }, []);

  // Touch pinch-to-zoom & tap-to-focus on viewfinder
  const handlePointerDownStage = useCallback(() => {
    if (panelOpen) setPanelOpen(false);
  }, [panelOpen]);

  const handleStageClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setFocusRing({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      key: Date.now(),
    });
  }, []);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchRef.current = { startDist: Math.hypot(dx, dy), startZoom: zoom };
      }
    },
    [zoom]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2 && pinchRef.current) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const ratio = Math.hypot(dx, dy) / Math.max(1, pinchRef.current.startDist);
        void applyZoomValue(pinchRef.current.startZoom * ratio);
      }
    },
    [applyZoomValue]
  );

  const handleTouchEnd = useCallback(() => {
    pinchRef.current = null;
  }, []);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      void applyZoomValue(zoom + delta);
    },
    [applyZoomValue, zoom]
  );

  // Switch between front/back camera
  const handleFlipCamera = useCallback(() => {
    didAutoPickMainRef.current = false;
    setActiveDeviceId(null);
    setFacing((prev) => (prev === 'environment' ? 'user' : 'environment'));
    void applyZoomValue(1);
  }, [applyZoomValue]);

  const handleSelectLens = useCallback(
    (lens: LensEntry) => {
      didAutoPickMainRef.current = true;
      setFacing('environment');
      setActiveDeviceId(lens.deviceId);
      void applyZoomValue(1);
      const label =
        lens.ratio < 0.85
          ? '0.5x Ultra Wide'
          : lens.ratio >= 4
            ? '5x Telephoto'
            : lens.ratio >= 2.2
              ? '3x Telephoto'
              : lens.ratio >= 1.5
                ? '2x'
                : lens.ratio === 1
                  ? lens.label || 'Lensa Utama (1x)'
                  : 'Macro';
      showToast(`Lensa: ${label}`, 1400);
    },
    [applyZoomValue, showToast]
  );

  // Zoom preset chips linked directly to physical lenses when detected
  const zoomPresets = useMemo(() => {
    const ultraLens =
      facing === 'environment' ? lenses.find((l) => l.ratio < 0.85) : undefined;
    const mainLens =
      facing === 'environment' ? lenses.find((l) => l.ratio === 1) : undefined;
    const teleLens =
      facing === 'environment'
        ? lenses.find((l) => l.ratio >= 2.2)
        : undefined;

    const list: Array<{ label: string; value: number; lens?: LensEntry }> = [];
    if (ultraLens) list.push({ label: '0.5', value: 0.5, lens: ultraLens });
    list.push({ label: '1', value: 1, lens: mainLens });
    list.push({ label: '2', value: 2, lens: mainLens });
    if (teleLens) {
      list.push({
        label: teleLens.ratio >= 4 ? '5' : '3',
        value: teleLens.ratio,
        lens: teleLens,
      });
    } else {
      list.push({ label: '3', value: 3 });
    }
    return list;
  }, [facing, lenses]);

  const handleZoomPresetClick = useCallback(
    (preset: { label: string; value: number; lens?: LensEntry }) => {
      if (preset.lens && preset.lens.deviceId !== activeDeviceId) {
        didAutoPickMainRef.current = true;
        setActiveDeviceId(preset.lens.deviceId);
        // Hardware switch gives native focal length; only add digital zoom for 2x crop on main lens
        const digitalTarget = preset.value === 2 && preset.lens.ratio === 1 ? 2 : 1;
        void applyZoomValue(digitalTarget);
        return;
      }
      void applyZoomValue(preset.value);
    },
    [activeDeviceId, applyZoomValue]
  );

  // Preview visual transforms (mirror + software zoom + real-time EIS stabilization)
  const hwApplied = hwZoomRange
    ? Math.max(hwZoomRange.min, Math.min(hwZoomRange.max, zoom))
    : 1;
  const swZoom = Math.max(1, zoom / hwApplied);
  const eisScale = stabOn ? 1.08 : 1;
  const tx = stabOn ? steadySnap.eisOffsetX * 16 : 0;
  const ty = stabOn ? steadySnap.eisOffsetY * 16 : 0;
  const rot = stabOn ? steadySnap.eisRollDeg : 0;
  const mirror = facing === 'user' ? -1 : 1;
  const previewFilter = getPreviewToneFilter(toneLevel, false);

  const ratioStyle = useMemo<React.CSSProperties>(() => {
    if (mode === 'VIDEO') return { width: '100%', height: '100%' };
    const r = RATIOS[rIdx];
    if (r === '1:1') return { aspectRatio: '1 / 1', width: '100%', maxHeight: '72vh' };
    if (r === '16:9') return { aspectRatio: '9 / 16', height: '100%', maxWidth: '100%' };
    return { aspectRatio: '3 / 4', width: '100%', maxHeight: '78vh' };
  }, [mode, rIdx]);

  const lastMedia = mediaItems[0] ?? null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-black text-white select-none">
      {/* Screen torch overlay for front-camera flash */}
      {screenTorch && <div className="pointer-events-none fixed inset-0 z-50 bg-white/92" />}
      {/* Subtle camera shutter dip (no harsh white flash blink) */}
      {flashBurst && (
        <div className="animate-flash-burst pointer-events-none fixed inset-0 z-40 bg-black/60" />
      )}

      {/* Top Liquid Glass Utility Bar */}
      <header className="cam-scrim-top fixed top-0 left-0 right-0 z-30 flex items-center justify-between px-4 pt-3 pb-5">
        <div className="flex items-center gap-2">
          {mode === 'VIDEO' ? (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              className={`flex h-11 w-11 items-center justify-center rounded-full cursor-pointer transition-all ${
                torchOn ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
              }`}
              aria-label="Torch"
            >
              {torchOn ? <Zap className="h-5 w-5" /> : <ZapOff className="h-5 w-5" />}
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                setFlashMode((f) => (f === 'OFF' ? 'AUTO' : f === 'AUTO' ? 'ON' : 'OFF'))
              }
              className={`flex h-11 items-center gap-1 rounded-full px-3 cursor-pointer transition-all ${
                flashMode !== 'OFF' ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
              }`}
              aria-label="Flash"
            >
              {flashMode === 'OFF' ? (
                <ZapOff className="h-4.5 w-4.5" />
              ) : (
                <Zap className="h-4.5 w-4.5" />
              )}
              {flashMode === 'AUTO' && <span className="text-[11px] font-bold">A</span>}
            </button>
          )}

          {mode !== 'VIDEO' && (
            <button
              type="button"
              onClick={() => setTimerSec((t) => TIMER_STEPS[(TIMER_STEPS.indexOf(t as 0 | 3 | 10) + 1) % TIMER_STEPS.length])}
              className={`flex h-11 items-center gap-1 rounded-full px-3 cursor-pointer transition-all ${
                timerSec > 0 ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
              }`}
              aria-label="Timer"
            >
              <Timer className="h-4.5 w-4.5" />
              {timerSec > 0 && <span className="text-[12px] font-bold tabular-nums">{timerSec}s</span>}
            </button>
          )}
        </div>

        {/* Center recording pill OR quick aspect/video pill */}
        {recording ? (
          <div className="cam-rec-bg flex h-10 items-center gap-2 px-4">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF3B30] animate-pulse" />
            <span className="font-mono text-[14px] font-bold tabular-nums">
              {formatDuration(recSec)}
            </span>
          </div>
        ) : mode === 'VIDEO' ? (
          <button
            type="button"
            onClick={() => setVIdx((i) => (i + 1) % vOpts.length)}
            className="cam-glass h-10 rounded-full px-4 text-[12px] font-bold tracking-wide text-white tabular-nums cursor-pointer"
          >
            {currentVideoOpt.label}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setRIdx((i) => (i + 1) % RATIOS.length)}
            className="cam-glass h-10 rounded-full px-4 text-[12px] font-bold tracking-wide text-white tabular-nums cursor-pointer"
          >
            {RATIOS[rIdx]}
          </button>
        )}

        <button
          type="button"
          onClick={() => setPanelOpen((o) => !o)}
          className={`flex h-11 w-11 items-center justify-center rounded-full cursor-pointer transition-all ${
            panelOpen ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
          }`}
          aria-label="Kontrol kamera"
        >
          {panelOpen ? (
            <ChevronDown className="h-5 w-5" />
          ) : (
            <SlidersHorizontal className="h-5 w-5" />
          )}
        </button>
      </header>

      {/* Main Live Viewfinder */}
      <main
        className="flex h-full w-full items-center justify-center bg-black"
        onPointerDown={handlePointerDownStage}
      >
        <div
          ref={stageRef}
          style={ratioStyle}
          onClick={handleStageClick}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onWheel={handleWheel}
          className="relative flex items-center justify-center overflow-hidden bg-zinc-950"
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full object-cover transition-transform duration-75"
            style={{
              transform: `translate3d(${tx}px, ${ty}px, 0) rotate(${rot}deg) scaleX(${mirror * swZoom * eisScale}) scaleY(${swZoom * eisScale})`,
              filter: previewFilter,
            }}
          />

          <GridOverlay visible={gridOn} />

          <HorizonLevel
            visible={stabOn}
            steady={steadySnap}
            stabLabel="STAB"
            needsPermission={needsMotionPerm}
            onRequestPermission={() => {
              void steadyRef.current?.requestPermission();
            }}
          />

          {/* Tap-to-focus ring */}
          {focusRing && (
            <div
              key={focusRing.key}
              className="animate-focus-ring pointer-events-none absolute z-20 h-16 w-16 rounded-2xl border-2 border-[#FFD60A]"
              style={{ left: focusRing.x, top: focusRing.y }}
            />
          )}

          {/* Countdown overlay */}
          {countdown !== null && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/25">
              <span className="text-[92px] font-bold text-white drop-shadow-[0_6px_28px_rgba(0,0,0,0.7)] tabular-nums">
                {countdown}
              </span>
            </div>
          )}

          {/* Processing badge */}
          {busyLabel && (
            <div className="cam-glass pointer-events-none absolute top-20 left-1/2 z-20 -translate-x-1/2 flex items-center gap-2 rounded-full px-4 py-1.5 text-[12px] font-bold text-[#FFD60A]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>{busyLabel}</span>
            </div>
          )}

          {/* Camera error state */}
          {camError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/85 p-6 text-center">
              <div className="cam-panel max-w-xs p-5">
                <p className="text-[15px] font-bold text-white">Kamera tidak tersedia</p>
                <p className="mt-2 text-[13px] text-white/70">{camError}</p>
                <button
                  type="button"
                  onClick={() => void startCamera(facing, activeDeviceId, currentVideoOpt)}
                  className="cam-glass-active mt-4 h-10 rounded-full px-5 text-[13px] font-bold text-[#FFD60A] cursor-pointer"
                >
                  Coba Lagi
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Free offline local Improve Gambar floating HUD */}
      {aiOn && !recording && (
        <div
          className="cam-panel animate-panel-in fixed left-3 right-3 top-[74px] z-30 mx-auto max-w-[420px] px-3.5 py-2.5"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[#FFD60A]">
              <Sparkles className="h-4 w-4" />
              <span>Improve Gambar · Lokal</span>
            </div>
            <button
              type="button"
              onClick={() => void handleRunAiFrame()}
              disabled={aiScanning || !streamReady}
              className="cam-chip cam-chip-active h-7 px-2.5 text-[11px] font-bold text-[#FFD60A] cursor-pointer disabled:opacity-50 flex items-center gap-1"
            >
              {aiScanning && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>{aiScanning ? 'Memproses...' : 'Improve Gambar'}</span>
            </button>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {IMPROVE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setAiPrompt(preset.label)}
                className={`cam-chip h-7 px-2.5 text-[11px] font-semibold cursor-pointer ${
                  aiPrompt === preset.label ? 'cam-chip-active text-[#FFD60A]' : 'text-white/80'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {aiError && <p className="mt-1.5 text-[11px] text-[#FF3B30]">{aiError}</p>}
        </div>
      )}

      {/* Toast message */}
      {toast && (
        <div className="cam-glass pointer-events-none fixed top-[74px] left-1/2 z-40 -translate-x-1/2 rounded-full px-4 py-1.5 text-[12px] font-semibold text-white whitespace-nowrap">
          {toast}
        </div>
      )}

      {/* Streamlined Settings Panel (3x3 Liquid Glass grid) */}
      <SettingsPanel
        visible={panelOpen}
        mode={mode}
        aiOn={aiOn}
        toneLevel={toneLevel}
        stabOn={stabOn}
        teleOn={teleOn}
        liveOn={liveOn}
        nightOn={nightOn}
        burstOn={burstOn}
        gridOn={gridOn}
        soundOn={soundOn}
        onToggleAi={() => {
          setAiOn((v) => {
            const next = !v;
            setAiError(null);
            if (next) {
              setPanelOpen(false);
              showToast('Improve Gambar aktif — jepret atau ketuk Improve Gambar', 1800);
            }
            return next;
          });
        }}
        onCycleTone={() => setToneLevel((t) => ((t + 1) % 4) as ToneLevel)}
        onToggleStab={() => void handleToggleStab()}
        onToggleTele={() => {
          if (mode === 'VIDEO') {
            showToast('10x Telephoto khusus foto');
            return;
          }
          setTeleOn((v) => !v);
        }}
        onToggleLive={() => {
          if (mode !== 'PHOTO') {
            showToast('LIVE khusus mode FOTO');
            return;
          }
          setLiveOn((v) => {
            const next = !v;
            if (next) {
              setNightOn(false);
              setBurstOn(false);
            }
            showToast(next ? 'Live Photo (3s) aktif' : 'Live Photo mati', 1200);
            return next;
          });
        }}
        onToggleNight={() => {
          if (mode !== 'PHOTO') {
            showToast('NIGHT khusus mode FOTO');
            return;
          }
          setNightOn((v) => {
            const next = !v;
            if (next) {
              setBurstOn(false);
              setLiveOn(false);
            }
            return next;
          });
        }}
        onToggleBurst={() => {
          if (mode !== 'PHOTO') {
            showToast('HDR+ khusus mode FOTO');
            return;
          }
          setBurstOn((v) => {
            const next = !v;
            if (next) {
              setNightOn(false);
              setLiveOn(false);
            }
            return next;
          });
        }}
        onToggleGrid={() => setGridOn((v) => !v)}
        onToggleSound={() => setSoundOn((v) => !v)}
        onOpenInfo={() => {
          setPanelOpen(false);
          setInfoOpen(true);
        }}
        lenses={facing === 'environment' ? lenses : []}
        activeDeviceId={activeDeviceId}
        onSelectLens={handleSelectLens}
      />

      {/* Bottom Controls Dock */}
      <footer className="cam-scrim-bottom fixed bottom-0 left-0 right-0 z-20 flex flex-col items-center gap-3 pb-6 pt-8">
        {/* Zoom Dock */}
        <div className="cam-zoom-dock flex items-center gap-1 p-1">
          {zoomPresets.map((p) => {
            const activeLensMatch =
              p.lens && activeDeviceId === p.lens.deviceId && (p.value === p.lens.ratio || (p.value === 1 && zoom < 1.5));
            const active = activeLensMatch || (!p.lens && Math.abs(zoom - p.value) < 0.35) || (p.value === 2 && zoom >= 1.6 && zoom < 2.6);
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => handleZoomPresetClick(p)}
                className={`h-8 min-w-[38px] px-2 text-[12px] font-bold tabular-nums transition-all cursor-pointer ${
                  active ? 'cam-zoom-btn-active text-[#FFD60A]' : 'cam-zoom-btn text-white/85'
                }`}
              >
                {active && zoom > 1.05 && p.value !== 0.5 ? `${formatZoom(zoom)}x` : p.label}
              </button>
            );
          })}
        </div>

        {/* 3 Clean Modes: VIDEO | FOTO | POTRET */}
        <div className="cam-mode-pill flex items-center gap-1 p-1">
          {MODES.map((m) => {
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                disabled={recording}
                onClick={() => {
                  setMode(m);
                  if (m === 'VIDEO') {
                    setTeleOn(false);
                  }
                }}
                className={`h-8 px-4 text-[12px] font-bold tracking-wider transition-all cursor-pointer disabled:opacity-50 ${
                  active ? 'cam-mode-active text-[#FFD60A]' : 'text-white/75 hover:text-white'
                }`}
              >
                {MODE_LABELS[m]}
              </button>
            );
          })}
        </div>

        {/* Shutter Row */}
        <div className="flex w-full max-w-[360px] items-center justify-around px-6">
          {/* Gallery Button (always accessible for viewing/importing) */}
          <button
            type="button"
            onClick={() => setGalleryOpen(true)}
            className="cam-thumb-bg flex h-13 w-13 items-center justify-center overflow-hidden cursor-pointer transition-transform active:scale-95"
            aria-label="Buka galeri"
          >
            {lastMedia ? (
              <img
                src={lastMedia.thumbUrl}
                alt="Terakhir"
                className="h-full w-full object-cover"
              />
            ) : (
              <Images className="h-5 w-5 text-white/80" />
            )}
          </button>

          {/* Main Shutter Button */}
          <button
            type="button"
            onClick={handleShutter}
            disabled={busy || (!streamReady && !recording)}
            className="cam-shutter-ring flex h-[76px] w-[76px] items-center justify-center rounded-full cursor-pointer transition-transform active:scale-95 disabled:opacity-60"
            aria-label={mode === 'VIDEO' ? (recording ? 'Stop rekam' : 'Mulai rekam') : 'Ambil foto'}
          >
            {mode === 'VIDEO' ? (
              recording ? (
                <Square className="h-7 w-7 fill-[#FF3B30] text-[#FF3B30] rounded-sm" />
              ) : (
                <span className="h-[56px] w-[56px] rounded-full bg-[#FF3B30] flex items-center justify-center">
                  <Video className="h-5 w-5 text-white/90" />
                </span>
              )
            ) : (
              <span className="h-[60px] w-[60px] rounded-full bg-white flex items-center justify-center">
                {busy && <Loader2 className="h-6 w-6 animate-spin text-black/60" />}
                {!busy && mode === 'PORTRAIT' && <Camera className="h-5 w-5 text-black/35" />}
              </span>
            )}
          </button>

          {/* Flip Camera Button */}
          <button
            type="button"
            onClick={handleFlipCamera}
            disabled={recording}
            className="cam-glass-circle flex h-13 w-13 items-center justify-center cursor-pointer transition-transform active:scale-95 disabled:opacity-50"
            aria-label="Ganti kamera"
          >
            <RefreshCw className="h-5 w-5 text-white" />
          </button>
        </div>
      </footer>

      {/* Dialogs */}
      <InfoDialog open={infoOpen} info={camInfo} onClose={() => setInfoOpen(false)} />

      <GalleryModal
        open={galleryOpen}
        items={mediaItems}
        initialIndex={0}
        onClose={() => setGalleryOpen(false)}
        onDelete={handleDeleteMedia}
        onEnhanceAi={handleEnhanceAiMediaItem}
        onEnhanceTelephoto={handleEnhanceTelephoto}
        onImportPhoto={handleImportPhoto}
      />
    </div>
  );
};
