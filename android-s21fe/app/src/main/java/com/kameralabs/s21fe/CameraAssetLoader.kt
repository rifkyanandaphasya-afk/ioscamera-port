package com.kameralabs.s21fe

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaActionSound
import android.media.SoundPool
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/**
 * Lightweight, 100% offline preset/frame/shader asset loader and audio hook for S21 FE.
 *
 * Uses built-in org.json so no extra Gradle dependencies are required.
 * Never fetches remote URLs (such as canisterUrl / examples[] inside films.json).
 * Gracefully falls back to built-in minimal presets and MediaActionSound when optional
 * assets have not been committed into app/src/main/assets/ yet.
 */
data class FilmPreset(
    val id: String,
    val name: String,
    val type: String = "Color Negative",
    val iso: String = "400",
    val manufacturer: String = "Built-in",
    val origin: String = "",
    val grain: String = "Normal",
    val contrast: String = "Medium",
    val formats: List<String> = emptyList(),
    val bestFor: List<String> = emptyList(),
    val isFallback: Boolean = false
)

data class FrameDesignSize(
    val width: Int = 4096,
    val height: Int = 3072
)

data class FrameStyleSpec(
    val letterSpacingEm: Float = 0f,
    val lineSpacingMultiplier: Float = 1f,
    val gradientEndColor: String? = null,
    val strokeWidth: Float = 0f,
    val strokeColor: String? = null,
    val shadowRadius: Float = 0f,
    val shadowOffsetX: Float = 0f,
    val shadowOffsetY: Float = 0f,
    val shadowColor: String? = null
)

data class FramePlacementSpec(
    val x: Float = 0.5f,
    val y: Float = 0.5f,
    val anchorX: Float = 0.5f,
    val widthFraction: Float = 0.9f
)

data class FrameElementSpec(
    val type: String, // "text", "logo", "divider"
    val textType: String? = null,
    val logoType: String? = null,
    val overrideSource: String? = null,
    val alignment: String = "CENTER",
    val color: String? = null,
    val fontSize: Float = 0f,
    val fontWeight: String = "NORMAL",
    val fontFamily: String? = null,
    val format: String? = null,
    val text: String? = null,
    val textMap: Map<String, String> = emptyMap(),
    val line: Int = 0,
    val size: Float = 0f,
    val width: Float = 0f,
    val maxWidth: Float = 0f,
    val margin: Float = 0f,
    val light: Boolean = false,
    val orientation: String? = null,
    val length: Float = 0f,
    val thickness: Float = 0f,
    val style: FrameStyleSpec? = null,
    val placement: FramePlacementSpec? = null
)

data class FrameLayoutSpec(
    val position: String = "BORDER", // BORDER, OVERLAY, BOTH, IMAGE
    val backgroundColor: String? = "#FFFFFF",
    val borderColor: String? = null,
    val backgroundType: String? = null, // e.g., GAUSSIAN_BLUR
    val backgroundBlurRadius: Float = 0f,
    val imageResName: String? = null,
    val height: Float = 240f,
    val padding: Float = 24f,
    val verticalPadding: Float = 24f,
    val borderWidth: Float = 24f,
    val borderHeight: Float = 24f,
    val lineSpacing: Float = 0f,
    val elementSpacing: Float = 24f,
    val designSize: FrameDesignSize = FrameDesignSize()
)

data class FrameTemplate(
    val id: String,
    val displayName: String,
    val localizedNames: Map<String, String> = emptyMap(),
    val version: Int = 2,
    val editable: Boolean = true,
    val layout: FrameLayoutSpec = FrameLayoutSpec(),
    val elementsTop: List<FrameElementSpec> = emptyList(),
    val elements: List<FrameElementSpec> = emptyList(),
    val isFallback: Boolean = false
)

data class AssetAvailabilityFlags(
    val hasFilmsJson: Boolean = false,
    val filmPresetCount: Int = 0,
    val fotufilmStockCount: Int = 0,
    val hasLutConfig: Boolean = false,
    val hasSpektraManifest: Boolean = false,
    val frameJsonCount: Int = 0,
    val hasGlassShaderAssets: Boolean = false,
    val glassShaderFiles: List<String> = emptyList(),
    val hasCustomShutterAudio: Boolean = false,
    val hasCustomBurstAudio: Boolean = false
)

