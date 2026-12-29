import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera as CameraIcon,
  Loader2,
  MoreHorizontal,
  Play,
  RefreshCw,
  Sparkles,
  Timer,
  X,
  Zap,
} from 'lucide-react';
import {
  ALL_VIDEO_OPTIONS,
  AiSceneAnalysis,
  CameraInfoData,
  CameraMode,
  EsrLevel,
  FlashMode,
  LensEntry,
  LensFacing,
  MediaItem,
  RATIOS,
  StabLevel,
  ToneLevel,
  VideoOption,
} from '../types/camera';
import { applyAiAdjustments, applyPortraitBokeh, enhanceImageData } from '../lib/enhancer';
import { applyToneToImageData, getPreviewToneFilter } from '../lib/tone';
import { mergeFrames } from '../lib/stacker';
import { SteadyMonitor, SteadySnapshot } from '../lib/steady';
import { applySoftwareEsr } from '../lib/aiUpscaler';
import { analyzeFrameWithGemini } from '../lib/aiCam';
import { playRecordTone, playShutterSound } from '../lib/sound';
import {
  canvasToBlob,
  formatDuration,
  formatZoom,
  makeStamp,
  makeThumbnailUrl,
  pickVideoMime,
} from '../lib/gallery';
import { GridOverlay } from './GridOverlay';
import { HorizonLevel } from './HorizonLevel';
import { SettingsPanel } from './SettingsPanel';
import { InfoDialog } from './InfoDialog';
import { GalleryModal } from './GalleryModal';

interface FocusRingState {
  id: number;
  x: number;
  y: number;
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  focusMode?: string[];
}

interface ExtendedTrackSettings extends MediaTrackSettings {
  zoom?: number;
}

type ExtendedConstraint = MediaTrackConstraintSet & {
  zoom?: number;
  torch?: boolean;
  focusMode?: string;
  pointsOfInterest?: Array<{ x: number; y: number }>;
};

