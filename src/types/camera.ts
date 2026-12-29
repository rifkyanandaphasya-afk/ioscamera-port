export type CameraMode = 'VIDEO' | 'PHOTO' | 'PORTRAIT';

export type FlashMode = 'OFF' | 'AUTO' | 'ON';

export type RatioOption = '4:3' | '16:9' | '1:1';

export type ToneLevel = 0 | 1 | 2 | 3; // 0 = standar, 1 = iOS, 2 = VIVID, 3 = LOG 2 (Apple Log 2 Restore)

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
  deviceCount: number;
  activeDeviceLabel: string;
  zoomMin: number;
  zoomMax: number;
  hardwareZoom: boolean;
  activeWidth: number;
  activeHeight: number;
  fpsText: string;
  qualText: string;
  torchOk: boolean;
  gyroOk: boolean;
}

export interface AiEnhanceResult {
  dataUrl: string;
  width: number;
  height: number;
  prompt: string;
  model: string;
}

export interface MediaItem {
  id: string;
  kind: 'photo' | 'video' | 'live';
  url: string;
  blob: Blob;
  liveVideoBlob?: Blob;
  liveVideoUrl?: string;
  thumbUrl: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  createdAt: number;
  meta: string;
  aiEnhanced?: boolean;
  aiPrompt?: string;
  originalUrl?: string;
  telephotoEnhanced?: boolean;
}

export interface LensEntry {
  deviceId: string;
  label: string;
  ratio: number;
}