data class AssetCatalogSnapshot(
    val films: List<FilmPreset>,
    val frames: List<FrameTemplate>,
    val flags: AssetAvailabilityFlags
)

object CameraAssetLoader {

    private const val FILMS_JSON_PATH = "films.json"
    private const val FOTUFILM_STOCKS_DIR = "fotufilm/stocks"
    private const val LUTS_CONFIG_PATH = "luts/config.json"
    private const val SPEKTRA_MANIFEST_PATH = "spektrafilm/manifest.json"
    private const val FRAMES_DIR = "frames"
    private const val GLASS_SHADER_DIR = "shaders/frame_glass"

    fun loadCatalog(context: Context): AssetCatalogSnapshot {
        val loadedFilms = loadFilmsFromAssets(context)
        val hasFilmsJson = loadedFilms.isNotEmpty()
        val fotufilmCount = listFilesSafe(context, FOTUFILM_STOCKS_DIR).count { it.endsWith(".json") }
        val hasLutConfig = assetExists(context, LUTS_CONFIG_PATH)
        val hasSpektraManifest = assetExists(context, SPEKTRA_MANIFEST_PATH)

        val loadedFrames = loadFramesFromAssets(context)
        val shaderFiles = listFilesSafe(context, GLASS_SHADER_DIR)

        val finalFilms = if (hasFilmsJson) loadedFilms else buildFallbackFilms()
        val finalFrames = if (loadedFrames.isNotEmpty()) {
            listOf(buildNoFramePlaceholder()) + loadedFrames
        } else {
            buildFallbackFrames()
        }

        return AssetCatalogSnapshot(
            films = finalFilms,
            frames = finalFrames,
            flags = AssetAvailabilityFlags(
                hasFilmsJson = hasFilmsJson,
                filmPresetCount = loadedFilms.size,
                fotufilmStockCount = fotufilmCount,
                hasLutConfig = hasLutConfig,
                hasSpektraManifest = hasSpektraManifest,
                frameJsonCount = loadedFrames.size,
                hasGlassShaderAssets = shaderFiles.isNotEmpty(),
                glassShaderFiles = shaderFiles
            )
        )
    }