const INITIAL_STEADY: SteadySnapshot = {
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

const TONE_SHORT = ['Standar', 'iOS', 'VIVID'] as const;

export const CameraApp: React.FC = () => {
  // Core mode & settings
  const [mode, setMode] = useState<CameraMode>('PHOTO');
  const [lens, setLens] = useState<LensFacing>('environment');
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [devices, setDevices] = useState<LensEntry[]>([]);

  const [flashMode, setFlashMode] = useState<FlashMode>('OFF');
  const [torchOn, setTorchOn] = useState(false);
  const [timerSec, setTimerSec] = useState<0 | 3 | 10>(0);
  const [live, setLive] = useState(false);
  const [toneLevel, setToneLevel] = useState<ToneLevel>(0);
  const [burstOn, setBurstOn] = useState(false);
  const [nightOn, setNightOn] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [maxRes, setMaxRes] = useState(false);
  const [esrLevel, setEsrLevel] = useState<EsrLevel>(0);
  const [stabLevel, setStabLevel] = useState<StabLevel>(0);
  const [gridOn, setGridOn] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [cineFps, setCineFps] = useState<24 | 30>(24);
  const [rIdx, setRIdx] = useState(0);
  const [vOpts, setVOpts] = useState<VideoOption[]>(ALL_VIDEO_OPTIONS);
  const [vIdx, setVIdx] = useState(1);

  // Live Gemini AI Cam HUD state
  const [aiScanning, setAiScanning] = useState(false);
  const [aiScene, setAiScene] = useState<AiSceneAnalysis | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Live stabilizer telemetry state
  const [steadySnap, setSteadySnap] = useState<SteadySnapshot>(INITIAL_STEADY);

  // UI state
  const [panelOpen, setPanelOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [focusRing, setFocusRing] = useState<FocusRingState | null>(null);
  const [flashBurst, setFlashBurst] = useState(false);
  const [shutterBlink, setShutterBlink] = useState(false);
  const [freezeUrl, setFreezeUrl] = useState<string | null>(null);

  // Camera error / readiness
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  // Zoom state
  const [zoomCur, setZoomCur] = useState(1);
  const [hwZoomRange, setHwZoomRange] = useState<{ min: number; max: number } | null>(null);
  const zoomTargetRef = useRef(1);
  const zoomCurRef = useRef(1);
  const zoomRafRef = useRef<number | null>(null);

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);

  // Gallery state
  const [gallery, setGallery] = useState<MediaItem[]>([]);

  // Hardware capabilities for INFO dialog
  const [camInfo, setCamInfo] = useState<CameraInfoData>({
    facingLabel: 'belakang',
    lensText: '-',
    deviceCount: 0,
    activeDeviceLabel: '-',
    zoomMin: 1,
    zoomMax: 10,
    hardwareZoom: false,
    activeWidth: 0,
    activeHeight: 0,
    fpsText: '-',
    maxFps: 30,
    qualText: '-',
    torchOk: false,
    oisOk: false,
    eisOk: true,
    gyroOk: false,
    nightLabel: 'software multi-frame (8 frame)',
    hqLabel: 'aktif (Gemini AI + kontras lokal)',
    esrLabel: 'software detail upscaler (web)',
    rawText: 'tidak dibuka oleh browser',
    extText: 'WebRTC + Canvas + Gemini AI',
    imageCaptureOk: typeof window !== 'undefined' && 'ImageCapture' in window,
  });

  // Refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewfinderRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const recRenderRafRef = useRef<number | null>(null);
  const recStreamRef = useRef<MediaStream | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const pendingJobsRef = useRef(0);
  const startingRecRef = useRef(false);
  const pinchDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef(1);
  const steadyRef = useRef<SteadyMonitor | null>(null);
  const lastFocusNormRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.44 });
  const freezeTimerRef = useRef<number | null>(null);

  const isVideo = mode === 'VIDEO' || mode === 'CINEMA';
  const activeRatio = isVideo ? '16:9' : RATIOS[rIdx];
  const eisActive = stabLevel === 1 || stabLevel === 3 || (stabLevel === 0 && mode === 'CINEMA');

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  // Steady gyroscope + horizon level monitor
  useEffect(() => {
    const sm = new SteadyMonitor();
    steadyRef.current = sm;
    sm.start();
    const unsub = sm.subscribe((snap) => {
      setSteadySnap(snap);
    });
    return () => {
      unsub();
      sm.stop();
    };
  }, []);

  const handleRequestSensorPermission = useCallback(async () => {
    const sm = steadyRef.current;
    if (!sm) return;
    const status = await sm.requestPermission();
    if (status === 'granted') {
      showToast('Sensor giroskop & level horizon aktif');
    } else {
      showToast('Izin sensor gerak ditolak; EIS digital tetap dipakai');
    }
  }, [showToast]);

  // Capture freeze frame before stream switch
  const captureFreezeFrame = useCallback(() => {
    const v = videoRef.current;
    if (!v || v.videoWidth <= 0 || v.videoHeight <= 0) return;
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', 0.65);
      setFreezeUrl(url);
      if (freezeTimerRef.current) window.clearTimeout(freezeTimerRef.current);
      freezeTimerRef.current = window.setTimeout(() => setFreezeUrl(null), 1500);
    } catch {
      // ignore
    }
  }, []);

  // Apply zoom ratio (hardware if supported, else digital CSS scale)
  const applyZoomImmediate = useCallback(
    (ratio: number) => {
      const clamped = Math.max(
        hwZoomRange ? hwZoomRange.min : 1,
        Math.min(ratio, hwZoomRange ? Math.max(hwZoomRange.max, 10) : 10)
      );
      zoomCurRef.current = clamped;
      setZoomCur(clamped);

      const track = streamRef.current?.getVideoTracks()[0];
      if (track && hwZoomRange) {
        const hwVal = Math.max(hwZoomRange.min, Math.min(clamped, hwZoomRange.max));
        track
          .applyConstraints({ advanced: [{ zoom: hwVal } as ExtendedConstraint] })
          .catch(() => {});
      }
    },
    [hwZoomRange]
  );

  // Smooth zoom tick
  const zoomTo = useCallback(
    (target: number) => {
      const minZ = hwZoomRange ? Math.min(hwZoomRange.min, 1) : 1;
      const maxZ = hwZoomRange ? Math.max(hwZoomRange.max, 10) : 10;
      zoomTargetRef.current = Math.max(minZ, Math.min(target, maxZ));

      if (zoomRafRef.current != null) return;
      const step = () => {
        const d = zoomTargetRef.current - zoomCurRef.current;
        const next = Math.abs(d) < 0.004 ? zoomTargetRef.current : zoomCurRef.current + d * 0.18;
        applyZoomImmediate(next);
        if (Math.abs(zoomTargetRef.current - next) >= 0.004) {
          zoomRafRef.current = requestAnimationFrame(step);
        } else {
          zoomRafRef.current = null;
        }
      };
      zoomRafRef.current = requestAnimationFrame(step);
    },
    [applyZoomImmediate, hwZoomRange]
  );

  // Digital scale factor applied on top of hardware zoom (+ subtle overscan when EIS is active)
  const digitalScale = useMemo(() => {
    const base = hwZoomRange
      ? zoomCur > hwZoomRange.max
        ? zoomCur / hwZoomRange.max
        : 1
      : Math.max(1, zoomCur);
    return eisActive ? base * 1.08 : base;
  }, [eisActive, hwZoomRange, zoomCur]);

  // Dynamic zoom presets
  const zoomPresets = useMemo(() => {
    const minZ = hwZoomRange ? hwZoomRange.min : 1;
    const maxZ = hwZoomRange ? Math.max(hwZoomRange.max, 10) : 10;
    const set = new Set<number>([1]);
    if (lens === 'environment' && minZ <= 0.65) set.add(0.5);
    if (maxZ >= 2) set.add(2);
    if (maxZ >= 5) set.add(5);
    if (maxZ >= 10) set.add(10);
    return Array.from(set).sort((a, b) => a - b);
  }, [hwZoomRange, lens]);

  const activeZoomIdx = useMemo(() => {
    let idx = 0;
    zoomPresets.forEach((r, i) => {
      if (r <= zoomCur * 1.03) idx = i;
    });
    return idx;
  }, [zoomPresets, zoomCur]);

  // Start / rebind camera stream
  useEffect(() => {
    let cancelled = false;

    const stopCurrent = () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };

    const start = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraReady(false);
        setCameraError('Browser tidak mendukung akses kamera.');
        return;
      }

      setCameraError(null);

      const targetOpt = mode === 'VIDEO' ? vOpts[vIdx] ?? ALL_VIDEO_OPTIONS[1] : null;
      const desiredW = targetOpt ? targetOpt.width : maxRes ? 3840 : isVideo ? 1920 : 1920;
      const desiredH = targetOpt ? targetOpt.height : maxRes ? 2160 : isVideo ? 1080 : 1440;
      const desiredFps = mode === 'CINEMA' ? cineFps : targetOpt ? targetOpt.fps : 30;

      const videoConstraints: MediaTrackConstraints = activeDeviceId
        ? {
            deviceId: { exact: activeDeviceId },
            width: { ideal: desiredW },
            height: { ideal: desiredH },
            frameRate: { ideal: desiredFps },
          }
        : {
            facingMode: { ideal: lens },
            width: { ideal: desiredW },
            height: { ideal: desiredH },
            frameRate: { ideal: desiredFps },
          };

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: isVideo || live,
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: false,
          });
        } catch (err) {
          if (cancelled) return;
          setCameraReady(false);
          const msg =
            err instanceof DOMException && err.name === 'NotAllowedError'
              ? 'Izin kamera ditolak. Izinkan akses kamera di browser Anda lalu coba lagi.'
              : err instanceof DOMException && err.name === 'NotFoundError'
                ? 'Perangkat kamera tidak ditemukan pada perangkat ini.'
                : 'Gagal membuka kamera. Pastikan tidak sedang dipakai aplikasi lain.';
          setCameraError(msg);
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      stopCurrent();
      streamRef.current = stream;

      const videoEl = videoRef.current;
      if (videoEl) {
        videoEl.srcObject = stream;
        try {
          await videoEl.play();
        } catch {
          // autoplay may require gesture
        }
      }

      setCameraReady(true);
      setTorchOn(false);
      setFreezeUrl((prev) => {
        if (prev) {
          if (freezeTimerRef.current) window.clearTimeout(freezeTimerRef.current);
          freezeTimerRef.current = window.setTimeout(() => setFreezeUrl(null), 120);
        }
        return prev;
      });

      const track = stream.getVideoTracks()[0];
      const settings = (track.getSettings?.() ?? {}) as ExtendedTrackSettings;
      const caps = (track.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;

      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        setHwZoomRange({ min: caps.zoom.min, max: caps.zoom.max });
      } else {
        setHwZoomRange(null);
      }

      zoomCurRef.current = 1;
      zoomTargetRef.current = 1;
      setZoomCur(1);

      let lensList: LensEntry[] = [];
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        const vids = all.filter((d) => d.kind === 'videoinput');
        lensList = vids.map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `Kamera ${i + 1}`,
          ratio: i === 0 ? 1 : 0.5 + i * 0.5,
        }));
        setDevices(lensList);
      } catch {
        // ignore
      }

      const maxW = caps.width?.max ?? settings.width ?? 1920;
      const maxH = caps.height?.max ?? settings.height ?? 1080;
      const maxFps = caps.frameRate?.max ?? settings.frameRate ?? 30;
      const minFps = caps.frameRate?.min ?? 15;

      const filteredVOpts = ALL_VIDEO_OPTIONS.filter(
        (opt) => opt.height <= Math.max(maxH, 720) && opt.fps <= Math.max(maxFps, 30)
      );
      const nextVOpts =
        filteredVOpts.length > 0 ? filteredVOpts : [ALL_VIDEO_OPTIONS[0], ALL_VIDEO_OPTIONS[1]];
      setVOpts(nextVOpts);
      setVIdx((prev) => (prev < nextVOpts.length ? prev : Math.min(1, nextVOpts.length - 1)));

      const activeDev = lensList.find((d) => d.deviceId === settings.deviceId);
      const qualParts: string[] = [];
      if (maxH >= 720) qualParts.push('HD');
      if (maxH >= 1080) qualParts.push('FHD');
      if (maxH >= 2160) qualParts.push('4K');

      setCamInfo({
        facingLabel: lens === 'environment' ? 'belakang' : 'depan',
        lensText: lensList.length > 0 ? `${lensList.length} input` : '-',
        deviceCount: lensList.length,
        activeDeviceLabel: activeDev?.label || track.label || '-',
        zoomMin: caps.zoom?.min ?? 1,
        zoomMax: caps.zoom ? Math.max(caps.zoom.max, 10) : 10,
        hardwareZoom: Boolean(caps.zoom && caps.zoom.max > caps.zoom.min),
        activeWidth: settings.width ?? maxW,
        activeHeight: settings.height ?? maxH,
        fpsText: `${Math.round(minFps)}–${Math.round(maxFps)} fps`,
        maxFps: Math.round(maxFps),
        qualText: qualParts.length > 0 ? qualParts.join(', ') : `${maxW}x${maxH}`,
        torchOk: Boolean(caps.torch),
        oisOk: Boolean(steadyRef.current?.available),
        eisOk: true,
        gyroOk: Boolean(steadyRef.current?.available),
        nightLabel: 'software multi-frame (8 frame)',
        hqLabel: 'aktif (Gemini AI + kontras lokal)',
        esrLabel: 'software detail upscaler (web)',
        rawText: 'tidak dibuka oleh browser',
        extText: 'WebRTC + Canvas + Gemini AI',
        imageCaptureOk: typeof window !== 'undefined' && 'ImageCapture' in window,
      });
    };

    void start();

    return () => {
      cancelled = true;
      stopCurrent();
    };
  }, [lens, activeDeviceId, mode, isVideo, live, maxRes, cineFps, vIdx, retryTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (countdownTimerRef.current) window.clearTimeout(countdownTimerRef.current);
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (freezeTimerRef.current) window.clearTimeout(freezeTimerRef.current);
      if (zoomRafRef.current != null) cancelAnimationFrame(zoomRafRef.current);
      if (recRenderRafRef.current != null) cancelAnimationFrame(recRenderRafRef.current);
    };
  }, []);

  // Compute crop rectangle inside video to match activeRatio + zoom/EIS overscan
  const getCropRect = useCallback(
    (vw: number, vh: number) => {
      let targetAspect = 3 / 4;
      if (activeRatio === '16:9') targetAspect = 9 / 16;
      else if (activeRatio === '1:1') targetAspect = 1;

      const videoAspect = vw / vh;
      if (videoAspect > 1.05) {
        if (activeRatio === '16:9') targetAspect = 16 / 9;
        else if (activeRatio === '4:3') targetAspect = 4 / 3;
        else targetAspect = 1;
      }

      let cropW = vw;
      let cropH = vh;
      if (videoAspect > targetAspect) {
        cropW = vh * targetAspect;
      } else {
        cropH = vw / targetAspect;
      }

      cropW /= digitalScale;
      cropH /= digitalScale;

      let sx = (vw - cropW) / 2;
      let sy = (vh - cropH) / 2;

      // Apply EIS counter-shift within overscan margin
      if (eisActive && steadyRef.current?.available) {
        const marginX = Math.max(0, (vw - cropW) / 2);
        const marginY = Math.max(0, (vh - cropH) / 2);
        sx += steadyRef.current.eisOffsetX * Math.min(marginX, cropW * 0.04);
        sy += steadyRef.current.eisOffsetY * Math.min(marginY, cropH * 0.04);
      }

      sx = Math.max(0, Math.min(vw - cropW, sx));
      sy = Math.max(0, Math.min(vh - cropH, sy));

      return { sx, sy, sw: cropW, sh: cropH };
    },
    [activeRatio, digitalScale, eisActive]
  );

  // Grab a single frame from video into a canvas
  const grabFrameCanvas = useCallback((): HTMLCanvasElement | null => {
    const v = videoRef.current;
    if (!v || v.videoWidth <= 0 || v.videoHeight <= 0) return null;

    const { sx, sy, sw, sh } = getCropRect(v.videoWidth, v.videoHeight);
    const outW = Math.round(sw);
    const outH = Math.round(sh);
    if (outW <= 0 || outH <= 0) return null;

    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    if (!ctx) return null;

    if (lens === 'user') {
      ctx.translate(outW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, outW, outH);
    return c;
  }, [getCropRect, lens]);

  const setBusyDelta = useCallback((delta: number, message?: string) => {
    pendingJobsRef.current = Math.max(0, pendingJobsRef.current + delta);
    if (pendingJobsRef.current === 0) {
      setBusyMsg(null);
    } else if (message) {
      setBusyMsg(message);
    }
  }, []);

  const addGalleryItem = useCallback((item: MediaItem) => {
    setGallery((prev) => [item, ...prev]);
  }, []);

  const handleDeleteGalleryItem = useCallback((id: string) => {
    setGallery((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) {
        URL.revokeObjectURL(target.url);
        if (target.liveVideoUrl) URL.revokeObjectURL(target.liveVideoUrl);
      }
      return prev.filter((it) => it.id !== id);
    });
  }, []);

  // Live Gemini AI Cam scene analyzer
  const handleScanScene = useCallback(async () => {
    if (!cameraReady || aiScanning) return;
    const fc = grabFrameCanvas();
    if (!fc) {
      showToast('Kamera belum siap untuk analisis AI');
      return;
    }
    setAiScanning(true);
    setAiError(null);
    try {
      const result = await analyzeFrameWithGemini(fc, mode);
      setAiScene(result);
      showToast(`AI: ${result.scene} · ${result.lighting}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Analisis Gemini gagal.';
      setAiError(msg);
      showToast(msg);
    } finally {
      setAiScanning(false);
    }
  }, [aiScanning, cameraReady, grabFrameCanvas, mode, showToast]);

  // Apply Gemini scene recommendations to live camera controls
  const handleApplyAiSuggestion = useCallback(() => {
    if (!aiScene) return;
    setToneLevel(aiScene.recommendedTone);
    if (mode === 'PHOTO' || mode === 'PORTRAIT') {
      if (aiScene.recommendedNight) {
        setMode('PHOTO');
        setNightOn(true);
        setLive(false);
      } else if (aiScene.recommendedPortrait && mode !== 'PORTRAIT') {
        captureFreezeFrame();
        setMode('PORTRAIT');
        setNightOn(false);
      } else {
        setNightOn(false);
      }
    }
    showToast(
      `Diterapkan: Tone ${TONE_SHORT[aiScene.recommendedTone]}${
        aiScene.recommendedNight ? ' + NIGHT' : aiScene.recommendedPortrait ? ' + POTRET' : ''
      }`
    );
  }, [aiScene, captureFreezeFrame, mode, showToast]);

  // Re-analyze an existing gallery photo with Gemini
  const handleReanalyzeMediaItem = useCallback(
    async (item: MediaItem): Promise<AiSceneAnalysis | null> => {
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Gagal memuat gambar'));
          el.src = item.url;
        });
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0);

        const analysis = await analyzeFrameWithGemini(c, 'PHOTO');
        setGallery((prev) =>
          prev.map((entry) => (entry.id === item.id ? { ...entry, aiAnalysis: analysis } : entry))
        );
        showToast(`AI: ${analysis.scene} · ${analysis.lighting}`);
        return analysis;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal menganalisis foto';
        showToast(msg);
        return null;
      }
    },
    [showToast]
  );

  // Capture photo (single / HDR+ / Night / Live / Portrait / Gemini AI Cam auto-tuning / ESR)
  const executeCapturePhoto = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !cameraReady || v.videoWidth <= 0) {
      showToast('Kamera belum siap');
      return;
    }

    const useLive = live && mode === 'PHOTO';
    const useBurst = (burstOn || nightOn) && mode === 'PHOTO' && !useLive;
    const zShot = zoomCurRef.current;
    const curTone = toneLevel;
    const curAi = aiOn;
    const curNight = nightOn;
    const curEsr = esrLevel;
    const isPortrait = mode === 'PORTRAIT';

    playShutterSound(soundOn);
    setShutterBlink(true);
    window.setTimeout(() => setShutterBlink(false), 150);

    if (flashMode === 'ON' || flashMode === 'AUTO') {
      setFlashBurst(true);
      window.setTimeout(() => setFlashBurst(false), 220);
    }

    if (stabLevel > 0 && steadyRef.current?.available && !useLive) {
      setBusyDelta(1, 'Menunggu kamera stabil…');
      await steadyRef.current.whenSteady(700, true);
      setBusyDelta(-1);
    }

    // Optional Live Photo clip (~2.2s)
    let liveBlobPromise: Promise<Blob | null> | null = null;
    if (useLive && streamRef.current && typeof MediaRecorder !== 'undefined') {
      const mime = pickVideoMime();
      liveBlobPromise = new Promise((resolve) => {
        try {
          const rec = new MediaRecorder(
            streamRef.current!,
            mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined
          );
          const chunks: BlobPart[] = [];
          rec.ondataavailable = (ev) => {
            if (ev.data.size > 0) chunks.push(ev.data);
          };
          rec.onstop = () => {
            resolve(chunks.length > 0 ? new Blob(chunks, { type: mime || 'video/webm' }) : null);
          };
          rec.start();
          window.setTimeout(() => {
            if (rec.state !== 'inactive') rec.stop();
          }, 2200);
        } catch {
          resolve(null);
        }
      });
    }

    // Burst / Night multi-frame stacking
    if (useBurst) {
      const count = curNight ? 8 : 6;
      setBusyDelta(1, `Tahan perangkat diam…  0/${count}`);
      const frames: ImageData[] = [];
      let baseCanvas: HTMLCanvasElement | null = null;

      for (let i = 0; i < count; i++) {
        await steadyRef.current?.whenSteady(curNight ? 500 : 350, stabLevel > 0);
        const fc = grabFrameCanvas();
        if (fc) {
          if (!baseCanvas) baseCanvas = fc;
          const ctx = fc.getContext('2d');
          if (ctx) frames.push(ctx.getImageData(0, 0, fc.width, fc.height));
        }
        setBusyMsg(`Tahan perangkat diam…  ${i + 1}/${count}`);
        await new Promise((r) => window.setTimeout(r, 90));
      }

      if (!baseCanvas || frames.length === 0) {
        setBusyDelta(-1);
        showToast('Gagal mengambil foto');
        return;
      }

      setBusyMsg('Menggabungkan foto…');
      await new Promise((r) => window.setTimeout(r, 16));

      try {
        const merged = mergeFrames(frames);
        const ok = merged !== null;
        const ctx = baseCanvas.getContext('2d');
        let aiResult: AiSceneAnalysis | undefined;

        if (ctx) {
          const working = merged ?? frames[0];
          if (curAi) {
            setBusyMsg('Gemini AI mengoptimalkan…');
            ctx.putImageData(working, 0, 0);
            try {
              aiResult = await analyzeFrameWithGemini(baseCanvas, mode);
              setAiScene(aiResult);
              setAiError(null);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Gemini tidak tersedia';
              setAiError(msg);
              showToast(`AI: ${msg}`);
            }
          }

          enhanceImageData(working, {
            toneLevel: curTone > 0 ? curTone : aiResult?.recommendedTone ?? 0,
            enhance: true,
            strength: ok ? 1.6 : aiResult?.sharpnessAdjust ?? 1,
            night: curNight || Boolean(aiResult?.recommendedNight),
          });
          if (aiResult) {
            applyAiAdjustments(working, aiResult);
          }
          ctx.putImageData(working, 0, 0);
        }

        if (curEsr === 1 || curEsr === 2) {
          applySoftwareEsr(baseCanvas, zShot, curEsr, (d, t) => {
            setBusyMsg(`ESR ${d}/${t} …`);
          });
        }

        const blob = await canvasToBlob(baseCanvas, 0.96);
        const stamp = makeStamp();
        const item: MediaItem = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'photo',
          url: URL.createObjectURL(blob),
          blob,
          thumbUrl: makeThumbnailUrl(baseCanvas),
          name: `IMG_${stamp}.jpg`,
          mime: 'image/jpeg',
          width: baseCanvas.width,
          height: baseCanvas.height,
          createdAt: Date.now(),
          aiAnalysis: aiResult,
          meta: `${baseCanvas.width}x${baseCanvas.height} (${curNight ? 'NIGHT' : 'HDR+'} ${frames.length} frame)${
            aiResult ? ` · ${aiResult.scene}` : ''
          }`,
        };
        addGalleryItem(item);
        showToast(`Foto tersimpan ${item.meta}`);
      } catch (e) {
        showToast(`Gagal menyimpan: ${(e as Error).message}`);
      } finally {
        setBusyDelta(-1);
      }
      return;
    }

    // Single photo capture
    const canvas = grabFrameCanvas();
    if (!canvas) {
      showToast('Gagal mengambil foto');
      return;
    }

    setBusyDelta(1, curAi ? 'Gemini AI menganalisis…' : 'Memproses foto…');
    await new Promise((r) => window.setTimeout(r, 16));

    try {
      const ctx = canvas.getContext('2d');
      let aiResult: AiSceneAnalysis | undefined;

      if (ctx) {
        if (curAi) {
          try {
            aiResult = await analyzeFrameWithGemini(canvas, mode);
            setAiScene(aiResult);
            setAiError(null);
            setBusyMsg(`Optimasi ${aiResult.scene}…`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Gemini tidak tersedia';
            setAiError(msg);
            showToast(`AI: ${msg}`);
          }
        }

        if (isPortrait || aiResult?.recommendedPortrait) {
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          copy.getContext('2d')?.drawImage(canvas, 0, 0);
          applyPortraitBokeh(ctx, copy, lastFocusNormRef.current.x, lastFocusNormRef.current.y);
        }

        const effectiveTone = curTone > 0 ? curTone : aiResult?.recommendedTone ?? 0;
        const doEnhance = curAi || Boolean(aiResult?.recommendedEnhance);
        if (effectiveTone > 0 || doEnhance || aiResult) {
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          enhanceImageData(img, {
            toneLevel: effectiveTone,
            enhance: doEnhance,
            strength: aiResult?.sharpnessAdjust ?? 1,
            night: Boolean(aiResult?.recommendedNight),
          });
          if (aiResult) {
            applyAiAdjustments(img, aiResult);
          }
          ctx.putImageData(img, 0, 0);
        }

        if ((curEsr === 1 || curEsr === 2) && !useLive) {
          applySoftwareEsr(canvas, zShot, curEsr, (d, t) => {
            setBusyMsg(`ESR ${d}/${t} …`);
          });
        }
      }

      const blob = await canvasToBlob(canvas, 0.96);
      const liveBlob = liveBlobPromise ? await liveBlobPromise : null;
      const stamp = makeStamp();
      const isLiveResult = Boolean(liveBlob);
      const item: MediaItem = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: isLiveResult ? 'live' : 'photo',
        url: URL.createObjectURL(blob),
        blob,
        liveVideoBlob: liveBlob ?? undefined,
        liveVideoUrl: liveBlob ? URL.createObjectURL(liveBlob) : undefined,
        thumbUrl: makeThumbnailUrl(canvas),
        name: isLiveResult ? `MVIMG_${stamp}.jpg` : `IMG_${stamp}.jpg`,
        mime: 'image/jpeg',
        width: canvas.width,
        height: canvas.height,
        createdAt: Date.now(),
        aiAnalysis: aiResult,
        meta: `${canvas.width}x${canvas.height}${aiResult ? ` · ${aiResult.scene}` : ''}${
          isLiveResult ? ' · LIVE' : ''
        }${isPortrait ? ' · POTRET' : ''}`,
      };
      addGalleryItem(item);
      showToast(
        aiResult
          ? `Foto AI tersimpan (${aiResult.scene})`
          : `Foto tersimpan ${canvas.width}x${canvas.height}`
      );
    } catch (e) {
      showToast(`Gagal menyimpan: ${(e as Error).message}`);
    } finally {
      setBusyDelta(-1);
    }
  }, [
    addGalleryItem,
    aiOn,
    burstOn,
    cameraReady,
    esrLevel,
    flashMode,
    grabFrameCanvas,
    live,
    mode,
    nightOn,
    setBusyDelta,
    showToast,
    soundOn,
    stabLevel,
    toneLevel,
  ]);

  // Stop recording video
  const stopRecording = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (recRenderRafRef.current != null) {
      cancelAnimationFrame(recRenderRafRef.current);
      recRenderRafRef.current = null;
    }
  }, []);

  // Start recording video / cinema with real-time Tone LUT + EIS stabilization canvas pipeline
  const startRecording = useCallback(() => {
    const v = videoRef.current;
    const rawStream = streamRef.current;
    if (!v || !rawStream || v.videoWidth <= 0) {
      showToast('Kamera belum siap');
      return;
    }

    const isCine = mode === 'CINEMA';
    const opt = isCine
      ? { label: `CINE·${cineFps}`, width: 1920, height: 1080, fps: cineFps, mbps: 20 }
      : vOpts[vIdx] ?? ALL_VIDEO_OPTIONS[1];
    const lutLevel = isCine ? 3 : toneLevel;

    const mime = pickVideoMime();
    const useCanvasPipeline = lutLevel > 0 || eisActive || digitalScale > 1.01 || lens === 'user';
    let targetStream: MediaStream;

    if (useCanvasPipeline && 'captureStream' in HTMLCanvasElement.prototype) {
      const c = document.createElement('canvas');
      const { sw, sh } = getCropRect(v.videoWidth, v.videoHeight);
      const scale = Math.min(1, 1280 / Math.max(sw, sh));
      c.width = Math.max(320, Math.round(sw * scale));
      c.height = Math.max(240, Math.round(sh * scale));
      const ctx = c.getContext('2d', { willReadFrequently: lutLevel > 0 });

      const drawFrame = () => {
        if (!ctx || !videoRef.current) return;
        const rect = getCropRect(videoRef.current.videoWidth, videoRef.current.videoHeight);
        ctx.save();
        ctx.translate(c.width / 2, c.height / 2);
        if (eisActive && steadyRef.current?.available) {
          ctx.rotate((steadyRef.current.eisRollDeg * Math.PI) / 180);
        }
        if (lens === 'user') {
          ctx.scale(-1, 1);
        }
        const drawScale = eisActive ? 1.04 : 1;
        ctx.drawImage(
          videoRef.current,
          rect.sx,
          rect.sy,
          rect.sw,
          rect.sh,
          (-c.width * drawScale) / 2,
          (-c.height * drawScale) / 2,
          c.width * drawScale,
          c.height * drawScale
        );
        ctx.restore();

        if (lutLevel > 0) {
          const img = ctx.getImageData(0, 0, c.width, c.height);
          applyToneToImageData(img, lutLevel);
          ctx.putImageData(img, 0, 0);
        }
        recRenderRafRef.current = requestAnimationFrame(drawFrame);
      };
      drawFrame();

      const canvasStream = c.captureStream(opt.fps);
      rawStream.getAudioTracks().forEach((at) => canvasStream.addTrack(at));
      targetStream = canvasStream;
      recStreamRef.current = canvasStream;
    } else {
      targetStream = rawStream;
      recStreamRef.current = null;
    }

    try {
      const recorder = new MediaRecorder(
        targetStream,
        mime
          ? { mimeType: mime, videoBitsPerSecond: Math.min(opt.mbps * 1_000_000, 12_000_000) }
          : undefined
      );
      recorderRef.current = recorder;
      const chunks: BlobPart[] = [];
      const startTime = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = () => {
        if (recRenderRafRef.current != null) {
          cancelAnimationFrame(recRenderRafRef.current);
          recRenderRafRef.current = null;
        }
        if (recStreamRef.current) {
          recStreamRef.current.getVideoTracks().forEach((t) => t.stop());
          recStreamRef.current = null;
        }
        setIsRecording(false);
        setRecSec(0);
        recorderRef.current = null;
        playRecordTone('stop', soundOn);

        if (chunks.length === 0) {
          showToast('Gagal merekam video');
          return;
        }

        const outMime = mime || 'video/webm';
        const ext = outMime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: outMime });
        const url = URL.createObjectURL(blob);
        const dur = Math.max(1, Math.round((Date.now() - startTime) / 1000));
        const thumbUrl = videoRef.current ? makeThumbnailUrl(videoRef.current) : '';
        const item: MediaItem = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'video',
          url,
          blob,
          thumbUrl,
          name: `VID_${makeStamp()}.${ext}`,
          mime: outMime,
          width: v.videoWidth,
          height: v.videoHeight,
          createdAt: Date.now(),
          meta: `${opt.label} · ${formatDuration(dur)}${isCine ? ' · FILM' : ''}${
            eisActive ? ' · EIS' : ''
          }`,
        };
        addGalleryItem(item);
        showToast(`Video tersimpan ${v.videoWidth}x${v.videoHeight}`);
      };

      recorder.start(250);
      setIsRecording(true);
      setRecSec(0);
      recTimerRef.current = window.setInterval(() => {
        setRecSec(Math.floor((Date.now() - startTime) / 1000));
      }, 250);
    } catch {
      showToast('Gagal merekam video');
      if (recRenderRafRef.current != null) {
        cancelAnimationFrame(recRenderRafRef.current);
        recRenderRafRef.current = null;
      }
    }
  }, [
    addGalleryItem,
    cineFps,
    digitalScale,
    eisActive,
    getCropRect,
    lens,
    mode,
    showToast,
    soundOn,
    toneLevel,
    vIdx,
    vOpts,
  ]);

  const toggleRecording = useCallback(() => {
    if (startingRecRef.current) return;
    if (isRecording) {
      stopRecording();
      return;
    }
    playRecordTone('start', soundOn);
    startingRecRef.current = true;
    window.setTimeout(
      () => {
        startingRecRef.current = false;
        startRecording();
      },
      soundOn ? 220 : 0
    );
  }, [isRecording, soundOn, startRecording, stopRecording]);

  const runCountdown = useCallback(
    (n: number) => {
      if (n <= 0) {
        setCountdown(null);
        void executeCapturePhoto();
        return;
      }
      setCountdown(n);
      countdownTimerRef.current = window.setTimeout(() => runCountdown(n - 1), 1000);
    },
    [executeCapturePhoto]
  );

  const handleShutter = useCallback(() => {
    if (countdown !== null) {
      if (countdownTimerRef.current) window.clearTimeout(countdownTimerRef.current);
      setCountdown(null);
      return;
    }
    if (isVideo) {
      toggleRecording();
      return;
    }
    if (timerSec === 0) void executeCapturePhoto();
    else runCountdown(timerSec);
  }, [countdown, executeCapturePhoto, isVideo, runCountdown, timerSec, toggleRecording]);

  const handleSelectMode = (nextMode: CameraMode) => {
    if (isRecording || nextMode === mode) return;
    captureFreezeFrame();
    setMode(nextMode);
    if (nextMode === 'CINEMA') {
      showToast('CINEMA: film 24 fps, warna sinematik, stabilisasi EIS aktif');
    }
  };

  const handleFlip = () => {
    if (isRecording) return;
    captureFreezeFrame();
    if (devices.length > 1) {
      const idx = devices.findIndex((d) => d.deviceId === activeDeviceId);
      const next = devices[(idx + 1) % devices.length];
      setActiveDeviceId(next.deviceId);
      setLens((prev) => (prev === 'environment' ? 'user' : 'environment'));
    } else {
      setActiveDeviceId(null);
      setLens((prev) => (prev === 'environment' ? 'user' : 'environment'));
    }
  };

  const handleFlash = () => {
    if (isVideo) {
      const next = !torchOn;
      setTorchOn(next);
      const track = streamRef.current?.getVideoTracks()[0];
      if (track && camInfo.torchOk) {
        track.applyConstraints({ advanced: [{ torch: next } as ExtendedConstraint] }).catch(() => {});
      }
      showToast(next ? 'Torch: Hidup' : 'Torch: Mati');
    } else {
      const next: FlashMode = flashMode === 'OFF' ? 'AUTO' : flashMode === 'AUTO' ? 'ON' : 'OFF';
      setFlashMode(next);
      showToast(
        next === 'AUTO' ? 'Flash: Otomatis' : next === 'ON' ? 'Flash: Hidup' : 'Flash: Mati'
      );
    }
  };

  const handleRes = () => {
    if (isRecording) return;
    if (mode === 'VIDEO') {
      setVIdx((i) => (i + 1) % vOpts.length);
    } else if (mode === 'CINEMA') {
      setCineFps((f) => (f === 24 ? 30 : 24));
    } else {
      setRIdx((i) => (i + 1) % RATIOS.length);
    }
  };

  const resLabel =
    mode === 'VIDEO'
      ? vOpts[vIdx]?.label ?? 'FHD·30'
      : mode === 'CINEMA'
        ? `CINE·${cineFps}`
        : RATIOS[rIdx];

  const handleTimer = () => {
    const next = timerSec === 0 ? 3 : timerSec === 3 ? 10 : 0;
    setTimerSec(next);
    showToast(next === 0 ? 'Timer mati' : `Timer ${next} detik`);
  };

  // Settings panel handlers
  const handleToggleLive = () => {
    if (mode !== 'PHOTO') {
      showToast('Foto Live hanya di mode Foto');
      return;
    }
    const next = !live;
    setLive(next);
    if (next) {
      setBurstOn(false);
      setNightOn(false);
    }
    showToast(next ? 'Live aktif (AI & MAX disesuaikan)' : 'Live mati');
  };

  const handleToggleAi = () => {
    const next = !aiOn;
    setAiOn(next);
    setAiError(null);
    if (!next) setAiScene(null);
    showToast(
      next
        ? 'AI Cam aktif: Gemini siap menganalisis & mengoptimalkan foto'
        : 'AI Cam mati'
    );
  };

  const handleCycleTone = () => {
    const next = ((toneLevel + 1) % 3) as ToneLevel;
    setToneLevel(next);
    showToast(
      [
        'Tone standar',
        'Tone iPhone (diterapkan ke hasil simpan)',
        'Tone VIVID: warna pekat & kontras tegas',
      ][next]
    );
  };

  const handleCycleStab = () => {
    if (isRecording) return;
    const next = ((stabLevel + 1) % 4) as StabLevel;
    setStabLevel(next);

    // Trigger iOS Safari permission request inside user gesture when turning stabilizer ON
    if (next > 0 && steadyRef.current?.needsPermissionGesture()) {
      void handleRequestSensorPermission();
    } else {
      const g = steadyRef.current?.available ? 'giroskop + horizon aktif' : 'EIS digital aktif';
      showToast(
        [
          'Stabilisasi mati',
          `OIS+EIS aktif (${g})`,
          `OIS aktif (${steadyRef.current?.available ? 'shutter tunggu stabil' : 'sensor gerak'})`,
          'EIS aktif (damping tremor + overscan)',
        ][next]
      );
    }
  };

  const handleToggleNight = () => {
    if (mode !== 'PHOTO') {
      showToast('NIGHT hanya di mode Foto');
      return;
    }
    const next = !nightOn;
    setNightOn(next);
    if (next) setLive(false);
    showToast(next ? 'NIGHT software: 8 foto digabung. Tahan perangkat diam' : 'Night mati');
  };

  const handleToggleBurst = () => {
    if (mode !== 'PHOTO') {
      showToast('HDR+ hanya di mode Foto');
      return;
    }
    const next = !burstOn;
    setBurstOn(next);
    if (next) setLive(false);
    showToast(next ? 'HDR+ aktif: 6 foto digabung. Tahan perangkat diam' : 'HDR+ mati');
  };

  const handleCycleEsr = () => {
    const next = ((esrLevel + 1) % 3) as EsrLevel;
    setEsrLevel(next);
    showToast(
      [
        'ESR mati',
        'ESR CEPAT: peningkatan detail (~1,5 MP budget)',
        'ESR TINGGI: lebih tajam (~3 MP budget)',
      ][next]
    );
  };

  const handleToggleMax = () => {
    const next = !maxRes;
    setMaxRes(next);
    showToast(next ? 'Resolusi foto MAX (lihat INFO untuk ukuran)' : 'Resolusi standar');
  };

  // Touch & pointer handlers on viewfinder
  const handleViewfinderClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (panelOpen) setPanelOpen(false);
    const rect = viewfinderRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const nx = Math.max(0, Math.min(1, x / rect.width));
    const ny = Math.max(0, Math.min(1, y / rect.height));
    lastFocusNormRef.current = { x: nx, y: ny };

    setFocusRing({ id: Date.now(), x, y });

    const track = streamRef.current?.getVideoTracks()[0];
    if (track) {
      const caps = (track.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;
      if (caps.focusMode?.includes('single-shot')) {
        track
          .applyConstraints({
            advanced: [
              {
                focusMode: 'single-shot',
                pointsOfInterest: [{ x: nx, y: ny }],
              } as ExtendedConstraint,
            ],
          })
          .catch(() => {});
      }
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDistRef.current = Math.hypot(dx, dy);
      pinchStartZoomRef.current = zoomTargetRef.current;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      zoomTo(pinchStartZoomRef.current * (dist / pinchDistRef.current));
    }
  };

  const handleTouchEnd = () => {
    pinchDistRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!cameraReady) return;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    zoomTo(zoomTargetRef.current * factor);
  };

  // Status tags line
  const statusTags = useMemo(() => {
    const tags: string[] = [];
    if (mode === 'CINEMA') tags.push('FILM');
    if (burstOn && mode === 'PHOTO') tags.push('HDR+');
    if (nightOn && mode === 'PHOTO') tags.push('NIGHT');
    if (aiOn) tags.push('AI GEMINI');
    if (toneLevel > 0) tags.push(['', 'iOS', 'VIVID'][toneLevel]);
    if (stabLevel > 0) tags.push(`STAB ${['', 'O+E', 'OIS', 'EIS'][stabLevel]}`);
    if (esrLevel > 0) tags.push('ESR');
    if (live && mode === 'PHOTO') tags.push('LIVE');
    if (maxRes && mode === 'PHOTO') tags.push('MAX');
    return tags;
  }, [aiOn, burstOn, esrLevel, live, maxRes, mode, nightOn, stabLevel, toneLevel]);

  const previewAspectClass =
    activeRatio === '16:9'
      ? 'aspect-[9/16] md:aspect-[16/9]'
      : activeRatio === '1:1'
        ? 'aspect-square'
        : 'aspect-[3/4] md:aspect-[4/3]';

  const previewFilter = getPreviewToneFilter(toneLevel, mode === 'CINEMA');
  const latestItem = gallery[0] ?? null;

  // Live EIS preview transform
  const eisTransform =
    eisActive && steadySnap.available
      ? `translate3d(${(steadySnap.eisOffsetX * -12).toFixed(1)}px, ${(steadySnap.eisOffsetY * -12).toFixed(1)}px, 0) rotate(${steadySnap.eisRollDeg.toFixed(2)}deg) `
      : '';

  const stabShortLabel = ['', 'O+E', 'OIS', 'EIS'][stabLevel] || 'STAB';

  return (
    <div className="relative flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-black text-white">
      {/* Main Viewfinder Surface */}
      <div
        ref={viewfinderRef}
        className={`relative w-full h-full md:h-auto md:max-h-[100dvh] md:w-auto md:max-w-full ${previewAspectClass} flex items-center justify-center overflow-hidden bg-black cursor-crosshair`}
        onClick={handleViewfinderClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onWheel={handleWheel}
      >
        {/* Live Camera Video */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover transition-opacity duration-150 ${
            shutterBlink ? 'opacity-20' : 'opacity-100'
          }`}
          style={{
            transform: `${eisTransform}${lens === 'user' ? 'scaleX(-1) ' : ''}scale(${digitalScale})`,
            filter: previewFilter,
          }}
        />

        {/* Portrait Mode bokeh vignette preview */}
        {mode === 'PORTRAIT' && cameraReady && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backdropFilter: 'blur(7px)',
              WebkitBackdropFilter: 'blur(7px)',
              maskImage: `radial-gradient(ellipse 38% 42% at ${lastFocusNormRef.current.x * 100}% ${lastFocusNormRef.current.y * 100}%, transparent 45%, black 98%)`,
              WebkitMaskImage: `radial-gradient(ellipse 38% 42% at ${lastFocusNormRef.current.x * 100}% ${lastFocusNormRef.current.y * 100}%, transparent 45%, black 98%)`,
            }}
          />
        )}

        {/* Freeze frame overlay when switching lens/mode */}
        {freezeUrl && (
          <img
            src={freezeUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          />
        )}

        {/* Flash white burst feedback */}
        {flashBurst && (
          <div className="animate-flash-burst pointer-events-none absolute inset-0 z-20 bg-white" />
        )}

        {/* Rule-of-thirds Grid */}
        <GridOverlay visible={gridOn} />

        {/* Live Horizon / Stabilizer Level */}
        <HorizonLevel
          visible={stabLevel > 0}
          steady={steadySnap}
          stabLabel={stabShortLabel}
          needsPermission={Boolean(steadyRef.current?.needsPermissionGesture())}
          onRequestPermission={() => void handleRequestSensorPermission()}
        />

        {/* Tap-to-focus Ring */}
        {focusRing && (
          <div
            key={focusRing.id}
            className="animate-focus-ring pointer-events-none absolute z-20 h-[72px] w-[72px] rounded-full border-2 border-[#FFD60A] shadow-[0_0_16px_rgba(255,214,10,0.4)]"
            style={{ left: focusRing.x, top: focusRing.y }}
          />
        )}

        {/* Error / No Camera Permission State */}
        {cameraError && (
          <div
            className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/95 px-6 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cam-glass-circle mb-4 flex h-16 w-16 items-center justify-center">
              <CameraIcon className="h-7 w-7 text-[#FFD60A]" />
            </div>
            <p className="mb-2 text-[17px] font-bold text-white">Kamera belum aktif</p>
            <p className="mb-6 max-w-xs text-[13px] leading-relaxed text-white/70">
              {cameraError}
            </p>
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="cam-glass-active min-h-[44px] rounded-full px-6 text-[13px] font-bold text-[#FFD60A] transition-transform active:scale-95 cursor-pointer"
            >
              Coba lagi
            </button>
          </div>
        )}
      </div>

      {/* Top Scrim & Liquid Glass Floating Controls */}
      <div className="cam-scrim-top pointer-events-none fixed top-0 left-0 right-0 z-20 h-[120px]" />
      <header className="fixed top-2.5 left-0 right-0 z-30 mx-auto flex h-[48px] w-full max-w-[960px] items-center justify-between px-3">
        <button
          type="button"
          onClick={handleFlash}
          aria-label="Flash"
          className={`flex h-11 min-w-[44px] items-center justify-center rounded-full px-2 transition-all active:scale-95 cursor-pointer ${
            (isVideo ? torchOn : flashMode !== 'OFF')
              ? 'cam-glass-active text-[#FFD60A]'
              : 'cam-glass text-white'
          }`}
        >
          <Zap
            className="h-[18px] w-[18px]"
            fill={(isVideo ? torchOn : flashMode === 'ON') ? 'currentColor' : 'none'}
          />
          {!isVideo && flashMode === 'AUTO' && (
            <span className="ml-0.5 text-[10px] font-bold">A</span>
          )}
        </button>

        <button
          type="button"
          onClick={handleRes}
          className="cam-glass flex h-[40px] items-center justify-center rounded-full px-5 text-[12px] font-bold tracking-wide text-white transition-transform active:scale-95 tabular-nums whitespace-nowrap shrink-0 cursor-pointer"
        >
          {resLabel}
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleTimer}
            aria-label="Timer"
            className={`flex h-11 min-w-[44px] items-center justify-center rounded-full px-2 transition-all active:scale-95 cursor-pointer ${
              timerSec > 0 ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
            }`}
          >
            <Timer className="h-[18px] w-[18px]" />
            {timerSec > 0 && (
              <span className="ml-0.5 text-[10px] font-bold tabular-nums">{timerSec}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((p) => !p)}
            aria-label="Pengaturan lainnya"
            className={`flex h-11 w-11 items-center justify-center rounded-full transition-all active:scale-95 cursor-pointer ${
              panelOpen ? 'cam-glass-active text-[#FFD60A]' : 'cam-glass text-white'
            }`}
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Active Status Line */}
      {statusTags.length > 0 && (
        <div
          className="pointer-events-none fixed top-[64px] left-1/2 z-30 -translate-x-1/2 whitespace-nowrap text-[11px] font-bold text-white/92"
          style={{ textShadow: '0 1px 6px rgba(0,0,0,0.75)' }}
        >
          {statusTags.join('  ·  ')}
        </div>
      )}

      {/* Gemini AI Cam Floating Liquid Glass HUD */}
      {aiOn && (
        <div
          className="fixed top-[86px] left-3 right-3 z-30 mx-auto max-w-[420px]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="cam-panel rounded-[22px] px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-[#FFD60A]" />
                <span className="truncate text-[12px] font-bold text-white">
                  {aiScanning
                    ? 'Menganalisis adegan…'
                    : aiScene
                      ? `${aiScene.scene} · ${aiScene.lighting}`
                      : 'Gemini AI Cam siap'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {aiScene && !aiScanning && (
                  <button
                    type="button"
                    onClick={handleApplyAiSuggestion}
                    className="rounded-full bg-[#FFD60A]/22 border border-[#FFD60A]/50 px-2.5 py-1 text-[11px] font-bold text-[#FFD60A] transition-transform active:scale-95 cursor-pointer"
                  >
                    Terapkan
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleScanScene()}
                  disabled={aiScanning || !cameraReady}
                  className="cam-chip flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-45"
                >
                  {aiScanning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FFD60A]" />
                  ) : (
                    <span>Analisis</span>
                  )}
                </button>
                {aiScene && (
                  <button
                    type="button"
                    onClick={() => setAiScene(null)}
                    aria-label="Tutup saran AI"
                    className="flex h-7 w-7 items-center justify-center rounded-full text-white/60 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {aiError && (
              <p className="mt-1.5 text-[11px] text-[#FF6961] leading-snug">{aiError}</p>
            )}

            {aiScene && !aiError && (
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-white/75">
                <span className="line-clamp-1">{aiScene.compositionTip}</span>
                <span className="shrink-0 font-mono text-[10px] text-[#FFD60A] tabular-nums">
                  {TONE_SHORT[aiScene.recommendedTone]}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Video Recording Badge */}
      {isRecording && (
        <div
          className={`cam-rec-bg pointer-events-none fixed left-1/2 z-30 -translate-x-1/2 px-3.5 py-1 font-mono text-[14px] font-bold text-[#FF3B30] tabular-nums ${
            aiOn ? 'top-[160px]' : 'top-[86px]'
          }`}
        >
          {formatDuration(recSec)}
        </div>
      )}

      {/* Processing / Busy Indicator */}
      {busyMsg && (
        <div
          className={`cam-glass pointer-events-none fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-[13px] font-medium text-white ${
            aiOn ? 'top-[196px]' : 'top-[122px]'
          }`}
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FFD60A]" />
          <span>{busyMsg}</span>
        </div>
      )}

      {/* Countdown Digit */}
      {countdown !== null && (
        <div
          className="pointer-events-none fixed inset-0 z-30 flex items-center justify-center text-[96px] font-bold text-white tabular-nums"
          style={{ textShadow: '0 6px 28px rgba(0,0,0,0.65)' }}
        >
          {countdown}
        </div>
      )}

      {/* Toast Message */}
      {toastMsg && (
        <div className="cam-panel pointer-events-none fixed bottom-[236px] left-1/2 z-40 max-w-[90vw] -translate-x-1/2 rounded-full px-4 py-2 text-center text-[12px] font-medium text-white">
          {toastMsg}
        </div>
      )}

      {/* Liquid Glass Settings Drawer Panel */}
      <SettingsPanel
        visible={panelOpen}
        mode={mode}
        live={live}
        aiOn={aiOn}
        toneLevel={toneLevel}
        stabLevel={stabLevel}
        nightOn={nightOn}
        burstOn={burstOn}
        esrLevel={esrLevel}
        maxRes={maxRes}
        gridOn={gridOn}
        soundOn={soundOn}
        onToggleLive={handleToggleLive}
        onToggleAi={handleToggleAi}
        onCycleTone={handleCycleTone}
        onCycleStab={handleCycleStab}
        onToggleNight={handleToggleNight}
        onToggleBurst={handleToggleBurst}
        onCycleEsr={handleCycleEsr}
        onToggleMax={handleToggleMax}
        onToggleGrid={() => setGridOn((g) => !g)}
        onToggleSound={() => setSoundOn((s) => !s)}
        onOpenInfo={() => {
          setPanelOpen(false);
          setInfoOpen(true);
        }}
      />

      {/* Bottom Scrim & Liquid Glass Camera Controls */}
      <div className="cam-scrim-bottom pointer-events-none fixed bottom-0 left-0 right-0 z-20 flex flex-col justify-end pb-3 pt-16">
        <div className="pointer-events-auto mx-auto flex w-full max-w-[480px] flex-col items-center gap-2.5">
          {/* Zoom Bar */}
          <div className="cam-zoom-dock flex h-[46px] items-center justify-center gap-1 px-1.5">
            {zoomPresets.map((r, i) => {
              const active = i === activeZoomIdx;
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => zoomTo(r)}
                  className={`flex h-[36px] min-w-[36px] items-center justify-center px-2 text-[12px] font-bold tabular-nums transition-all duration-150 cursor-pointer active:scale-95 ${
                    active
                      ? 'cam-zoom-btn-active text-[#FFD60A]'
                      : 'cam-zoom-btn text-white/90 hover:text-white'
                  }`}
                >
                  {active ? `${formatZoom(zoomCur)}x` : formatZoom(r)}
                </button>
              );
            })}
          </div>

          {/* Mode Selector Bar */}
          <div className="cam-mode-pill flex items-center justify-center gap-0.5 p-1">
            {(
              [
                ['VIDEO', 'VIDEO'],
                ['CINEMA', 'CINEMA'],
                ['PHOTO', 'FOTO'],
                ['PORTRAIT', 'POTRET'],
              ] as Array<[CameraMode, string]>
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => handleSelectMode(m)}
                className={`px-3.5 py-2 text-[12px] font-bold tracking-wide transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === m
                    ? 'cam-mode-active text-[#FFD60A]'
                    : 'rounded-full text-white/88 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Shutter Row: Gallery | Shutter | Flip */}
          <div className="relative flex h-[96px] w-full items-center justify-between px-[38px]">
            {/* Gallery Thumbnail */}
            <button
              type="button"
              onClick={() => {
                if (latestItem) setGalleryOpen(true);
              }}
              aria-label="Galeri"
              className={`cam-thumb-bg relative h-[54px] w-[54px] overflow-hidden transition-transform active:scale-95 ${
                latestItem ? 'cursor-pointer' : 'cursor-default opacity-65'
              }`}
            >
              {latestItem ? (
                <>
                  <img
                    src={latestItem.thumbUrl}
                    alt="Foto terakhir"
                    className="h-full w-full object-cover"
                  />
                  {latestItem.kind === 'video' && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                      <Play className="h-4 w-4 fill-white text-white" />
                    </div>
                  )}
                </>
              ) : null}
            </button>

            {/* Liquid Glass Shutter Button */}
            <button
              type="button"
              onClick={handleShutter}
              aria-label={isVideo ? (isRecording ? 'Berhenti rekam' : 'Mulai rekam') : 'Ambil foto'}
              className="cam-shutter-ring relative flex h-[80px] w-[80px] items-center justify-center rounded-full transition-transform duration-100 active:scale-95 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFD60A]"
            >
              <span
                className={`block transition-all duration-150 ${
                  isVideo
                    ? isRecording
                      ? 'h-[32px] w-[32px] rounded-[9px] bg-[#FF3B30]'
                      : 'h-[62px] w-[62px] rounded-full bg-[#FF3B30]'
                    : 'h-[62px] w-[62px] rounded-full bg-white'
                }`}
              />
            </button>

            {/* Flip Camera */}
            <button
              type="button"
              onClick={handleFlip}
              aria-label="Ganti kamera"
              className="cam-glass-circle flex h-[54px] w-[54px] items-center justify-center text-white transition-transform active:rotate-90 active:scale-95 cursor-pointer"
            >
              <RefreshCw className="h-6 w-6" />
            </button>
          </div>
        </div>
      </div>

      {/* Info Dialog */}
      <InfoDialog open={infoOpen} info={camInfo} onClose={() => setInfoOpen(false)} />

      {/* Session Gallery Modal */}
      <GalleryModal
        open={galleryOpen}
        items={gallery}
        initialIndex={0}
        onClose={() => setGalleryOpen(false)}
        onDelete={handleDeleteGalleryItem}
        onReanalyze={handleReanalyzeMediaItem}
      />
    </div>
  );
};
