import { AiEnhanceResult } from '../types/camera';

export const DEFAULT_AI_ENHANCE_PROMPT =
  'perbaiki kualitas gambar seperti diambil menggunakan kamera dslr';

/**
 * Downscales a canvas to a sharp JPEG (<= 1280px max side) and sends it
 * to the server-side FLUX Kontext endpoint (/api/ai-cam/enhance).
 */
export async function enhanceImageWithAi(
  source: HTMLCanvasElement,
  prompt: string = DEFAULT_AI_ENHANCE_PROMPT,
  options?: { guidanceScale?: number }
): Promise<AiEnhanceResult> {
  const maxDim = 1280;
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(64, Math.round(source.width * scale));
  const h = Math.max(64, Math.round(source.height * scale));

  const temp = document.createElement('canvas');
  temp.width = w;
  temp.height = h;
  const ctx = temp.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal menyiapkan gambar untuk AI DSLR.');
  }
  ctx.drawImage(source, 0, 0, w, h);

  const dataUrl = temp.toDataURL('image/jpeg', 0.9);
  const cleanPrompt = prompt.trim() || DEFAULT_AI_ENHANCE_PROMPT;

  const res = await fetch('/api/ai-cam/enhance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64: dataUrl,
      mimeType: 'image/jpeg',
      prompt: cleanPrompt,
      guidanceScale: options?.guidanceScale ?? 3.2,
    }),
  });

  const payload = (await res.json().catch(() => null)) as
    | (AiEnhanceResult & { error?: string })
    | null;

  if (!res.ok || !payload || payload.error || !payload.dataUrl) {
    throw new Error(payload?.error || `Gagal memproses AI DSLR (${res.status}).`);
  }

  return payload;
}

/**
 * Converts a data URL returned by the server into a Blob + thumbnail URL.
 */
export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  if (!res.ok) {
    throw new Error('Gagal membaca gambar hasil AI.');
  }
  return await res.blob();
}
