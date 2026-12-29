package com.kameralabs.s21fe

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

enum class ImproveProfile(val label: String, val subtitle: String) {
    BALANCED("Seimbang", "Shadow lebih bersih, warna & detail natural"),
    LOW_LIGHT("Minim Cahaya", "Redam noise malam & angkat area gelap"),
    CRISP("Tajam & Jernih", "Mikro-kontras & ketajaman optik lebih tegas"),
    FILMIC("Filmis", "Shadow matte lembut & gradasi analog"),
    MONO("Monokrom", "Hitam-putih kontras tinggi klasik")
}

/**
 * Result returned after running the free on-device image enhancer.
 */
data class LocalDslrResult(
    val savedUri: Uri,
    val fileName: String,
    val width: Int,
    val height: Int,
    val fileSizeBytes: Int,
    val profileLabel: String
)

private data class LocalGradeProfile(
    val shadowLift: Float,
    val highlightRecover: Float,
    val contrast: Float,
    val saturation: Float,
    val warmth: Float,
    val sharpen: Float,
    val denoise: Float,
    val blackFloor: Float,
    val mono: Boolean
)

/**
 * 100% free, offline, on-device image enhancer.
 * No AI gimmicks, no API keys, no server backend, and no internet connection required.
 */
object LocalDslrEnhancer {

    private const val MAX_PROCESS_SIDE = 1920

    private fun resolveProfile(preset: ImproveProfile): LocalGradeProfile {
        return when (preset) {
            ImproveProfile.BALANCED -> LocalGradeProfile(
                shadowLift = 0.14f,
                highlightRecover = 0.10f,
                contrast = 1.10f,
                saturation = 1.06f,
                warmth = 0.015f,
                sharpen = 0.45f,
                denoise = 0.30f,
                blackFloor = 0f,
                mono = false
            )
            ImproveProfile.LOW_LIGHT -> LocalGradeProfile(
                shadowLift = 0.24f,
                highlightRecover = 0.12f,
                contrast = 1.08f,
                saturation = 1.03f,
                warmth = 0.02f,
                sharpen = 0.34f,
                denoise = 0.62f,
                blackFloor = 0f,
                mono = false
            )
            ImproveProfile.CRISP -> LocalGradeProfile(
                shadowLift = 0.12f,
                highlightRecover = 0.10f,
                contrast = 1.15f,
                saturation = 1.14f,
                warmth = 0.01f,
                sharpen = 0.65f,
                denoise = 0.26f,
                blackFloor = 0f,
                mono = false
            )
            ImproveProfile.FILMIC -> LocalGradeProfile(
                shadowLift = 0.12f,
                highlightRecover = 0.12f,
                contrast = 1.05f,
                saturation = 0.92f,
                warmth = 0.03f,
                sharpen = 0.38f,
                denoise = 0.30f,
                blackFloor = 10f,
                mono = false
            )
            ImproveProfile.MONO -> LocalGradeProfile(
                shadowLift = 0.14f,
                highlightRecover = 0.10f,
                contrast = 1.22f,
                saturation = 0f,
                warmth = 0f,
                sharpen = 0.50f,
                denoise = 0.35f,
                blackFloor = 4f,
                mono = true
            )
        }
    }

    suspend fun enhanceSavedPhoto(
        context: Context,
        sourceUri: Uri,
        preset: ImproveProfile = ImproveProfile.BALANCED
    ): Result<LocalDslrResult> = withContext(Dispatchers.Default) {
        runCatching {
            val profile = resolveProfile(preset)

            val bitmap = loadScaledBitmap(context, sourceUri)
            val enhanced = try {
                applyEnhancement(bitmap, profile)
            } finally {
                bitmap.recycle()
            }

            val bytes = ByteArrayOutputStream().use { out ->
                enhanced.compress(Bitmap.CompressFormat.JPEG, 94, out)
                out.toByteArray()
            }
            val outW = enhanced.width
            val outH = enhanced.height
            enhanced.recycle()

            val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
            val fileName = "IMG_IMP_$stamp.jpg"
            val savedUri = saveToMediaStore(context, bytes, fileName)

            LocalDslrResult(
                savedUri = savedUri,
                fileName = fileName,
                width = outW,
                height = outH,
                fileSizeBytes = bytes.size,
                profileLabel = preset.label
            )
        }
    }

