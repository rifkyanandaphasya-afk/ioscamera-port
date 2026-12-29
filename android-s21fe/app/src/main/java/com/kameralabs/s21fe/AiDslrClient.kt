package com.kameralabs.s21fe

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Result returned after enhancing a photo via the backend FLUX Kontext endpoint.
 */
data class AiDslrResult(
    val savedUri: Uri,
    val fileName: String,
    val width: Int,
    val height: Int,
    val fileSizeBytes: Int,
    val prompt: String
)

/**
 * Client for POST /api/ai-cam/enhance (FLUX Kontext [pro] hosted behind your backend server).
 * Keeps private API keys (FAL_KEY) strictly off the Android device.
 */
object AiDslrClient {

    const val DEFAULT_PROMPT = "perbaiki kualitas gambar seperti diambil menggunakan kamera dslr"
    private const val MAX_INPUT_SIDE = 1280
    private const val MAX_OUTPUT_BYTES = 15 * 1024 * 1024
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 65_000
    private const val MAX_PROMPT_LENGTH = 400

    suspend fun enhanceSavedPhoto(
        context: Context,
        sourceUri: Uri,
        backendBaseUrl: String,
        prompt: String = DEFAULT_PROMPT,
        guidanceScale: Double = 3.2
    ): Result<AiDslrResult> = withContext(Dispatchers.IO) {
        runCatching {
            val cleanBaseUrl = backendBaseUrl.trim().trimEnd('/')
            require(cleanBaseUrl.isNotEmpty()) {
                "URL server AI DSLR belum diisi. Atur di Pengaturan atau local.properties."
            }
            val parsedBase = URL(cleanBaseUrl)
            require(parsedBase.protocol.equals("https", ignoreCase = true)) {
                "URL server AI DSLR wajib memakai HTTPS."
            }
            require(parsedBase.userInfo == null) {
                "URL server AI DSLR tidak valid."
            }

            val endpoint = URL("$cleanBaseUrl/api/ai-cam/enhance")
            val jpegBytes = loadAndResizeJpeg(context, sourceUri)
            val base64Input = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
            val cleanPrompt = prompt.trim().ifEmpty { DEFAULT_PROMPT }.take(MAX_PROMPT_LENGTH)

            val requestBody = JSONObject().apply {
                put("imageBase64", "data:image/jpeg;base64,$base64Input")
                put("mimeType", "image/jpeg")
                put("prompt", cleanPrompt)
                put("guidanceScale", guidanceScale.coerceIn(1.5, 6.0))
            }.toString()

            val conn = (endpoint.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                setRequestProperty("Accept", "application/json")
            }

            val responseText: String
            val statusCode: Int
            try {
                conn.outputStream.use { os ->
                    os.write(requestBody.toByteArray(Charsets.UTF_8))
                }
                statusCode = conn.responseCode
                val stream = if (statusCode in 200..299) conn.inputStream else conn.errorStream
                responseText = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            } finally {
                conn.disconnect()
            }

            val json = runCatching { JSONObject(responseText) }.getOrNull()
            if (statusCode !in 200..299) {
                val msg = json?.optString("error")?.takeIf { it.isNotBlank() }
                    ?: "Server AI DSLR mengembalikan HTTP $statusCode."
                throw IllegalStateException(msg)
            }

            val dataUrl = json?.optString("dataUrl").orEmpty()
            require(dataUrl.startsWith("data:image/")) {
                "Respons server AI DSLR tidak memuat gambar hasil."
            }
            val commaIdx = dataUrl.indexOf(',')
            require(commaIdx > 0 && commaIdx < dataUrl.length - 1) {
                "Format data URL gambar tidak valid."
            }
            val header = dataUrl.substring(5, commaIdx)
            val mimeType = header.substringBefore(';').lowercase(Locale.ROOT)
            require(mimeType == "image/jpeg" || mimeType == "image/png" || mimeType == "image/webp") {
                "Tipe gambar hasil tidak didukung ($mimeType)."
            }

            val outputBytes = Base64.decode(dataUrl.substring(commaIdx + 1), Base64.DEFAULT)
            require(outputBytes.isNotEmpty() && outputBytes.size <= MAX_OUTPUT_BYTES) {
                "Ukuran gambar hasil AI DSLR tidak valid."
            }

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(outputBytes, 0, outputBytes.size, bounds)
            val ext = when (mimeType) {
                "image/png" -> "png"
                "image/webp" -> "webp"
                else -> "jpg"
            }
            val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
            val fileName = "IMG_DSLR_$stamp.$ext"
            val savedUri = saveToMediaStore(context, outputBytes, fileName, mimeType)

            AiDslrResult(
                savedUri = savedUri,
                fileName = fileName,
                width = bounds.outWidth.coerceAtLeast(0),
                height = bounds.outHeight.coerceAtLeast(0),
                fileSizeBytes = outputBytes.size,
                prompt = json?.optString("prompt")?.takeIf { it.isNotBlank() } ?: cleanPrompt
            )
        }
    }

    private fun loadAndResizeJpeg(context: Context, uri: Uri): ByteArray {
        val rawBytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IllegalStateException("Gagal membaca foto dari galeri.")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        val maxSide = max(bounds.outWidth, bounds.outHeight)
        var sampleSize = 1
        while (maxSide / sampleSize > MAX_INPUT_SIDE * 2) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, decodeOpts)
            ?: throw IllegalStateException("Gagal mendekode foto.")

        val scale = min(1f, MAX_INPUT_SIDE.toFloat() / max(decoded.width, decoded.height).coerceAtLeast(1))
        val targetW = (decoded.width * scale).roundToInt().coerceAtLeast(64)
        val targetH = (decoded.height * scale).roundToInt().coerceAtLeast(64)
        val resized = if (scale < 1f) {
            Bitmap.createScaledBitmap(decoded, targetW, targetH, true).also {
                if (it !== decoded) decoded.recycle()
            }
        } else {
            decoded
        }

        val out = ByteArrayOutputStream()
        try {
            resized.compress(Bitmap.CompressFormat.JPEG, 90, out)
            return out.toByteArray()
        } finally {
            resized.recycle()
        }
    }

    private fun saveToMediaStore(
        context: Context,
        bytes: ByteArray,
        fileName: String,
        mimeType: String
    ): Uri {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, mimeType)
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
                ?: throw IllegalStateException("Gagal menulis file hasil AI DSLR.")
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
