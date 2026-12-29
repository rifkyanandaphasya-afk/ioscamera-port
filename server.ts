import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_BYTES = 7 * 1024 * 1024; // ~5MB raw image cap

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  /**
   * POST /api/ai-cam/analyze
   * Accepts a base64-encoded camera frame (or captured photo) and returns structured
   * Indonesian scene detection, recommended shooting settings, color grading adjustments,
   * composition tip, and caption via Gemini (`gemini-helium`).
   */
  app.post('/api/ai-cam/analyze', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY belum dikonfigurasi. Silakan periksa panel Settings > Secrets.',
      });
      return;
    }

    const body = req.body as {
      imageBase64?: unknown;
      mimeType?: unknown;
      mode?: unknown;
    } | null;

    if (!body || typeof body.imageBase64 !== 'string' || body.imageBase64.length === 0) {
      res.status(400).json({ error: 'Data gambar tidak valid.' });
      return;
    }

    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'image/jpeg';
    if (!ALLOWED_IMAGE_MIMES.has(rawMime)) {
      res.status(400).json({ error: 'Format gambar harus JPEG, PNG, atau WebP.' });
      return;
    }

    // Strip optional data URL prefix
    const base64Data = body.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!base64Data || base64Data.length > MAX_BASE64_BYTES) {
      res.status(400).json({ error: 'Ukuran gambar melebihi batas (maks 5 MB).' });
      return;
    }
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64Data)) {
      res.status(400).json({ error: 'Encoding gambar base64 tidak valid.' });
      return;
    }

    const activeMode =
      typeof body.mode === 'string' && ['VIDEO', 'CINEMA', 'PHOTO', 'PORTRAIT'].includes(body.mode)
        ? body.mode
        : 'PHOTO';

    const systemInstruction =
      'Anda adalah asisten fotografi profesional di dalam aplikasi kamera pintar bernama Kamera. ' +
      'Analisis foto secara akurat dan berikan saran pengaturan serta parameter color grading yang realistis, halus, dan alami seperti kamera flagship iOS/GCam. ' +
      'Semua teks (scene, compositionTip, caption, summary) HARUS dalam Bahasa Indonesia yang singkat, natural, dan langsung berguna.';

    const promptText =
      `Analisis frame kamera ini (mode aktif: ${activeMode}). ` +
      'Deteksi subjek/adegan utama, kondisi pencahayaan, dan rekomendasikan: ' +
      'tone (0=standar, 1=iOS hangat natural, 2=VIVID pekat), apakah perlu Night mode, Portrait bokeh, Enhance lokal, ' +
      'serta parameter koreksi warna halus (exposureAdjust -0.25..0.25, contrastAdjust 0.90..1.20, ' +
      'saturationAdjust 0.88..1.28, warmthAdjust -0.12..0.12, sharpnessAdjust 0.6..1.6). ' +
      'Berikan 1 saran komposisi/cahaya singkat (maks 12 kata) dan 1 deskripsi foto singkat (maks 14 kata).';

    const schema = {
      type: 'object',
      properties: {
        scene: {
          type: 'string',
          description: 'Kategori adegan singkat dalam Bahasa Indonesia, mis. Potret, Makanan, Pemandangan, Malam, Arsitektur, Produk, Hewan, Dalam Ruangan.',
        },
        lighting: {
          type: 'string',
          description: 'Kondisi cahaya singkat, mis. Terang, Alami, Redup, Kontras tinggi, Hangat.',
        },
        recommendedTone: {
          type: 'integer',
          description: '0 untuk standar, 1 untuk iOS hangat natural, 2 untuk VIVID.',
        },
        recommendedEnhance: {
          type: 'boolean',
          description: 'Apakah perlu kontras lokal dan penajaman detail.',
        },
        recommendedNight: {
          type: 'boolean',
          description: 'Apakah adegan kurang cahaya sehingga perlu Night mode.',
        },
        recommendedPortrait: {
          type: 'boolean',
          description: 'Apakah subjek utama cocok dengan efek bokeh Potret.',
        },
        exposureAdjust: {
          type: 'number',
          description: 'Penyesuaian kecerahan antara -0.25 dan 0.25.',
        },
        contrastAdjust: {
          type: 'number',
          description: 'Pengali kontras antara 0.90 dan 1.20.',
        },
        saturationAdjust: {
          type: 'number',
          description: 'Pengali saturasi antara 0.88 dan 1.28.',
        },
        warmthAdjust: {
          type: 'number',
          description: 'Pergeseran kehangatan warna antara -0.12 (sejuk) dan 0.12 (hangat).',
        },
        sharpnessAdjust: {
          type: 'number',
          description: 'Kekuatan penajaman detail antara 0.6 dan 1.6.',
        },
        compositionTip: {
          type: 'string',
          description: 'Satu saran framing atau pencahayaan singkat dalam Bahasa Indonesia.',
        },
        caption: {
          type: 'string',
          description: 'Deskripsi singkat isi foto dalam Bahasa Indonesia.',
        },
      },
      required: [
        'scene',
        'lighting',
        'recommendedTone',
        'recommendedEnhance',
        'recommendedNight',
        'recommendedPortrait',
        'exposureAdjust',
        'contrastAdjust',
        'saturationAdjust',
        'warmthAdjust',
        'sharpnessAdjust',
        'compositionTip',
        'caption',
      ],
    };

    const maxAttempts = 2;
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const interaction = await ai.interactions.create({
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: [
            {
              type: 'image',
              mime_type: rawMime as 'image/jpeg' | 'image/png' | 'image/webp',
              data: base64Data,
            },
            {
              type: 'text',
              text: promptText,
            },
          ],
          generation_config: {
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema,
          },
          store: false,
        });

        const rawText = interaction.output_text?.trim();
        if (!rawText) {
          throw new Error('Respons Gemini kosong.');
        }

        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        const toneVal = Math.round(clampNum(parsed.recommendedTone, 0, 2, 1)) as 0 | 1 | 2;

        res.json({
          scene: typeof parsed.scene === 'string' && parsed.scene.trim() ? parsed.scene.trim().slice(0, 48) : 'Umum',
          lighting: typeof parsed.lighting === 'string' && parsed.lighting.trim() ? parsed.lighting.trim().slice(0, 48) : 'Alami',
          recommendedTone: toneVal,
          recommendedEnhance: Boolean(parsed.recommendedEnhance),
          recommendedNight: Boolean(parsed.recommendedNight),
          recommendedPortrait: Boolean(parsed.recommendedPortrait),
          exposureAdjust: clampNum(parsed.exposureAdjust, -0.25, 0.25, 0),
          contrastAdjust: clampNum(parsed.contrastAdjust, 0.9, 1.2, 1.04),
          saturationAdjust: clampNum(parsed.saturationAdjust, 0.88, 1.28, 1.06),
          warmthAdjust: clampNum(parsed.warmthAdjust, -0.12, 0.12, 0.02),
          sharpnessAdjust: clampNum(parsed.sharpnessAdjust, 0.6, 1.6, 1.0),
          compositionTip:
            typeof parsed.compositionTip === 'string' && parsed.compositionTip.trim()
              ? parsed.compositionTip.trim().slice(0, 140)
              : 'Pastikan subjek berada di sepertiga frame dan cahaya merata.',
          caption:
            typeof parsed.caption === 'string' && parsed.caption.trim()
              ? parsed.caption.trim().slice(0, 160)
              : '',
        });
        return;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /503|500|429|timeout|fetch failed|ECONNRESET/i.test(msg);
        if (attempt < maxAttempts && isTransient) {
          await sleep(600 * attempt);
          continue;
        }
        break;
      }
    }

    const errMsg = lastError instanceof Error ? lastError.message : 'Gagal menganalisis dengan Gemini.';
    let status = 502;
    let clientMessage = errMsg;

    if (/PERMISSION_DENIED|API_KEY_INVALID|401|403/i.test(errMsg)) {
      status = 403;
      clientMessage =
        'Kunci API Gemini tidak valid atau belum aktif. Periksa panel Settings > Secrets.';
    } else if (/RESOURCE_EXHAUSTED|429|quota/i.test(errMsg)) {
      status = 429;
      clientMessage =
        'Kuota Gemini sementara habis. Tunggu sebentar atau periksa API key di Settings > Secrets.';
    }

    console.error('[ai-cam/analyze]', errMsg);
    res.status(status).json({ error: clientMessage });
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
