import { AiSceneAnalysis, CameraMode } from '../types/camera';

/**
 * Downscales a canvas to a lightweight JPEG (~768px max side) and sends it
 * to the server-side Gemini endpoint (/api/ai-cam/analyze).
 */
export async function analyzeFrameWithGemini(
  source: HTMLCanvasElement,
  mode: CameraMode
): Promise<AiSceneAnalysis> {
  const maxDim = 768;
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(64, Math.round(source.width * scale));
  const h = Math.max(64, Math.round(source.height * scale));

  const temp = document.createElement('canvas');
  temp.width = w;
  temp.height = h;
  const ctx = temp.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal menyiapkan gambar untuk analisis AI.');
  }
  ctx.drawImage(source, 0, 0, w, h);

  const dataUrl = temp.toDataURL('image/jpeg', 0.8);
  const res = await fetch('/api/ai-cam/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: dataUrl,
      mimeType: 'image/jpeg',
      mode,
    }),
  });

  const payload = (await res.json().catch(() => null)) as
    | (AiSceneAnalysis & { error?: string })
    | null;

  if (!res.ok || !payload || payload.error) {
    throw new Error(payload?.error || `Gagal menghubungi AI Cam (${res.status}).`);
  }

  return payload;
}
