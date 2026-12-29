import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadLocalEnvFile(filename: string): void {
  const filePath = path.resolve(__dirname, filename);
  if (!fs.existsSync(filePath)) return;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!key || process.env[key]) continue;
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1).trim();
      }
      if (val) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable local env files
  }
}

function readFalKey(): string {
  if (!process.env.FAL_KEY?.trim()) {
    loadLocalEnvFile('.env.local');
    loadLocalEnvFile('.env');
  }
  const raw = process.env.FAL_KEY ?? '';
  return raw
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim()
    .replace(/^Key\s+/i, '')
    .trim();
}

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const FAL_KONTEXT_URL = 'https://fal.run/fal-ai/flux-pro/kontext';
const DEFAULT_ENHANCE_PROMPT =
  'perbaiki kualitas gambar seperti diambil menggunakan kamera dslr';

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_BYTES = 8 * 1024 * 1024; // ~6MB raw image input cap
const MAX_OUTPUT_BYTES = 15 * 1024 * 1024; // 15MB output download cap
const MAX_PROMPT_LENGTH = 400;
const REQUEST_TIMEOUT_MS = 60_000;

const ALLOWED_RESULT_HOST_SUFFIXES = ['.fal.media', '.fal.run', '.fal.ai'];
const ALLOWED_RESULT_EXACT_HOSTS = new Set(['fal.media', 'fal.run', 'fal.ai']);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAllowedFalImageUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (
      ALLOWED_RESULT_EXACT_HOSTS.has(host) ||
      ALLOWED_RESULT_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface FalKontextResponse {
  images?: Array<{
    url?: string;
    content_type?: string;
    width?: number;
    height?: number;
  }>;
  error?: string;
  detail?: unknown;
}

function extractErrorText(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
  if (typeof obj.detail === 'string' && obj.detail.trim()) return obj.detail.trim();
  if (Array.isArray(obj.detail) && obj.detail.length > 0) {
    const first = obj.detail[0] as Record<string, unknown> | undefined;
    if (first && typeof first.msg === 'string' && first.msg.trim()) {
      return first.msg.trim();
    }
  }
  return fallback;
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, provider: 'flux-kontext', configured: Boolean(readFalKey()) });
  });

  /**
   * POST /api/ai-cam/enhance
   * Proxies an image + natural-language prompt to FLUX.1 Kontext [pro] on fal.ai,
   * downloads the enhanced result securely from fal's CDN, and returns a safe data URL.
   */
  app.post('/api/ai-cam/enhance', async (req, res) => {
    const falKey = readFalKey();
    if (!falKey) {
      res.status(503).json({
        error:
          'FAL_KEY belum dikonfigurasi. Tambahkan FAL_KEY di panel Settings > Secrets untuk memakai AI DSLR.',
      });
      return;
    }

    const body = req.body as {
      imageBase64?: unknown;
      mimeType?: unknown;
      prompt?: unknown;
      guidanceScale?: unknown;
    } | null;

    if (!body || typeof body.imageBase64 !== 'string' || body.imageBase64.length === 0) {
      res.status(400).json({ error: 'Data gambar tidak valid.' });
      return;
    }

    const rawMime =
      typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'image/jpeg';
    if (!ALLOWED_IMAGE_MIMES.has(rawMime)) {
      res.status(400).json({ error: 'Format gambar harus JPEG, PNG, atau WebP.' });
      return;
    }

    const base64Data = body.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!base64Data || base64Data.length > MAX_BASE64_BYTES) {
      res.status(400).json({ error: 'Ukuran gambar melebihi batas (maks 6 MB).' });
      return;
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64Data)) {
      res.status(400).json({ error: 'Encoding gambar base64 tidak valid.' });
      return;
    }

    const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const prompt = (rawPrompt || DEFAULT_ENHANCE_PROMPT).slice(0, MAX_PROMPT_LENGTH);
    const guidanceScale = clampNum(body.guidanceScale, 1.5, 6.0, 3.2);
    const imageDataUri = `data:${rawMime};base64,${base64Data.replace(/\s+/g, '')}`;

    // Append a concise fidelity directive so subjects/faces stay authentic while upgrading optics
    const modelPrompt =
      `${prompt}. Keep the exact same subject, face, pose, clothing, composition, and text; ` +
      'only enhance optical sharpness, natural dynamic range, clean low-noise detail, subtle DSLR depth of field, and realistic lens color.';

    const maxAttempts = 2;
    let lastError = 'Gagal memproses gambar dengan FLUX Kontext.';
    let lastStatus = 502;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const falRes = await fetchWithTimeout(
          FAL_KONTEXT_URL,
          {
            method: 'POST',
            headers: {
              Authorization: `Key ${falKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              prompt: modelPrompt,
              image_url: imageDataUri,
              guidance_scale: guidanceScale,
              output_format: 'jpeg',
              sync_mode: true,
            }),
          },
          REQUEST_TIMEOUT_MS
        );

        const falJson = (await falRes.json().catch(() => null)) as FalKontextResponse | null;

        if (!falRes.ok) {
          const upstreamMsg = extractErrorText(falJson, `HTTP ${falRes.status}`);
          if (falRes.status === 401 || falRes.status === 403) {
            const formatHint = !falKey.includes(':')
              ? ' Pastikan formatnya `key_id:key_secret` dari dashboard fal.ai (bukan kunci Gemini).'
              : ' Pastikan key aktif, izin API cukup, atau saldo fal.ai mencukupi.';
            res.status(403).json({
              error: `FAL_KEY tidak valid atau ditolak fal.ai.${formatHint} (${upstreamMsg})`,
            });
            return;
          }
          if (falRes.status === 402) {
            res.status(402).json({
              error: 'Saldo/kredit fal.ai tidak mencukupi. Isi ulang kredit di dashboard fal.ai.',
            });
            return;
          }
          if (falRes.status === 429) {
            lastStatus = 429;
            lastError = 'Terlalu banyak permintaan ke fal.ai. Tunggu sebentar lalu coba lagi.';
            if (attempt < maxAttempts) {
              await sleep(1000 * attempt);
              continue;
            }
            break;
          }
          lastStatus = falRes.status >= 500 ? 502 : falRes.status;
          lastError = upstreamMsg;
          if (attempt < maxAttempts && falRes.status >= 500) {
            await sleep(800 * attempt);
            continue;
          }
          break;
        }

        const firstImage = falJson?.images?.[0];
        const rawUrl = firstImage?.url;
        if (!rawUrl || typeof rawUrl !== 'string') {
          throw new Error('Respons FLUX Kontext tidak memuat gambar hasil.');
        }

        let outputDataUrl: string;
        if (rawUrl.startsWith('data:image/')) {
          // Accept inline image data URLs returned by sync_mode
          const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(rawUrl);
          if (!match) {
            throw new Error('Format data gambar hasil tidak didukung.');
          }
          outputDataUrl = `data:${match[1]};base64,${match[2].replace(/\s+/g, '')}`;
        } else {
          const safeUrl = isAllowedFalImageUrl(rawUrl);
          if (!safeUrl) {
            throw new Error('URL hasil gambar berada di luar domain fal.ai yang diizinkan.');
          }
          const imgRes = await fetchWithTimeout(safeUrl.toString(), {}, 30_000);
          if (!imgRes.ok) {
            throw new Error(`Gagal mengunduh gambar hasil (HTTP ${imgRes.status}).`);
          }
          const contentType = (imgRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (!ALLOWED_IMAGE_MIMES.has(contentType)) {
            throw new Error('Tipe konten gambar hasil tidak valid.');
          }
          const contentLength = Number(imgRes.headers.get('content-length') || '0');
          if (contentLength > MAX_OUTPUT_BYTES) {
            throw new Error('Ukuran gambar hasil terlalu besar.');
          }
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.length === 0 || buf.length > MAX_OUTPUT_BYTES) {
            throw new Error('Ukuran gambar hasil tidak valid.');
          }
          outputDataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
        }

        res.json({
          dataUrl: outputDataUrl,
          width: typeof firstImage?.width === 'number' ? firstImage.width : 0,
          height: typeof firstImage?.height === 'number' ? firstImage.height : 0,
          prompt,
          model: 'fal-ai/flux-pro/kontext',
        });
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isAbort = /abort/i.test(msg);
        lastStatus = isAbort ? 504 : 502;
        lastError = isAbort
          ? 'Permintaan ke FLUX Kontext melebihi batas waktu. Coba lagi.'
          : msg;
        if (attempt < maxAttempts && !isAbort && /fetch failed|ECONNRESET|timeout/i.test(msg)) {
          await sleep(800 * attempt);
          continue;
        }
        break;
      }
    }

    console.error('[ai-cam/enhance]', lastError);
    res.status(lastStatus).json({ error: lastError });
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kamera server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