    /** Reads optional GLSL shader sources under assets/shaders/frame_glass/. */
    fun loadFrameGlassShaders(context: Context): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        val files = listFilesSafe(context, GLASS_SHADER_DIR)
        for (name in files) {
            val content = readAssetText(context, "$GLASS_SHADER_DIR/$name")
            if (content != null) {
                result[name] = content
            }
        }
        return result
    }

    private fun loadFilmsFromAssets(context: Context): List<FilmPreset> {
        val raw = readAssetText(context, FILMS_JSON_PATH) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            val parsed = ArrayList<FilmPreset>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id").trim()
                val name = obj.optString("name").trim()
                if (id.isEmpty() || name.isEmpty()) continue
                // Intentionally ignore canisterUrl & examples[] so app remains 100% offline.
                parsed += FilmPreset(
                    id = id,
                    name = name,
                    type = obj.optString("type", "Color Negative"),
                    iso = obj.optString("iso", "400"),
                    manufacturer = obj.optString("manufacturer", ""),
                    origin = obj.optString("origin", ""),
                    grain = obj.optString("grain", "Normal"),
                    contrast = obj.optString("contrast", "Medium"),
                    formats = readStringArray(obj.optJSONArray("formats")),
                    bestFor = readStringArray(obj.optJSONArray("bestFor")),
                    isFallback = false
                )
            }
            parsed
        }.getOrDefault(emptyList())
    }

    private fun loadFramesFromAssets(context: Context): List<FrameTemplate> {
        val frameFiles = listFilesSafe(context, FRAMES_DIR)
            .filter { it.endsWith(".json", ignoreCase = true) }
            .sorted()
        if (frameFiles.isEmpty()) return emptyList()

        val templates = mutableListOf<FrameTemplate>()
        for (fileName in frameFiles) {
            val text = readAssetText(context, "$FRAMES_DIR/$fileName") ?: continue
            val parsed = parseFrameJson(text, fallbackId = fileName.removeSuffix(".json"))
            if (parsed != null) {
                templates += parsed
            }
        }
        return templates
    }

    /** Parses frame template JSON v2 and v3 schemas safely. */
    private fun parseFrameJson(jsonText: String, fallbackId: String): FrameTemplate? {
        return runCatching {
            val root = JSONObject(jsonText)
            val id = root.optString("id").ifBlank { fallbackId }
            val names = readStringMap(root.optJSONObject("name"))
            val displayName = names["en"] ?: names.values.firstOrNull() ?: id
            val version = root.optInt("version", 2)
            val editable = root.optBoolean("editable", true)

            val layoutObj = root.optJSONObject("layout")
            val layout = if (layoutObj != null) {
                val dsObj = layoutObj.optJSONObject("designSize")
                FrameLayoutSpec(
                    position = layoutObj.optString("position", "BORDER"),
                    backgroundColor = layoutObj.optString("backgroundColor").ifBlank { null },
                    borderColor = layoutObj.optString("borderColor").ifBlank { null },
                    backgroundType = layoutObj.optString("backgroundType").ifBlank { null },
                    backgroundBlurRadius = layoutObj.optDouble("backgroundBlurRadius", 0.0).toFloat(),
                    imageResName = layoutObj.optString("imageResName").ifBlank { null },
                    height = layoutObj.optDouble("height", 240.0).toFloat(),
                    padding = layoutObj.optDouble("padding", 24.0).toFloat(),
                    verticalPadding = layoutObj.optDouble("verticalPadding", 24.0).toFloat(),
                    borderWidth = layoutObj.optDouble("borderWidth", 24.0).toFloat(),
                    borderHeight = layoutObj.optDouble("borderHeight", 24.0).toFloat(),
                    lineSpacing = layoutObj.optDouble("lineSpacing", 0.0).toFloat(),
                    elementSpacing = layoutObj.optDouble("elementSpacing", 24.0).toFloat(),
                    designSize = FrameDesignSize(
                        width = dsObj?.optInt("width", 4096) ?: 4096,
                        height = dsObj?.optInt("height", 3072) ?: 3072
                    )
                )
            } else {
                FrameLayoutSpec()
            }

            FrameTemplate(
                id = id,
                displayName = displayName,
                localizedNames = names,
                version = version,
                editable = editable,
                layout = layout,
                elementsTop = parseFrameElements(root.optJSONArray("elementsTop")),
                elements = parseFrameElements(root.optJSONArray("elements")),
                isFallback = false
            )
        }.getOrNull()
    }

    private fun parseFrameElements(arr: JSONArray?): List<FrameElementSpec> {
        if (arr == null) return emptyList()
        val list = ArrayList<FrameElementSpec>(arr.length())
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val styleObj = obj.optJSONObject("style")
            val style = if (styleObj != null) {
                FrameStyleSpec(
                    letterSpacingEm = styleObj.optDouble("letterSpacingEm", 0.0).toFloat(),
                    lineSpacingMultiplier = styleObj.optDouble("lineSpacingMultiplier", 1.0).toFloat(),
                    gradientEndColor = styleObj.optString("gradientEndColor").ifBlank { null },
                    strokeWidth = styleObj.optDouble("strokeWidth", 0.0).toFloat(),
                    strokeColor = styleObj.optString("strokeColor").ifBlank { null },
                    shadowRadius = styleObj.optDouble("shadowRadius", 0.0).toFloat(),
                    shadowOffsetX = styleObj.optDouble("shadowOffsetX", 0.0).toFloat(),
                    shadowOffsetY = styleObj.optDouble("shadowOffsetY", 0.0).toFloat(),
                    shadowColor = styleObj.optString("shadowColor").ifBlank { null }
                )
            } else {
                null
            }

            val placeObj = obj.optJSONObject("placement")
            val placement = if (placeObj != null) {
                FramePlacementSpec(
                    x = placeObj.optDouble("x", 0.5).toFloat(),
                    y = placeObj.optDouble("y", 0.5).toFloat(),
                    anchorX = placeObj.optDouble("anchorX", 0.5).toFloat(),
                    widthFraction = placeObj.optDouble("widthFraction", 0.9).toFloat()
                )
            } else {
                null
            }

            list += FrameElementSpec(
                type = obj.optString("type", "text"),
                textType = obj.optString("textType").ifBlank { null },
                logoType = obj.optString("logoType").ifBlank { null },
                overrideSource = obj.optString("overrideSource").ifBlank { null },
                alignment = obj.optString("alignment", "CENTER"),
                color = obj.optString("color").ifBlank { null },
                fontSize = obj.optDouble("fontSize", 0.0).toFloat(),
                fontWeight = obj.optString("fontWeight", "NORMAL"),
                fontFamily = obj.optString("fontFamily").ifBlank { null },
                format = obj.optString("format").ifBlank { null },
                text = obj.optString("text").ifBlank { null },
                textMap = readStringMap(obj.optJSONObject("textMap")),
                line = obj.optInt("line", 0),
                size = obj.optDouble("size", 0.0).toFloat(),
                width = obj.optDouble("width", 0.0).toFloat(),
                maxWidth = obj.optDouble("maxWidth", 0.0).toFloat(),
                margin = obj.optDouble("margin", 0.0).toFloat(),
                light = obj.optBoolean("light", false),
                orientation = obj.optString("orientation").ifBlank { null },
                length = obj.optDouble("length", 0.0).toFloat(),
                thickness = obj.optDouble("thickness", 0.0).toFloat(),
                style = style,
                placement = placement
            )
        }
        return list
    }

    private fun readStringArray(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        val list = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            val value = arr.optString(i).trim()
            if (value.isNotEmpty()) list += value
        }
        return list
    }

    private fun readStringMap(obj: JSONObject?): Map<String, String> {
        if (obj == null) return emptyMap()
        val map = LinkedHashMap<String, String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = obj.optString(k)
            if (v.isNotEmpty()) map[k] = v
        }
        return map
    }

    private fun listFilesSafe(context: Context, dir: String): List<String> {
        return runCatching { context.assets.list(dir)?.toList().orEmpty() }
            .getOrDefault(emptyList())
    }

    private fun assetExists(context: Context, path: String): Boolean {
        return try {
            context.assets.open(path).use { true }
        } catch (_: IOException) {
            false
        }
    }

    private fun readAssetText(context: Context, path: String): String? {
        return try {
            context.assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (_: IOException) {
            null
        }
    }

    private fun buildFallbackFilms(): List<FilmPreset> = listOf(
        FilmPreset(
            id = "builtin-standard",
            name = "Standar",
            type = "Digital",
            iso = "Auto",
            manufacturer = "Built-in",
            grain = "None",
            contrast = "Medium",
            isFallback = true
        ),
        FilmPreset(
            id = "kodak-portra-400",
            name = "Portra 400 (Ref)",
            type = "Color Negative",
            iso = "400",
            manufacturer = "Kodak",
            grain = "Fine",
            contrast = "Medium-High",
            isFallback = true
        ),
        FilmPreset(
            id = "cinestill-800t",
            name = "CineStill 800T (Ref)",
            type = "Color Negative",
            iso = "800",
            manufacturer = "Cinestill",
            grain = "Medium",
            contrast = "Low",
            isFallback = true
        ),
        FilmPreset(
            id = "ilford-hp5-plus",
            name = "Ilford HP5+ (Ref)",
            type = "Black & White",
            iso = "400",
            manufacturer = "Ilford",
            grain = "Fine",
            contrast = "Medium",
            isFallback = true
        )
    )

    private fun buildNoFramePlaceholder(): FrameTemplate = FrameTemplate(
        id = "none",
        displayName = "Tanpa Frame",
        localizedNames = mapOf("id" to "Tanpa Frame", "en" to "None"),
        version = 2,
        layout = FrameLayoutSpec(position = "OVERLAY", backgroundColor = "#00000000"),
        isFallback = true
    )

    private fun buildFallbackFrames(): List<FrameTemplate> = listOf(
        buildNoFramePlaceholder(),
        FrameTemplate(
            id = "classic_white",
            displayName = "White (Ref)",
            localizedNames = mapOf("id" to "Putih Klasik", "en" to "White"),
            version = 2,
            layout = FrameLayoutSpec(position = "BORDER", backgroundColor = "#FFFFFF"),
            isFallback = true
        ),
        FrameTemplate(
            id = "black_border",
            displayName = "Soft Focus (Ref)",
            localizedNames = mapOf("id" to "Fokus Lembut", "en" to "Soft Focus"),
            version = 2,
            layout = FrameLayoutSpec(
                position = "BORDER",
                backgroundColor = "#1E1E1E",
                backgroundType = "GAUSSIAN_BLUR",
                backgroundBlurRadius = 96f
            ),
            isFallback = true
        ),
        FrameTemplate(
            id = "time",
            displayName = "Time (Ref)",
            localizedNames = mapOf("id" to "Cap Waktu", "en" to "Time"),
            version = 2,
            layout = FrameLayoutSpec(position = "OVERLAY", backgroundColor = "#00000000"),
            isFallback = true
        )
    )
}