    private fun applyEnhancement(srcBitmap: Bitmap, profile: LocalGradeProfile): Bitmap {
        val w = srcBitmap.width
        val h = srcBitmap.height
        val total = w * h
        val pixels = IntArray(total)
        srcBitmap.getPixels(pixels, 0, w, 0, 0, w, h)

        val luma = FloatArray(total)
        val denR = FloatArray(total)
        val denG = FloatArray(total)
        val denB = FloatArray(total)

        // Pass 1: edge-preserving shadow/midtone denoise
        for (y in 0 until h) {
            val yUp = if (y > 0) y - 1 else 0
            val yDn = if (y < h - 1) y + 1 else h - 1
            for (x in 0 until w) {
                val p = y * w + x
                val px = pixels[p]
                val r0 = ((px ushr 16) and 0xFF).toFloat()
                val g0 = ((px ushr 8) and 0xFF).toFloat()
                val b0 = (px and 0xFF).toFloat()
                val l0 = 0.2126f * r0 + 0.7152f * g0 + 0.0722f * b0
                luma[p] = l0

                val shadowFactor = (1f - l0 / 220f).coerceAtLeast(0.15f)
                val strength = profile.denoise * shadowFactor
                if (strength < 0.05f || x == 0 || y == 0 || x == w - 1 || y == h - 1) {
                    denR[p] = r0
                    denG[p] = g0
                    denB[p] = b0
                    continue
                }

                var sr = r0 * 2f
                var sg = g0 * 2f
                var sb = b0 * 2f
                var sw = 2f

                val n0 = pixels[yUp * w + x]
                val n1 = pixels[yDn * w + x]
                val n2 = pixels[y * w + (x - 1)]
                val n3 = pixels[y * w + (x + 1)]
                val neighbors = intArrayOf(n0, n1, n2, n3)
                for (npx in neighbors) {
                    val nr = ((npx ushr 16) and 0xFF).toFloat()
                    val ng = ((npx ushr 8) and 0xFF).toFloat()
                    val nb = (npx and 0xFF).toFloat()
                    val nl = 0.2126f * nr + 0.7152f * ng + 0.0722f * nb
                    val diff = abs(nl - l0)
                    if (diff < 26f) {
                        val wt = strength * (1f - diff / 26f)
                        sr += nr * wt
                        sg += ng * wt
                        sb += nb * wt
                        sw += wt
                    }
                }
                denR[p] = sr / sw
                denG[p] = sg / sw
                denB[p] = sb / sw
            }
        }

        // Pass 2: clarity unsharp mask + dynamic range curve + DSLR tone
        val outPixels = IntArray(total)
        val warmR = 1f + profile.warmth
        val warmB = 1f - profile.warmth
        val sharp = profile.sharpen

        for (y in 0 until h) {
            val yUp = if (y > 0) y - 1 else 0
            val yDn = if (y < h - 1) y + 1 else h - 1
            for (x in 0 until w) {
                val p = y * w + x
                var r = denR[p]
                var g = denG[p]
                var b = denB[p]

                if (sharp > 0f && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
                    val avgLum = (
                        luma[yUp * w + x] +
                            luma[yDn * w + x] +
                            luma[y * w + (x - 1)] +
                            luma[y * w + (x + 1)]
                        ) * 0.25f
                    val detail = luma[p] - avgLum
                    if (abs(detail) > 2.2f) {
                        val boost = (detail * sharp).coerceIn(-18f, 18f)
                        r += boost
                        g += boost
                        b += boost
                    }
                }

                val lumNorm = ((0.2126f * r + 0.7152f * g + 0.0722f * b) / 255f).coerceIn(0f, 1f)
                val shadowGain = profile.shadowLift * (1f - lumNorm).pow(2.2f)
                val highlightCut = profile.highlightRecover * lumNorm.pow(2.6f)
                val drMult = 1f + shadowGain - highlightCut
                r *= drMult
                g *= drMult
                b *= drMult

                r = (r - 128f) * profile.contrast + 128f
                g = (g - 128f) * profile.contrast + 128f
                b = (b - 128f) * profile.contrast + 128f

                r *= warmR
                b *= warmB

                val lOut = 0.2126f * r + 0.7152f * g + 0.0722f * b
                if (profile.mono) {
                    r = lOut
                    g = lOut
                    b = lOut
                } else {
                    r = lOut + (r - lOut) * profile.saturation
                    g = lOut + (g - lOut) * profile.saturation
                    b = lOut + (b - lOut) * profile.saturation
                }

                if (profile.blackFloor > 0f) {
                    val floor = profile.blackFloor
                    val scale = (255f - floor) / 255f
                    r = floor + r * scale
                    g = floor + g * scale
                    b = floor + b * scale
                }

                val ri = r.roundToInt().coerceIn(0, 255)
                val gi = g.roundToInt().coerceIn(0, 255)
                val bi = b.roundToInt().coerceIn(0, 255)
                outPixels[p] = (0xFF shl 24) or (ri shl 16) or (gi shl 8) or bi
            }
        }

        val outBitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        outBitmap.setPixels(outPixels, 0, w, 0, 0, w, h)
        return outBitmap
    }

    private fun loadScaledBitmap(context: Context, uri: Uri): Bitmap {
        val rawBytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IllegalStateException("Gagal membaca foto dari galeri.")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        val maxSide = max(bounds.outWidth, bounds.outHeight)
        var sample = 1
        while (maxSide / sample > MAX_PROCESS_SIDE * 2) {
            sample *= 2
        }
        val decoded = BitmapFactory.decodeByteArray(
            rawBytes,
            0,
            rawBytes.size,
            BitmapFactory.Options().apply { inSampleSize = sample }
        ) ?: throw IllegalStateException("Gagal mendekode foto.")

        val scale = min(1f, MAX_PROCESS_SIDE.toFloat() / max(decoded.width, decoded.height).coerceAtLeast(1))
        if (scale >= 1f) return decoded
        val tw = (decoded.width * scale).roundToInt().coerceAtLeast(64)
        val th = (decoded.height * scale).roundToInt().coerceAtLeast(64)
        return Bitmap.createScaledBitmap(decoded, tw, th, true).also {
            if (it !== decoded) decoded.recycle()
        }
    }

    private fun saveToMediaStore(context: Context, bytes: ByteArray, fileName: String): Uri {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_DCIM}/KameraPro")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val resolver = context.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Gagal membuat entri MediaStore.")
        try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
                ?: throw IllegalStateException("Gagal menulis hasil Improve Gambar.")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            return uri
        } catch (err: Exception) {
            resolver.delete(uri, null, null)
            throw err
        }
    }
}
