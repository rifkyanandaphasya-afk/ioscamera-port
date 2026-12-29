package com.kameralabs.s21fe

import android.app.Application
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.Uri
import android.util.Size
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2

enum class CameraMode(val labelId: String) {
    PHOTO("Foto"),
    PORTRAIT("Potret"),
    PRO("Pro"),
    VIDEO("Video")
}

enum class FlashState(val labelId: String) {
    OFF("Mati"),
    AUTO("Otomatis"),
    ON("Nyala"),
    TORCH("Senter")
}

enum class AspectRatioOption(val label: String, val ratio: Float?) {
    RATIO_4_3("4:3", 4f / 3f),
    RATIO_16_9("16:9", 16f / 9f),
    RATIO_1_1("1:1", 1f),
    FULL("FULL", null)
}

enum class GridMode(val labelId: String) {
    OFF("Mati"),
    RULE_OF_THIRDS("3×3"),
    GOLDEN_RATIO("Rasio Emas")
}

enum class LutPreset(val label: String, val descriptionId: String) {
    NORMAL("Normal", "Tampilan standar kamera"),
    NATURAL("Natural", "Kontras lembut & kulit realistis"),
    FLAT_LOG("Flat/LOG", "Simulasi pratinjau datar (non-destruktif)")
}

enum class CaptureFormat(val label: String) {
    JPEG("JPEG"),
    RAW_JPEG("RAW+JPG")
}

data class FocusPointState(
    val xFraction: Float,
    val yFraction: Float,
    val isLocked: Boolean,
    val timestampMs: Long
)

data class ManualSettings(
    val autoIso: Boolean = true,
    val iso: Int = 200,
    val autoShutter: Boolean = true,
    val shutterSpeedNs: Long = 10_000_000L, // 1/100s
    val autoFocus: Boolean = true,
    val focusDistance: Float = 0f, // 0f = infinity
    val awbLocked: Boolean = false,
    val whiteBalanceMode: Int = android.hardware.camera2.CaptureRequest.CONTROL_AWB_MODE_AUTO,
    val evIndex: Int = 0
)

data class ExifInspectorData(
    val uri: Uri?,
    val fileName: String,
    val resolution: String,
    val focalLength: String,
    val iso: String,
    val shutterSpeed: String,
    val aperture: String,
    val fileSizeText: String,
    val format: String
)

data class HistogramSnapshot(
    val bins: FloatArray = FloatArray(32),
    val highlightClippingPercent: Float = 0f
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is HistogramSnapshot) return false
        return highlightClippingPercent == other.highlightClippingPercent &&
            bins.contentEquals(other.bins)
    }

    override fun hashCode(): Int {
        return 31 * bins.contentHashCode() + highlightClippingPercent.hashCode()
    }
}

data class CameraHudUiState(
    val hasPermissions: Boolean = false,
    val isFrontCamera: Boolean = false,
    val mode: CameraMode = CameraMode.PHOTO,
    val flashState: FlashState = FlashState.OFF,
    val timerSeconds: Int = 0,
    val aspectRatio: AspectRatioOption = AspectRatioOption.RATIO_4_3,
    val captureFormat: CaptureFormat = CaptureFormat.JPEG,
    val gridMode: GridMode = GridMode.OFF,
    val showLevel: Boolean = true,
    val showHistogram: Boolean = true,
    val nightEnabled: Boolean = false,
    val hdrEnabled: Boolean = true,
    val oisEnabled: Boolean = true,
    val eisEnabled: Boolean = true,
    val audioMeterEnabled: Boolean = true,
    val soundEnabled: Boolean = true,
    val micEnabled: Boolean = true,
    val lutPreset: LutPreset = LutPreset.NORMAL,
    val showLutTooltip: Boolean = false,
    val currentZoomRatio: Float = 1.0f,
    val activeZoomLabel: String = "1x Main",
    val activeLens: CameraLensSpec? = null,
    val discoveredSet: DiscoveredCameraSet? = null,
    val manual: ManualSettings = ManualSettings(),
    val focusPoint: FocusPointState? = null,
    val rollDegrees: Float = 0f,
    val isLevelLocked: Boolean = false,
    val histogram: HistogramSnapshot = HistogramSnapshot(),
    val audioDbLevel: Float = -60f,
    val isRecording: Boolean = false,
    val recordingSeconds: Long = 0L,
    val countdownSeconds: Int? = null,
    val isCapturing: Boolean = false,
    val lastCaptureUri: Uri? = null,
    val lastCaptureExif: ExifInspectorData? = null,
    val showSettingsSheet: Boolean = false,
    val showInspectorSheet: Boolean = false,
    val statusToast: String? = null,
    val previewSize: Size = Size(1440, 1080),
    val aiDslrPrompt: String = AiDslrClient.DEFAULT_PROMPT,
    val aiDslrBackendUrl: String = BuildConfig.AI_ENHANCE_BACKEND_URL,
    val aiDslrProcessing: Boolean = false
)