/**
 * Safe shutter/burst audio hook.
 * Loads optional assets/shutter.mp3 and assets/burst.mp3 via SoundPool;
 * automatically falls back to Android MediaActionSound.SHUTTER_CLICK when missing.
 */
class CameraSoundPlayer(context: Context) {

    private val soundPool: SoundPool = SoundPool.Builder()
        .setMaxStreams(4)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        )
        .build()

    private val fallbackSound: MediaActionSound? = runCatching {
        MediaActionSound().apply { load(MediaActionSound.SHUTTER_CLICK) }
    }.getOrNull()

    private var shutterSoundId: Int = 0
    private var burstSoundId: Int = 0
    private val loadedIds = mutableSetOf<Int>()

    @Volatile
    private var isReleased = false

    val hasCustomShutter: Boolean
    val hasCustomBurst: Boolean

    init {
        soundPool.setOnLoadCompleteListener { _, sampleId, status ->
            if (status == 0) {
                loadedIds.add(sampleId)
            }
        }
        shutterSoundId = loadAssetSound(context, SHUTTER_ASSET_PATH)
        burstSoundId = loadAssetSound(context, BURST_ASSET_PATH)
        hasCustomShutter = shutterSoundId != 0
        hasCustomBurst = burstSoundId != 0
    }

    fun playShutter(enabled: Boolean) {
        if (!enabled || isReleased) return
        if (shutterSoundId != 0 && loadedIds.contains(shutterSoundId)) {
            soundPool.play(shutterSoundId, 0.9f, 0.9f, 1, 0, 1.0f)
        } else {
            runCatching { fallbackSound?.play(MediaActionSound.SHUTTER_CLICK) }
        }
    }

    fun playBurst(enabled: Boolean) {
        if (!enabled || isReleased) return
        when {
            burstSoundId != 0 && loadedIds.contains(burstSoundId) -> {
                soundPool.play(burstSoundId, 0.75f, 0.75f, 1, 0, 1.0f)
            }
            shutterSoundId != 0 && loadedIds.contains(shutterSoundId) -> {
                soundPool.play(shutterSoundId, 0.6f, 0.6f, 1, 0, 1.08f)
            }
            else -> {
                runCatching { fallbackSound?.play(MediaActionSound.SHUTTER_CLICK) }
            }
        }
    }

    fun release() {
        isReleased = true
        runCatching { soundPool.release() }
        runCatching { fallbackSound?.release() }
    }

    private fun loadAssetSound(context: Context, assetPath: String): Int {
        return try {
            context.assets.openFd(assetPath).use { afd ->
                soundPool.load(afd, 1)
            }
        } catch (_: IOException) {
            0
        } catch (_: Exception) {
            0
        }
    }

    companion object {
        const val SHUTTER_ASSET_PATH = "shutter.mp3"
        const val BURST_ASSET_PATH = "burst.mp3"
    }
}
