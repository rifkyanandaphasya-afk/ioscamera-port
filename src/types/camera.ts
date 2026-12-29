export type CameraMode = 'VIDEO' | 'CINEMA' | 'PHOTO' | 'PORTRAIT';

export type FlashMode = 'OFF' | 'AUTO' | 'ON';

export type RatioOption = '4:3' | '16:9' | '1:1';

export type ToneLevel = 0 | 1 | 2; // 0 = off/standar, 1 = iOS, 2 = VIVID

export type StabLevel = 0 | 1 | 2 | 3; // 0 = off, 1 = O+E, 2 = OIS, 3 = EIS

export type EsrLevel = 0 | 1 | 2; // 0 = off, 1 = ESR-C (cepat), 2 = ESR-T (tinggi)

export type LensFacing = 'environment' | 'user';

export interface VideoOption {
  label: string;
  width: number;
  height: number;
  fps: number;
  mbps: number;
}

export const ALL_VIDEO_OPTIONS: VideoOption[] = [
  { label: 'HD·30', width: 1280, height: 720, fps: 30, mbps: 8 },
  { label: 'FHD·30', width: 1920, height: 1080, fps: 30, mbps: 16 },
  { label: 'FHD·60', width: 1920, height: 1080, fps: 60, mbps: 24 },
  { label: '4K·30', width: 3840, height: 2160, fps: 30, mbps: 50 },
  { label: '4K·60', width: 3840, height: 2160, fps: 60, mbps: 70 },
];

export const RATIOS: RatioOption[] = ['4:3', '16:9', '1:1'];

export interface CameraInfoData {
  facingLabel: string;
  lensText: string;
  deviceCount: number;
  activeDeviceLabel: string;
  zoomMin: number;
  zoomMax: number;
  hardwareZoom: boolean;
  activeWidth: number;
  activeHeight: number;
  fpsText: string;
  maxFps: number;
  qualText: string;
  torchOk: boolean;
  oisOk: boolean;
  eisOk: boolean;
  gyroOk: boolean;
  nightLabel: string;
  hqLabel: string;
  esrLabel: string;
  rawText: string;
  extText: string;
  imageCaptureOk: boolean;
}

export interface AiSceneAnalysis {
  scene: string;
  lighting: string;
  recommendedTone: ToneLevel;
  recommendedEnhance: boolean;
  recommendedNight: boolean;
  recommendedPortrait: boolean;
  exposureAdjust: number;
  contrastAdjust: number;
  saturationAdjust: number;
  warmthAdjust: number;
  sharpnessAdjust: number;
  compositionTip: string;
  caption: string;
}

export interface MediaItem {
  id: string;
  kind: 'photo' | 'video' | 'live';
  url: string;
  liveVideoUrl?: string;
  blob: Blob;
  liveVideoBlob?: Blob;
  thumbUrl: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  createdAt: number;
  meta: string;
  aiAnalysis?: AiSceneAnalysis;
}

export interface LensEntry {
  deviceId: string;
  label: string;
  ratio: number;
}