/**
 * ViewModel holding camera HUD StateFlow plus Rotation Vector horizon sensor listener.
 */
class CameraHudViewModel(application: Application) : AndroidViewModel(application), SensorEventListener {

    private val _uiState = MutableStateFlow(CameraHudUiState())
    val uiState: StateFlow<CameraHudUiState> = _uiState.asStateFlow()

    private val sensorManager =
        application.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val rotationVectorSensor: Sensor? =
        sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)

    private val rotationMatrix = FloatArray(9)
    private val orientationAngles = FloatArray(3)
    private var smoothedRoll = 0f

    private val prefs =
        application.getSharedPreferences("kamera_pro_prefs", Context.MODE_PRIVATE)

    init {
        val savedBackendUrl = prefs.getString("ai_dslr_backend_url", null)
            ?.takeIf { it.isNotBlank() }
            ?: BuildConfig.AI_ENHANCE_BACKEND_URL
        val discovered = CameraCapabilityDiscovery.discover(application)
        val initialLens = discovered.backLenses.firstOrNull { it.role == LensRole.MAIN_WIDE }
            ?: discovered.backLenses.firstOrNull()
        _uiState.update {
            it.copy(
                discoveredSet = discovered,
                activeLens = initialLens,
                activeZoomLabel = initialLens?.displayLabel ?: "1x Main",
                oisEnabled = initialLens?.supportsOis ?: false,
                eisEnabled = initialLens?.supportsEis ?: false,
                aiDslrBackendUrl = savedBackendUrl
            )
        }
    }

    fun startHorizonSensor() {
        rotationVectorSensor?.let {
            sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_UI)
        }
    }

    fun stopHorizonSensor() {
        sensorManager.unregisterListener(this)
    }

    override fun onSensorChanged(event: SensorEvent) {
        if (event.sensor.type != Sensor.TYPE_ROTATION_VECTOR) return
        SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values)
        SensorManager.getOrientation(rotationMatrix, orientationAngles)
        // Compute roll relative to upright portrait frame (smoothly damped)
        val rawPitch = Math.toDegrees(asin(rotationMatrix[7].coerceIn(-1f, 1f).toDouble())).toFloat()
        val rawRoll = if (abs(rawPitch) > 65f) {
            // Device nearly flat (document/top-down angle): avoid unstable jitter
            0f
        } else {
            Math.toDegrees(atan2(-rotationMatrix[6].toDouble(), rotationMatrix[8].toDouble())).toFloat()
                .coerceIn(-45f, 45f)
        }
        smoothedRoll = smoothedRoll * 0.78f + rawRoll * 0.22f
        val locked = abs(smoothedRoll) <= 0.8f
        _uiState.update {
            it.copy(rollDegrees = smoothedRoll, isLevelLocked = locked)
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    override fun onCleared() {
        super.onCleared()
        stopHorizonSensor()
    }

    fun setPermissionsGranted(granted: Boolean) {
        _uiState.update { it.copy(hasPermissions = granted) }
    }

    fun refreshCapabilities() {
        val discovered = CameraCapabilityDiscovery.discover(getApplication())
        _uiState.update { state ->
            val currentLens = if (state.isFrontCamera) {
                discovered.frontLens
            } else {
                discovered.backLenses.firstOrNull {
                    it.logicalCameraId == state.activeLens?.logicalCameraId &&
                        it.physicalCameraId == state.activeLens?.physicalCameraId
                } ?: discovered.backLenses.firstOrNull { it.role == LensRole.MAIN_WIDE }
                    ?: discovered.backLenses.firstOrNull()
            }
            state.copy(
                discoveredSet = discovered,
                activeLens = currentLens,
                captureFormat = if (currentLens?.supportsRawSensor == true) state.captureFormat else CaptureFormat.JPEG
            )
        }
    }

    fun setMode(mode: CameraMode) {
        _uiState.update { it.copy(mode = mode, focusPoint = null) }
    }

    fun cycleFlash() {
        _uiState.update { state ->
            val supportsFlash = state.activeLens?.supportsFlash ?: false
            if (!supportsFlash) return@update state.copy(statusToast = "Flash tidak tersedia pada lensa ini")
            val next = if (state.mode == CameraMode.VIDEO) {
                if (state.flashState == FlashState.TORCH) FlashState.OFF else FlashState.TORCH
            } else {
                when (state.flashState) {
                    FlashState.OFF -> FlashState.AUTO
                    FlashState.AUTO -> FlashState.ON
                    FlashState.ON -> FlashState.OFF
                    FlashState.TORCH -> FlashState.OFF
                }
            }
            state.copy(flashState = next)
        }
    }

    fun cycleTimer() {
        _uiState.update { state ->
            val next = when (state.timerSeconds) {
                0 -> 3
                3 -> 10
                else -> 0
            }
            state.copy(timerSeconds = next)
        }
    }

    fun cycleAspectRatio() {
        _uiState.update { state ->
            val vals = AspectRatioOption.entries
            val next = vals[(vals.indexOf(state.aspectRatio) + 1) % vals.size]
            state.copy(aspectRatio = next)
        }
    }

    fun toggleCaptureFormat() {
        _uiState.update { state ->
            val canRaw = state.activeLens?.supportsRawSensor == true
            if (!canRaw) {
                return@update state.copy(
                    captureFormat = CaptureFormat.JPEG,
                    statusToast = "Lensa aktif tidak mendukung RAW (DNG)"
                )
            }
            val next = if (state.captureFormat == CaptureFormat.JPEG) {
                CaptureFormat.RAW_JPEG
            } else {
                CaptureFormat.JPEG
            }
            state.copy(captureFormat = next)
        }
    }

    fun cycleGrid() {
        _uiState.update { state ->
            val vals = GridMode.entries
            state.copy(gridMode = vals[(vals.indexOf(state.gridMode) + 1) % vals.size])
        }
    }

    fun toggleLevel() = _uiState.update { it.copy(showLevel = !it.showLevel) }
    fun toggleHistogram() = _uiState.update { it.copy(showHistogram = !it.showHistogram) }
    fun toggleNight() = _uiState.update { it.copy(nightEnabled = !it.nightEnabled) }
    fun toggleHdr() = _uiState.update { it.copy(hdrEnabled = !it.hdrEnabled) }
    fun toggleOis() = _uiState.update { it.copy(oisEnabled = !it.oisEnabled) }
    fun toggleEis() = _uiState.update { it.copy(eisEnabled = !it.eisEnabled) }
    fun toggleMic() = _uiState.update { it.copy(micEnabled = !it.micEnabled) }
    fun toggleAudioMeter() = _uiState.update { it.copy(audioMeterEnabled = !it.audioMeterEnabled) }
    fun toggleSound() = _uiState.update { it.copy(soundEnabled = !it.soundEnabled) }
    fun toggleSettingsSheet(open: Boolean) = _uiState.update { it.copy(showSettingsSheet = open) }
    fun toggleInspectorSheet(open: Boolean) = _uiState.update { it.copy(showInspectorSheet = open) }
    fun dismissLutTooltip() = _uiState.update { it.copy(showLutTooltip = false) }
    fun clearToast() = _uiState.update { it.copy(statusToast = null) }

    fun cycleLutPreset() {
        _uiState.update { state ->
            val vals = LutPreset.entries
            val next = vals[(vals.indexOf(state.lutPreset) + 1) % vals.size]
            state.copy(
                lutPreset = next,
                showLutTooltip = next == LutPreset.FLAT_LOG
            )
        }
    }

    fun updateZoom(ratio: Float, label: String, backingLens: CameraLensSpec?) {
        _uiState.update { state ->
            val nextLens = backingLens ?: state.activeLens
            val nextFormat = if (nextLens?.supportsRawSensor == true) state.captureFormat else CaptureFormat.JPEG
            state.copy(
                currentZoomRatio = ratio.coerceIn(0.5f, 10f),
                activeZoomLabel = label,
                activeLens = nextLens,
                captureFormat = nextFormat
            )
        }
    }

    fun flipCamera() {
        _uiState.update { state ->
            val nextFront = !state.isFrontCamera
            val set = state.discoveredSet
            val lens = if (nextFront) set?.frontLens else {
                set?.backLenses?.firstOrNull { it.role == LensRole.MAIN_WIDE }
                    ?: set?.backLenses?.firstOrNull()
            }
            state.copy(
                isFrontCamera = nextFront,
                activeLens = lens,
                currentZoomRatio = 1.0f,
                activeZoomLabel = if (nextFront) "Depan" else (lens?.displayLabel ?: "1x Main"),
                captureFormat = CaptureFormat.JPEG,
                focusPoint = null
            )
        }
    }

    fun updateManual(transform: (ManualSettings) -> ManualSettings) {
        _uiState.update { it.copy(manual = transform(it.manual)) }
    }

    fun setFocusPoint(xFraction: Float, yFraction: Float, locked: Boolean) {
        _uiState.update {
            it.copy(
                focusPoint = FocusPointState(
                    xFraction = xFraction,
                    yFraction = yFraction,
                    isLocked = locked,
                    timestampMs = System.currentTimeMillis()
                )
            )
        }
    }

    fun clearFocusPoint() = _uiState.update { it.copy(focusPoint = null) }

    fun updateHistogram(snapshot: HistogramSnapshot) {
        _uiState.update { it.copy(histogram = snapshot) }
    }

    fun updateAudioDb(db: Float) {
        _uiState.update { it.copy(audioDbLevel = db.coerceIn(-60f, 0f)) }
    }

    fun setRecordingState(recording: Boolean, seconds: Long = 0L) {
        _uiState.update { it.copy(isRecording = recording, recordingSeconds = seconds) }
    }

    fun setCountdown(seconds: Int?) = _uiState.update { it.copy(countdownSeconds = seconds) }
    fun setCapturing(capturing: Boolean) = _uiState.update { it.copy(isCapturing = capturing) }

    fun onCaptureSaved(uri: Uri, exif: ExifInspectorData) {
        _uiState.update {
            it.copy(lastCaptureUri = uri, lastCaptureExif = exif, isCapturing = false)
        }
    }

    fun showToast(message: String) {
        _uiState.update { it.copy(statusToast = message) }
    }

    fun updateAiDslrPrompt(prompt: String) {
        _uiState.update { it.copy(aiDslrPrompt = prompt.take(400)) }
    }

    fun updateAiDslrBackendUrl(url: String) {
        val trimmed = url.trim()
        prefs.edit().putString("ai_dslr_backend_url", trimmed).apply()
        _uiState.update { it.copy(aiDslrBackendUrl = trimmed) }
    }

    fun enhanceLastCaptureWithAi() {
        val snapshot = _uiState.value
        val sourceUri = snapshot.lastCaptureUri
        if (sourceUri == null) {
            showToast("Ambil foto dulu sebelum memproses AI DSLR")
            return
        }
        if (snapshot.aiDslrProcessing) return

        val backendUrl = snapshot.aiDslrBackendUrl.trim()
        if (backendUrl.isEmpty()) {
            _uiState.update {
                it.copy(
                    showSettingsSheet = true,
                    statusToast = "Isi URL Server AI DSLR di Pengaturan terlebih dahulu"
                )
            }
            return
        }

        _uiState.update { it.copy(aiDslrProcessing = true, statusToast = "Memproses AI DSLR...") }
        viewModelScope.launch {
            val result = AiDslrClient.enhanceSavedPhoto(
                context = getApplication(),
                sourceUri = sourceUri,
                backendBaseUrl = backendUrl,
                prompt = snapshot.aiDslrPrompt
            )
            result.onSuccess { enhanced ->
                val sizeKb = (enhanced.fileSizeBytes / 1024).coerceAtLeast(1)
                val prevExif = snapshot.lastCaptureExif
                val updatedExif = prevExif?.copy(
                    uri = enhanced.savedUri,
                    fileName = enhanced.fileName,
                    resolution = if (enhanced.width > 0 && enhanced.height > 0) {
                        "${enhanced.width}×${enhanced.height}"
                    } else {
                        prevExif.resolution
                    },
                    fileSizeText = "$sizeKb KB",
                    format = "AI DSLR (FLUX)"
                ) ?: ExifInspectorData(
                    uri = enhanced.savedUri,
                    fileName = enhanced.fileName,
                    resolution = "${enhanced.width}×${enhanced.height}",
                    focalLength = "-",
                    iso = "-",
                    shutterSpeed = "-",
                    aperture = "-",
                    fileSizeText = "$sizeKb KB",
                    format = "AI DSLR (FLUX)"
                )
                _uiState.update {
                    it.copy(
                        aiDslrProcessing = false,
                        lastCaptureUri = enhanced.savedUri,
                        lastCaptureExif = updatedExif,
                        statusToast = "Foto AI DSLR tersimpan ke DCIM/KameraPro"
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        aiDslrProcessing = false,
                        statusToast = err.message ?: "Gagal memproses AI DSLR"
                    )
                }
            }
        }
    }

    // Expose viewModelScope safely for CameraController binding helpers if needed
    val scope get() = viewModelScope
}
