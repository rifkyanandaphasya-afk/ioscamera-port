package com.kameralabs.s21fe

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.hardware.camera2.*
import android.hardware.camera2.params.MeteringRectangle
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.media.*
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.provider.MediaStore
import android.util.Size
import android.view.Surface
import android.view.TextureView
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Production-grade Camera2 controller tailored for Samsung Galaxy S21 FE.
 * Manages logical/physical camera opening, JPEG + RAW_SENSOR (DNG) capture,
 * manual CaptureRequest keys guarded against unsupported vendor restrictions,
 * OIS/EIS video recording, live AudioRecord dB meter, and safe lifecycle cleanup.
 */
class CameraController(
    private val context: Context,
    private val viewModel: CameraHudViewModel
) {
    private val cameraManager =
        context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var cameraExecutor: Executor = Executor { cmd -> cameraHandler?.post(cmd) ?: cmd.run() }

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var previewRequestBuilder: CaptureRequest.Builder? = null
    private var previewTextureView: TextureView? = null
    private var activeCharacteristics: CameraCharacteristics? = null
    private var activeLens: CameraLensSpec? = null

    private var jpegReader: ImageReader? = null
    private var rawReader: ImageReader? = null
    private var mediaRecorder: MediaRecorder? = null
    private var videoOutputFile: File? = null
    private var recordingTimerJob: Job? = null
    private var audioMeterJob: Job? = null
    private var histogramJob: Job? = null
    private var pendingRawResult: TotalCaptureResult? = null
    private var pendingRawImage: Image? = null
    private var lastCaptureTimeNs: Long = 0L
    private var isBurstActive = false
    private var isClosed = true
    private var livePhotoJob: Job? = null
    private var liveRecorder: MediaRecorder? = null
    private var liveOutputFile: File? = null
    @Volatile private var isLivePhotoActive = false
    @Volatile private var pendingLiveClipName: String? = null
    private val repeatingUpdateQueued = AtomicBoolean(false)
    private val soundPlayer = CameraSoundPlayer(context)

    fun hasCustomShutterAudio(): Boolean = soundPlayer.hasCustomShutter
    fun hasCustomBurstAudio(): Boolean = soundPlayer.hasCustomBurst

    fun release() {
        stopBackgroundThread()
        soundPlayer.release()
    }

    fun attachTextureView(textureView: TextureView) {
        previewTextureView = textureView
    }

    fun startBackgroundThread() {
        isClosed = false
        if (cameraThread == null) {
            cameraThread = HandlerThread("Camera2BgThread").apply { start() }
            cameraHandler = Handler(cameraThread!!.looper)
        }
        startHistogramSampler()
    }

    fun stopBackgroundThread() {
        isClosed = true
        stopAudioMeter()
        stopHistogramSampler()
        recordingTimerJob?.cancel()
        recordingTimerJob = null
        closeCamera()
        cameraThread?.quitSafely()
        runCatching { cameraThread?.join(500) }
        cameraThread = null
        cameraHandler = null
    }

    @SuppressLint("MissingPermission")
    fun openCamera(lens: CameraLensSpec?) {
        val state = viewModel.uiState.value
        if (!state.hasPermissions || isClosed) return
        val textureView = previewTextureView ?: return
        if (!textureView.isAvailable) return

        val targetLens = lens ?: state.discoveredSet?.backLenses?.firstOrNull() ?: return
        val sameLogicalOpen = cameraDevice?.id == targetLens.logicalCameraId &&
            activeLens?.physicalCameraId == targetLens.physicalCameraId &&
            captureSession != null

        if (sameLogicalOpen) {
            activeLens = targetLens
            updateRepeatingRequest()
            return
        }

        closeCamera()
        activeLens = targetLens

        val openId = resolveSafeOpenId(targetLens)
        activeCharacteristics = runCatching { cameraManager.getCameraCharacteristics(openId) }.getOrNull()

        val callback = object : CameraDevice.StateCallback() {
            override fun onOpened(device: CameraDevice) {
                if (isClosed) {
                    device.close()
                    return
                }
                cameraDevice = device
                createCaptureSession(device, targetLens, isVideo = state.mode == CameraMode.VIDEO)
            }

            override fun onDisconnected(device: CameraDevice) {
                device.close()
                cameraDevice = null
                viewModel.showToast("Kamera terputus oleh sistem")
            }

            override fun onError(device: CameraDevice, error: Int) {
                device.close()
                cameraDevice = null
                val reason = when (error) {
                    ERROR_CAMERA_IN_USE -> "Kamera sedang dipakai aplikasi lain"
                    ERROR_MAX_CAMERAS_IN_USE -> "Batas maksimum kamera tercapai"
                    ERROR_CAMERA_DISABLED -> "Kamera dinonaktifkan oleh kebijakan perangkat"
                    else -> "Kesalahan kamera ($error)"
                }
                viewModel.showToast(reason)
            }
        }

        try {
            cameraManager.openCamera(openId, callback, cameraHandler)
        } catch (e: SecurityException) {
            viewModel.showToast("Izin kamera ditolak")
        } catch (e: Exception) {
            // Samsung vendor fallback: retry logical default ID if physical standalone ID was blocked
            val fallbackId = state.discoveredSet?.defaultBackLogicalId
            if (fallbackId != null && fallbackId != openId) {
                runCatching {
                    activeCharacteristics = cameraManager.getCameraCharacteristics(fallbackId)
                    cameraManager.openCamera(fallbackId, callback, cameraHandler)
                }.onFailure {
                    viewModel.showToast("Gagal membuka kamera: ${it.message}")
                }
            } else {
                viewModel.showToast("Gagal membuka kamera: ${e.message}")
            }
        }
    }

    private fun resolveSafeOpenId(lens: CameraLensSpec): String {
        // When physical ID is nested inside a logical multi-camera, always open the logical parent
        // and switch smoothly via CONTROL_ZOOM_RATIO or OutputConfiguration.setPhysicalCameraId().
        return lens.logicalCameraId
    }

    private fun createCaptureSession(
        device: CameraDevice,
        lens: CameraLensSpec,
        isVideo: Boolean
    ) {
        val textureView = previewTextureView ?: return
        val surfaceTexture = textureView.surfaceTexture ?: return
        val streamMap = activeCharacteristics?.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        val previewChoices = streamMap?.getOutputSizes(SurfaceTexture::class.java)?.toList()
            ?.takeIf { it.isNotEmpty() }
            ?: lens.jpegSizes.ifEmpty { listOf(Size(1920, 1080)) }
        val previewSize = chooseOptimalSize(
            previewChoices,
            textureView.width.coerceAtLeast(1080),
            textureView.height.coerceAtLeast(1440),
            viewModel.uiState.value.aspectRatio
        )
        surfaceTexture.setDefaultBufferSize(previewSize.width, previewSize.height)
        viewModel.updatePreviewSize(previewSize)
        textureView.post { configurePreviewTransform(textureView, previewSize) }
        val previewSurface = Surface(surfaceTexture)

        val outputConfigs = mutableListOf<OutputConfiguration>()
        val targets = mutableListOf<Surface>()

        val previewConfig = OutputConfiguration(previewSurface)
        if (lens.physicalCameraId != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching { previewConfig.setPhysicalCameraId(lens.physicalCameraId) }
        }
        outputConfigs += previewConfig
        targets += previewSurface

        val state = viewModel.uiState.value
        val captureSize = lens.jpegSizes.firstOrNull() ?: previewSize

        jpegReader?.close()
        jpegReader = ImageReader.newInstance(captureSize.width, captureSize.height, ImageFormat.JPEG, 3).apply {
            setOnImageAvailableListener({ reader ->
                val img = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                val bytes = ByteArray(img.planes[0].buffer.remaining())
                img.planes[0].buffer.get(bytes)
                img.close()
                saveJpegAsync(bytes, captureSize, lens)
            }, cameraHandler)
        }
        val jpegConfig = OutputConfiguration(jpegReader!!.surface)
        if (lens.physicalCameraId != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching { jpegConfig.setPhysicalCameraId(lens.physicalCameraId) }
        }
        outputConfigs += jpegConfig
        targets += jpegReader!!.surface

        rawReader?.close()
        rawReader = null
        if (!isVideo && state.captureFormat == CaptureFormat.RAW_JPEG && lens.supportsRawSensor) {
            val rawSize = lens.rawSizes.firstOrNull()
            if (rawSize != null) {
                rawReader = ImageReader.newInstance(rawSize.width, rawSize.height, ImageFormat.RAW_SENSOR, 2).apply {
                    setOnImageAvailableListener({ reader ->
                        val img = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                        pendingRawImage?.close()
                        pendingRawImage = img
                        tryWritePendingDng(lens)
                    }, cameraHandler)
                }
                val rawConfig = OutputConfiguration(rawReader!!.surface)
                if (lens.physicalCameraId != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    runCatching { rawConfig.setPhysicalCameraId(lens.physicalCameraId) }
                }
                outputConfigs += rawConfig
                targets += rawReader!!.surface
            }
        }

        val sessionCallback = object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(session: CameraCaptureSession) {
                if (cameraDevice == null || isClosed) return
                captureSession = session
                val template = if (isVideo) CameraDevice.TEMPLATE_RECORD else CameraDevice.TEMPLATE_PREVIEW
                previewRequestBuilder = runCatching {
                    device.createCaptureRequest(template).apply { addTarget(previewSurface) }
                }.getOrNull()
                updateRepeatingRequest()
                if (isVideo) startAudioMeter() else stopAudioMeter()
            }

            override fun onConfigureFailed(session: CameraCaptureSession) {
                viewModel.showToast("Konfigurasi sesi kamera gagal; mencoba mode dasar")
            }
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val config = SessionConfiguration(
                    SessionConfiguration.SESSION_REGULAR,
                    outputConfigs,
                    cameraExecutor,
                    sessionCallback
                )
                device.createCaptureSession(config)
            } else {
                @Suppress("DEPRECATION")
                device.createCaptureSession(targets, sessionCallback, cameraHandler)
            }
        } catch (e: Exception) {
            viewModel.showToast("Sesi kamera gagal: ${e.message}")
        }
    }

    /**
     * Safely applies zoom, flash/torch, OIS/EIS, and Pro manual CaptureRequest keys.
     * Coalesces rapid calls onto cameraHandler so pinch/interpolation stays smooth.
     */
    fun updateRepeatingRequest(immediate: Boolean = false) {
        val handler = cameraHandler
        if (handler == null || immediate) {
            applyRepeatingRequestInternal()
            return
        }
        if (repeatingUpdateQueued.compareAndSet(false, true)) {
            handler.post {
                repeatingUpdateQueued.set(false)
                applyRepeatingRequestInternal()
            }
        }
    }

    private fun applyRepeatingRequestInternal() {
        if (isClosed) return
        val session = captureSession ?: return
        val builder = previewRequestBuilder ?: return
        val lens = activeLens ?: return
        val state = viewModel.uiState.value

        applyCommonRequestKeys(builder, lens, state, isStillCapture = false)
        // Always keep precapture/AF triggers idle during repeating preview
        runCatching {
            builder.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER, CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER_IDLE)
        }

        runCatching {
            session.setRepeatingRequest(builder.build(), null, cameraHandler)
        }.onFailure {
            // Samsung vendor quirk: retry without optional stabilization/manual keys
            runCatching {
                builder.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                session.setRepeatingRequest(builder.build(), null, cameraHandler)
            }
        }
    }

    private fun effectiveFlashSupported(lens: CameraLensSpec, state: CameraHudUiState): Boolean {
        if (lens.supportsFlash) return true
        val charHasFlash = activeCharacteristics?.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        if (charHasFlash) return true
        return !state.isFrontCamera && state.discoveredSet?.backLenses?.any { it.supportsFlash } == true
    }

    private fun supportedAeModes(): IntArray {
        return activeCharacteristics?.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_MODES)
            ?: intArrayOf(CaptureRequest.CONTROL_AE_MODE_ON)
    }

    private fun computeLocalLensZoom(globalZoom: Float, lens: CameraLensSpec): Float {
        // Logical multi-cameras accept zoom relative to 1x main wide lens directly.
        // Standalone physical child lenses use 1.0x relative to their own focal length.
        val rawLocal = if (
            lens.physicalCameraId != null ||
            lens.role == LensRole.MAIN_WIDE ||
            lens.role == LensRole.FRONT ||
            lens.supportsLogicalMultiCamera
        ) {
            globalZoom
        } else {
            globalZoom / lens.nominalZoomRatio.coerceAtLeast(0.1f)
        }
        return rawLocal.coerceIn(lens.zoomRatioRange.lower, lens.zoomRatioRange.upper)
    }

    private fun applyCommonRequestKeys(
        builder: CaptureRequest.Builder,
        lens: CameraLensSpec,
        state: CameraHudUiState,
        isStillCapture: Boolean
    ) {
        // Zoom ratio (API 30+) or safe crop region fallback with optical lens ratio continuity
        val localZoom = computeLocalLensZoom(state.currentZoomRatio, lens)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            runCatching { builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, localZoom) }
        } else {
            val rect = activeCharacteristics?.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
            if (rect != null && localZoom > 1.0f) {
                val z = localZoom.coerceIn(1f, lens.zoomRatioRange.upper)
                val cw = (rect.width() / z).toInt()
                val ch = (rect.height() / z).toInt()
                val left = (rect.width() - cw) / 2
                val top = (rect.height() - ch) / 2
                runCatching {
                    builder.set(CaptureRequest.SCALER_CROP_REGION, Rect(left, top, left + cw, top + ch))
                }
            }
        }

        // OIS & EIS stabilization toggles guarded by lens capabilities
        if (lens.supportsOis) {
            runCatching {
                builder.set(
                    CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE,
                    if (state.oisEnabled) CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_ON
                    else CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_OFF
                )
            }
        }
        if (lens.supportsEis && state.mode == CameraMode.VIDEO) {
            runCatching {
                builder.set(
                    CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE,
                    if (state.eisEnabled) CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_ON
                    else CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF
                )
            }
        }

        // Pro manual controls applied BEFORE flash so AE mode never silently clobbers torch/flash.
        val m = state.manual
        val isManualExposure = state.mode == CameraMode.PRO &&
            lens.supportsManualSensor &&
            (!m.autoIso || !m.autoShutter)

        if (isManualExposure) {
            runCatching {
                builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF)
                val isoVal = lens.isoRange?.let { m.iso.coerceIn(it.lower, it.upper) } ?: m.iso
                val expVal = lens.exposureTimeRangeNs?.let { m.shutterSpeedNs.coerceIn(it.lower, it.upper) }
                    ?: m.shutterSpeedNs
                builder.set(CaptureRequest.SENSOR_SENSITIVITY, isoVal)
                builder.set(CaptureRequest.SENSOR_EXPOSURE_TIME, expVal)
            }
        } else {
            runCatching {
                if (lens.evRange != null) {
                    val ev = m.evIndex.coerceIn(lens.evRange.lower, lens.evRange.upper)
                    builder.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, ev)
                }
            }
        }

        // Flash / Torch synchronization (Samsung Camera2 HAL compatible)
        val canFlash = effectiveFlashSupported(lens, state)
        val aeModes = supportedAeModes()
        runCatching {
            if (!canFlash || state.flashState == FlashState.OFF) {
                if (!isManualExposure) {
                    builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                }
                builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF)
            } else {
                when (state.flashState) {
                    FlashState.TORCH -> {
                        if (!isManualExposure) {
                            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                        }
                        builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH)
                    }
                    FlashState.ON -> {
                        if (isStillCapture) {
                            if (isManualExposure) {
                                builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_SINGLE)
                            } else if (aeModes.contains(CaptureRequest.CONTROL_AE_MODE_ON_ALWAYS_FLASH)) {
                                // Camera2 contract: FLASH_MODE_OFF when AE mode drives always-flash
                                builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_ALWAYS_FLASH)
                                builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF)
                            } else {
                                builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                                builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_SINGLE)
                            }
                        } else {
                            if (!isManualExposure) {
                                builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                            }
                            builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF)
                        }
                    }
                    FlashState.AUTO -> {
                        if (!isManualExposure && aeModes.contains(CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH)) {
                            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH)
                        } else if (!isManualExposure) {
                            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                        }
                        builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF)
                    }
                    FlashState.OFF -> {
                        if (!isManualExposure) {
                            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                        }
                        builder.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF)
                    }
                }
            }
        }

        // Manual Focus distance
        if (state.mode == CameraMode.PRO && !m.autoFocus && lens.minFocusDistance > 0f) {
            runCatching {
                builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF)
                builder.set(
                    CaptureRequest.LENS_FOCUS_DISTANCE,
                    m.focusDistance.coerceIn(0f, lens.minFocusDistance)
                )
            }
        } else {
            runCatching {
                builder.set(
                    CaptureRequest.CONTROL_AF_MODE,
                    if (state.mode == CameraMode.VIDEO) CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO
                    else CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE
                )
            }
        }

        // White Balance & AWB Lock
        if (lens.supportsAwbLock) {
            runCatching { builder.set(CaptureRequest.CONTROL_AWB_LOCK, m.awbLocked) }
        }
        runCatching { builder.set(CaptureRequest.CONTROL_AWB_MODE, m.whiteBalanceMode) }

        // Edge / noise quality hint for still capture
        if (isStillCapture) {
            runCatching {
                builder.set(
                    CaptureRequest.NOISE_REDUCTION_MODE,
                    if (state.nightEnabled) CaptureRequest.NOISE_REDUCTION_MODE_HIGH_QUALITY
                    else CaptureRequest.NOISE_REDUCTION_MODE_FAST
                )
                builder.set(CaptureRequest.EDGE_MODE, CaptureRequest.EDGE_MODE_HIGH_QUALITY)
            }
        }
    }

    /** Tap-to-focus & optional AE/AF lock metering region. */
    fun triggerFocusAndMetering(xFraction: Float, yFraction: Float, lock: Boolean) {
        val session = captureSession ?: return
        val builder = previewRequestBuilder ?: return
        val rect = activeCharacteristics?.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE) ?: return

        val cx = (xFraction.coerceIn(0f, 1f) * rect.width()).toInt()
        val cy = (yFraction.coerceIn(0f, 1f) * rect.height()).toInt()
        val half = (minOf(rect.width(), rect.height()) * 0.08f).toInt()
        val meterRect = MeteringRectangle(
            (cx - half).coerceAtLeast(0),
            (cy - half).coerceAtLeast(0),
            (half * 2).coerceAtMost(rect.width()),
            (half * 2).coerceAtMost(rect.height()),
            MeteringRectangle.METERING_WEIGHT_MAX
        )

        runCatching {
            builder.set(CaptureRequest.CONTROL_AF_REGIONS, arrayOf(meterRect))
            builder.set(CaptureRequest.CONTROL_AE_REGIONS, arrayOf(meterRect))
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
            if (activeLens?.supportsAeLock == true) {
                builder.set(CaptureRequest.CONTROL_AE_LOCK, lock)
            }
            session.capture(builder.build(), null, cameraHandler)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_IDLE)
            session.setRepeatingRequest(builder.build(), null, cameraHandler)
        }
    }

    /** Single, RAW+JPEG, or 3-second Live Photo capture with Samsung-safe AE precapture. */
    fun capturePhoto(isBurst: Boolean = false) {
        val state = viewModel.uiState.value
        if (!isBurst && state.livePhotoEnabled && state.mode == CameraMode.PHOTO) {
            captureLivePhoto()
            return
        }
        val device = cameraDevice ?: return
        val session = captureSession ?: return
        val lens = activeLens ?: return
        val jpegTarget = jpegReader?.surface ?: return

        viewModel.setCapturing(true)

        val isManualExposure = state.mode == CameraMode.PRO &&
            lens.supportsManualSensor &&
            (!state.manual.autoIso || !state.manual.autoShutter)
        val needsPrecapture = !isBurst &&
            !isManualExposure &&
            effectiveFlashSupported(lens, state) &&
            (state.flashState == FlashState.ON || state.flashState == FlashState.AUTO)

        val previewBuilder = previewRequestBuilder
        if (needsPrecapture && previewBuilder != null && cameraHandler != null) {
            val captured = AtomicBoolean(false)
            val fallbackRunnable = Runnable {
                if (captured.compareAndSet(false, true)) {
                    executeStillCapture(device, session, lens, jpegTarget, state, isBurst = false)
                }
            }
            val precaptureCb = object : CameraCaptureSession.CaptureCallback() {
                override fun onCaptureCompleted(
                    session: CameraCaptureSession,
                    request: CaptureRequest,
                    result: TotalCaptureResult
                ) {
                    val aeState = result.get(CaptureResult.CONTROL_AE_STATE)
                    val ready = aeState == null ||
                        aeState == CaptureResult.CONTROL_AE_STATE_CONVERGED ||
                        aeState == CaptureResult.CONTROL_AE_STATE_FLASH_REQUIRED ||
                        aeState == CaptureResult.CONTROL_AE_STATE_LOCKED
                    if (ready && captured.compareAndSet(false, true)) {
                        cameraHandler?.removeCallbacks(fallbackRunnable)
                        executeStillCapture(device, session, lens, jpegTarget, state, isBurst = false)
                    }
                }
            }

            runCatching {
                applyCommonRequestKeys(previewBuilder, lens, state, isStillCapture = true)
                previewBuilder.set(
                    CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER,
                    CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER_START
                )
                session.capture(previewBuilder.build(), precaptureCb, cameraHandler)
                cameraHandler?.postDelayed(fallbackRunnable, 700L)
            }.onFailure {
                cameraHandler?.removeCallbacks(fallbackRunnable)
                if (captured.compareAndSet(false, true)) {
                    executeStillCapture(device, session, lens, jpegTarget, state, isBurst = false)
                }
            }
        } else {
            executeStillCapture(device, session, lens, jpegTarget, state, isBurst = isBurst)
        }
    }

    private fun executeStillCapture(
        device: CameraDevice,
        session: CameraCaptureSession,
        lens: CameraLensSpec,
        jpegTarget: Surface,
        state: CameraHudUiState,
        isBurst: Boolean
    ) {
        val captureBuilder = runCatching {
            device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
        }.getOrElse {
            viewModel.setCapturing(false)
            return
        }

        captureBuilder.addTarget(jpegTarget)
        if (state.captureFormat == CaptureFormat.RAW_JPEG && rawReader != null && lens.supportsRawSensor) {
            captureBuilder.addTarget(rawReader!!.surface)
        }

        applyCommonRequestKeys(captureBuilder, lens, state, isStillCapture = true)
        captureBuilder.set(CaptureRequest.JPEG_QUALITY, 96.toByte())
        captureBuilder.set(CaptureRequest.JPEG_ORIENTATION, lens.sensorOrientation)

        if (!isBurst) {
            soundPlayer.playShutter(state.soundEnabled)
        }

        val callback = object : CameraCaptureSession.CaptureCallback() {
            override fun onCaptureCompleted(
                session: CameraCaptureSession,
                request: CaptureRequest,
                result: TotalCaptureResult
            ) {
                lastCaptureTimeNs = result.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L
                pendingRawResult = result
                tryWritePendingDng(lens)
                if (!isBurst && (state.flashState == FlashState.ON || state.flashState == FlashState.AUTO)) {
                    updateRepeatingRequest()
                }
            }

            override fun onCaptureFailed(
                session: CameraCaptureSession,
                request: CaptureRequest,
                failure: CaptureFailure
            ) {
                viewModel.setCapturing(false)
                viewModel.showToast("Gagal mengambil foto")
            }
        }

        runCatching {
            session.capture(captureBuilder.build(), callback, cameraHandler)
        }.onFailure {
            viewModel.setCapturing(false)
            viewModel.showToast("Error capture: ${it.message}")
        }
    }

    fun startBurstCapture() {
        if (isBurstActive) return
        isBurstActive = true
        ioScope.launch {
            var count = 0
            while (isBurstActive && count < 10) {
                val soundOn = viewModel.uiState.value.soundEnabled
                soundPlayer.playBurst(soundOn)
                withContext(Dispatchers.Main) { capturePhoto(isBurst = true) }
                count++
                delay(180)
            }
        }
    }

    fun stopBurstCapture() {
        isBurstActive = false
    }

    private fun tryWritePendingDng(lens: CameraLensSpec) {
        val img = pendingRawImage ?: return
        val res = pendingRawResult ?: return
        val chars = activeCharacteristics ?: return
        pendingRawImage = null
        pendingRawResult = null

        ioScope.launch {
            runCatching {
                val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, "RAW_$stamp.dng")
                    put(MediaStore.Images.Media.MIME_TYPE, "image/x-adobe-dng")
                    put(MediaStore.Images.Media.RELATIVE_PATH, "DCIM/KameraPro")
                }
                val uri = context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        val creator = DngCreator(chars, res)
                        try {
                            creator.setOrientation(ExifInterface.ORIENTATION_NORMAL)
                            creator.writeImage(out, img)
                        } finally {
                            creator.close()
                        }
                    }
                    viewModel.showToast("DNG + JPEG tersimpan")
                }
            }.onFailure {
                viewModel.showToast("Gagal menyimpan RAW: ${it.message}")
            }
            img.close()
        }
    }

    /**
     * Captures a 3-second Live Photo: still JPEG key frame + companion 3s MP4 clip
     * saved to DCIM/KameraPro. Falls back cleanly to a 2-surface preview+record session
     * with TextureView bitmap still capture if the HAL rejects 3 simultaneous outputs.
     */
    fun captureLivePhoto() {
        if (isLivePhotoActive || mediaRecorder != null || isClosed) return
        val device = cameraDevice ?: return
        val lens = activeLens ?: return
        val textureView = previewTextureView ?: return
        val surfaceTexture = textureView.surfaceTexture ?: return
        val state = viewModel.uiState.value

        isLivePhotoActive = true
        viewModel.setCapturing(true)
        viewModel.setLivePhotoProgress(true, 0f)

        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val mp4Name = "LIVE_$stamp.mp4"
        val outFile = File(context.cacheDir, mp4Name)
        liveOutputFile = outFile
        pendingLiveClipName = mp4Name

        val size = lens.videoSizes.firstOrNull { it.width <= 1920 && it.height <= 1080 } ?: Size(1280, 720)
        val withAudio = state.micEnabled &&
            context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        stopAudioMeter()

        val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION") MediaRecorder()
        }

        val prepared = runCatching {
            if (withAudio) {
                recorder.setAudioSource(MediaRecorder.AudioSource.CAMCORDER)
            }
            recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setOutputFile(outFile.absolutePath)
            recorder.setVideoEncodingBitRate(12_000_000)
            recorder.setVideoFrameRate(30)
            recorder.setVideoSize(size.width, size.height)
            recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            if (withAudio) {
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            }
            recorder.setMaxDuration(LIVE_PHOTO_DURATION_MS.toInt())
            recorder.setOrientationHint(lens.sensorOrientation)
            recorder.prepare()
        }.isSuccess

        if (!prepared) {
            runCatching { recorder.release() }
            outFile.delete()
            liveOutputFile = null
            pendingLiveClipName = null
            isLivePhotoActive = false
            viewModel.setLivePhotoProgress(false, 0f)
            viewModel.showToast("Clip Live gagal disiapkan; mengambil foto biasa")
            val session = captureSession
            val jpegTarget = jpegReader?.surface
            if (session != null && jpegTarget != null) {
                executeStillCapture(device, session, lens, jpegTarget, state, isBurst = false)
            } else {
                viewModel.setCapturing(false)
            }
            return
        }

        liveRecorder = recorder
        val jpegSurface = jpegReader?.surface
        startLiveSession(
            device = device,
            lens = lens,
            textureView = textureView,
            surfaceTexture = surfaceTexture,
            recorder = recorder,
            jpegSurface = jpegSurface,
            mp4Name = mp4Name,
            stamp = stamp,
            state = state
        )
    }

    private fun startLiveSession(
        device: CameraDevice,
        lens: CameraLensSpec,
        textureView: TextureView,
        surfaceTexture: SurfaceTexture,
        recorder: MediaRecorder,
        jpegSurface: Surface?,
        mp4Name: String,
        stamp: String,
        state: CameraHudUiState
    ) {
        val previewSurface = Surface(surfaceTexture)
        val recordSurface = recorder.surface
        val targets = if (jpegSurface != null) {
            listOf(previewSurface, recordSurface, jpegSurface)
        } else {
            listOf(previewSurface, recordSurface)
        }

        val builder = runCatching {
            device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
                addTarget(previewSurface)
                addTarget(recordSurface)
            }
        }.getOrNull()

        if (builder == null) {
            previewSurface.release()
            finishLivePhoto(save = false, mp4Name = mp4Name, restorePreview = true)
            viewModel.showToast("Gagal membuat permintaan Foto Live")
            return
        }

        applyCommonRequestKeys(builder, lens, state, isStillCapture = false)
        previewRequestBuilder = builder

        runCatching {
            @Suppress("DEPRECATION")
            device.createCaptureSession(
                targets,
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        if (isClosed || liveRecorder !== recorder || cameraDevice !== device) {
                            session.close()
                            return
                        }
                        captureSession = session
                        val started = runCatching {
                            session.setRepeatingRequest(builder.build(), null, cameraHandler)
                            recorder.start()
                        }.isSuccess
                        if (!started) {
                            finishLivePhoto(save = false, mp4Name = mp4Name, restorePreview = true)
                            viewModel.showToast("Gagal memulai rekaman Foto Live")
                            return
                        }

                        soundPlayer.playShutter(state.soundEnabled)

                        if (jpegSurface != null) {
                            val stillBuilder = runCatching {
                                device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                                    addTarget(jpegSurface)
                                }
                            }.getOrNull()
                            if (stillBuilder != null) {
                                applyCommonRequestKeys(stillBuilder, lens, state, isStillCapture = true)
                                stillBuilder.set(CaptureRequest.JPEG_QUALITY, 95.toByte())
                                stillBuilder.set(CaptureRequest.JPEG_ORIENTATION, lens.sensorOrientation)
                                runCatching {
                                    session.capture(stillBuilder.build(), null, cameraHandler)
                                }
                            }
                        } else {
                            // 2-surface fallback: grab still key frame directly from preview
                            captureLiveFallbackBitmap(textureView, lens, stamp, mp4Name)
                        }

                        livePhotoJob?.cancel()
                        livePhotoJob = ioScope.launch {
                            val startMs = android.os.SystemClock.elapsedRealtime()
                            var elapsed = 0L
                            while (isActive && !isClosed && isLivePhotoActive && elapsed < LIVE_PHOTO_DURATION_MS) {
                                delay(80L)
                                elapsed = android.os.SystemClock.elapsedRealtime() - startMs
                                val progress = (elapsed.toFloat() / LIVE_PHOTO_DURATION_MS).coerceIn(0f, 1f)
                                viewModel.setLivePhotoProgress(true, progress)
                            }
                            if (isLivePhotoActive) {
                                withContext(Dispatchers.Main) {
                                    finishLivePhoto(save = true, mp4Name = mp4Name, restorePreview = true)
                                }
                            }
                        }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        session.close()
                        if (jpegSurface != null && !isClosed && liveRecorder === recorder) {
                            // Retry cleanly with 2-surface preview + record session
                            startLiveSession(
                                device = device,
                                lens = lens,
                                textureView = textureView,
                                surfaceTexture = surfaceTexture,
                                recorder = recorder,
                                jpegSurface = null,
                                mp4Name = mp4Name,
                                stamp = stamp,
                                state = state
                            )
                        } else {
                            finishLivePhoto(save = false, mp4Name = mp4Name, restorePreview = true)
                            viewModel.showToast("Sesi Foto Live gagal dikonfigurasi")
                        }
                    }

                    override fun onClosed(session: CameraCaptureSession) {
                        previewSurface.release()
                    }
                },
                cameraHandler
            )
        }.onFailure {
            previewSurface.release()
            finishLivePhoto(save = false, mp4Name = mp4Name, restorePreview = true)
            viewModel.showToast("Error Foto Live: ${it.message}")
        }
    }

    private fun captureLiveFallbackBitmap(
        textureView: TextureView,
        lens: CameraLensSpec,
        stamp: String,
        mp4Name: String
    ) {
        ioScope.launch {
            val bmp = runCatching {
                withContext(Dispatchers.Main) { textureView.getBitmap() }
            }.getOrNull() ?: return@launch
            val baos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 92, baos)
            val bytes = baos.toByteArray()
            val size = Size(bmp.width, bmp.height)
            bmp.recycle()
            saveJpegBytesInternal(bytes, size, lens, "LIVE_$stamp.jpg", mp4Name)
        }
    }

    private fun finishLivePhoto(save: Boolean, mp4Name: String, restorePreview: Boolean) {
        val recorder = liveRecorder ?: return
        liveRecorder = null
        livePhotoJob?.cancel()
        livePhotoJob = null
        isLivePhotoActive = false
        viewModel.setLivePhotoProgress(false, 0f)
        viewModel.setCapturing(false)

        runCatching { captureSession?.stopRepeating() }
        val stoppedOk = save && runCatching { recorder.stop() }.isSuccess
        runCatching { recorder.release() }

        val file = liveOutputFile
        liveOutputFile = null
        pendingLiveClipName = null

        if (file != null && stoppedOk && file.exists() && file.length() > 0L) {
            ioScope.launch {
                val resolver = context.contentResolver
                var targetUri: Uri? = null
                try {
                    val values = ContentValues().apply {
                        put(MediaStore.Video.Media.DISPLAY_NAME, mp4Name)
                        put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                        put(MediaStore.Video.Media.RELATIVE_PATH, "DCIM/KameraPro")
                        put(MediaStore.Video.Media.IS_PENDING, 1)
                    }
                    val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                        ?: error("MediaStore tidak dapat membuat clip Live")
                    targetUri = uri
                    val out = resolver.openOutputStream(uri) ?: error("Output stream clip Live null")
                    out.use { stream -> file.inputStream().use { it.copyTo(stream) } }
                    resolver.update(
                        uri,
                        ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) },
                        null,
                        null
                    )
                    viewModel.onLiveClipSaved(uri, mp4Name)
                } catch (_: Exception) {
                    targetUri?.let { runCatching { resolver.delete(it, null, null) } }
                    viewModel.showToast("Gagal menyimpan clip Live 3 dtk")
                } finally {
                    file.delete()
                }
            }
        } else {
            file?.delete()
            if (save) {
                viewModel.showToast("Rekaman Foto Live terlalu singkat / gagal")
            }
        }

        if (restorePreview && !isClosed) {
            openCamera(viewModel.uiState.value.activeLens)
        }
    }

    private fun saveJpegAsync(bytes: ByteArray, size: Size, lens: CameraLensSpec) {
        val liveClip = pendingLiveClipName
        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val fileName = if (liveClip != null) "LIVE_$stamp.jpg" else "IMG_$stamp.jpg"
        saveJpegBytesInternal(bytes, size, lens, fileName, liveClip)
    }

    private fun saveJpegBytesInternal(
        bytes: ByteArray,
        size: Size,
        lens: CameraLensSpec,
        fileName: String,
        liveClipName: String?
    ) {
        ioScope.launch {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                put(MediaStore.Images.Media.RELATIVE_PATH, "DCIM/KameraPro")
            }
            val uri = context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                val shutterStr = if (lastCaptureTimeNs > 0L) {
                    val inv = (1_000_000_000.0 / lastCaptureTimeNs).roundToInt()
                    if (inv > 1) "1/${inv}s" else "${String.format("%.1f", lastCaptureTimeNs / 1e9)}s"
                } else "-"
                val exifData = ExifInspectorData(
                    uri = uri,
                    fileName = fileName,
                    resolution = "${size.width}×${size.height}",
                    focalLength = "${String.format("%.1f", lens.focalLengthMm)} mm (~${lens.equivalent35mm.roundToInt()}mm)",
                    iso = "ISO ${viewModel.uiState.value.manual.iso}",
                    shutterSpeed = shutterStr,
                    aperture = lens.aperture?.let { "f/$it" } ?: "-",
                    fileSizeText = String.format("%.2f MB", bytes.size / (1024.0 * 1024.0)),
                    format = if (liveClipName != null) "LIVE 3d (JPG+MP4)" else viewModel.uiState.value.captureFormat.label,
                    livePhotoClipName = liveClipName
                )
                viewModel.onCaptureSaved(uri, exifData)
            } else {
                viewModel.setCapturing(false)
            }
        }
    }

    companion object {
        const val LIVE_PHOTO_DURATION_MS = 3_000L
    }

    /** Lightweight luma histogram & highlight clipping sampler via TextureView bitmap. */
    private fun startHistogramSampler() {
        histogramJob?.cancel()
        histogramJob = ioScope.launch {
            while (isActive && !isClosed) {
                delay(220)
                val state = viewModel.uiState.value
                if (!state.showHistogram) continue
                val tv = previewTextureView ?: continue
                if (!tv.isAvailable) continue
                val bmp = runCatching {
                    withContext(Dispatchers.Main) { tv.getBitmap(96, 72) }
                }.getOrNull() ?: continue
                val snapshot = computeHistogram(bmp)
                bmp.recycle()
                viewModel.updateHistogram(snapshot)
            }
        }
    }

    private fun stopHistogramSampler() {
        histogramJob?.cancel()
        histogramJob = null
    }

    private fun computeHistogram(bmp: Bitmap): HistogramSnapshot {
        val bins = FloatArray(32)
        val total = bmp.width * bmp.height
        val pixels = IntArray(total)
        bmp.getPixels(pixels, 0, bmp.width, 0, 0, bmp.width, bmp.height)
        var clipped = 0
        for (px in pixels) {
            val r = (px shr 16) and 0xFF
            val g = (px shr 8) and 0xFF
            val b = px and 0xFF
            val luma = (0.2126f * r + 0.7152f * g + 0.0722f * b)
            val idx = ((luma / 255f) * 31f).toInt().coerceIn(0, 31)
            bins[idx] += 1f
            if (luma >= 248f) clipped++
        }
        val maxBin = bins.maxOrNull()?.coerceAtLeast(1f) ?: 1f
        for (i in bins.indices) bins[i] /= maxBin
        return HistogramSnapshot(
            bins = bins,
            highlightClippingPercent = (clipped * 100f) / max(1, total)
        )
    }

    /** Real-time AudioRecord dB meter during VIDEO mode. */
    @SuppressLint("MissingPermission")
    fun startAudioMeter() {
        if (audioMeterJob != null) return
        audioMeterJob = ioScope.launch {
            val sampleRate = 44100
            val bufSize = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(2048)

            val recorder = runCatching {
                AudioRecord(
                    MediaRecorder.AudioSource.CAMCORDER,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufSize
                )
            }.getOrNull() ?: return@launch

            val buffer = ShortArray(bufSize / 2)
            runCatching { recorder.startRecording() }.onFailure {
                recorder.release()
                return@launch
            }

            try {
                while (isActive && !isClosed) {
                    val read = recorder.read(buffer, 0, buffer.size)
                    if (read > 0 && viewModel.uiState.value.micEnabled) {
                        var sum = 0.0
                        for (i in 0 until read) sum += buffer[i] * buffer[i].toDouble()
                        val rms = sqrt(sum / read)
                        val db = if (rms > 1.0) (20.0 * log10(rms / 32767.0)).toFloat() else -60f
                        viewModel.updateAudioDb(db)
                    } else {
                        viewModel.updateAudioDb(-60f)
                    }
                    delay(80)
                }
            } finally {
                runCatching { recorder.stop() }
                recorder.release()
            }
        }
    }

    fun stopAudioMeter() {
        audioMeterJob?.cancel()
        audioMeterJob = null
    }

    fun toggleVideoRecording() {
        if (viewModel.uiState.value.isRecording) {
            stopVideoRecording()
        } else {
            startVideoRecording()
        }
    }

    private fun startVideoRecording() {
        val device = cameraDevice ?: return
        val lens = activeLens ?: return
        val textureView = previewTextureView ?: return
        val surfaceTexture = textureView.surfaceTexture ?: return
        val size = lens.videoSizes.firstOrNull { it.width <= 1920 } ?: Size(1920, 1080)
        surfaceTexture.setDefaultBufferSize(size.width, size.height)
        viewModel.updatePreviewSize(size)
        textureView.post { configurePreviewTransform(textureView, size) }

        val outFile = File(context.cacheDir, "VID_${System.currentTimeMillis()}.mp4")
        videoOutputFile = outFile

        val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION") MediaRecorder()
        }

        runCatching {
            if (viewModel.uiState.value.micEnabled) {
                recorder.setAudioSource(MediaRecorder.AudioSource.CAMCORDER)
            }
            recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setOutputFile(outFile.absolutePath)
            recorder.setVideoEncodingBitRate(18_000_000)
            recorder.setVideoFrameRate(30)
            recorder.setVideoSize(size.width, size.height)
            recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            if (viewModel.uiState.value.micEnabled) {
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            }
            recorder.setOrientationHint(lens.sensorOrientation)
            recorder.prepare()
        }.onFailure {
            recorder.release()
            viewModel.showToast("Gagal menyiapkan perekaman video")
            return
        }

        mediaRecorder = recorder
        val previewSurface = Surface(surfaceTexture)
        val recordSurface = recorder.surface

        val builder = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
            addTarget(previewSurface)
            addTarget(recordSurface)
        }
        applyCommonRequestKeys(builder, lens, viewModel.uiState.value, isStillCapture = false)
        previewRequestBuilder = builder

        runCatching {
            @Suppress("DEPRECATION")
            device.createCaptureSession(
                listOf(previewSurface, recordSurface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        captureSession = session
                        session.setRepeatingRequest(builder.build(), null, cameraHandler)
                        recorder.start()
                        viewModel.setRecordingState(true, 0L)
                        recordingTimerJob = ioScope.launch {
                            val start = System.currentTimeMillis()
                            while (isActive) {
                                delay(500)
                                viewModel.setRecordingState(true, (System.currentTimeMillis() - start) / 1000L)
                            }
                        }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        viewModel.showToast("Sesi rekam video gagal")
                    }
                },
                cameraHandler
            )
        }
    }

    private fun stopVideoRecording() {
        recordingTimerJob?.cancel()
        recordingTimerJob = null
        val rec = mediaRecorder
        mediaRecorder = null
        viewModel.setRecordingState(false, 0L)

        runCatching { rec?.stop() }
        rec?.release()

        val file = videoOutputFile
        if (file != null && file.exists() && file.length() > 0L) {
            ioScope.launch {
                val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
                val values = ContentValues().apply {
                    put(MediaStore.Video.Media.DISPLAY_NAME, "VID_$stamp.mp4")
                    put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                    put(MediaStore.Video.Media.RELATIVE_PATH, "DCIM/KameraPro")
                }
                val uri = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        file.inputStream().use { it.copyTo(out) }
                    }
                    viewModel.showToast("Video tersimpan ke Galeri")
                }
                file.delete()
            }
        }
        // Re-open standard preview session cleanly
        openCamera(activeLens)
    }

    fun configurePreviewTransform(
        textureView: TextureView? = previewTextureView,
        bufferSize: Size = viewModel.uiState.value.previewSize
    ) {
        val tv = textureView ?: return
        val viewW = tv.width.toFloat()
        val viewH = tv.height.toFloat()
        if (viewW <= 0f || viewH <= 0f || bufferSize.width <= 0 || bufferSize.height <= 0) return

        val rotation = tv.display?.rotation ?: Surface.ROTATION_0
        val matrix = Matrix()
        val centerX = viewW / 2f
        val centerY = viewH / 2f

        val isLandscapeDisplay = rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270
        val contentW = if (isLandscapeDisplay) {
            max(bufferSize.width, bufferSize.height).toFloat()
        } else {
            min(bufferSize.width, bufferSize.height).toFloat()
        }
        val contentH = if (isLandscapeDisplay) {
            min(bufferSize.width, bufferSize.height).toFloat()
        } else {
            max(bufferSize.width, bufferSize.height).toFloat()
        }

        if (isLandscapeDisplay) {
            val viewRect = RectF(0f, 0f, viewW, viewH)
            val bufferRect = RectF(0f, 0f, contentH, contentW)
            bufferRect.offset(centerX - bufferRect.centerX(), centerY - bufferRect.centerY())
            matrix.setRectToRect(viewRect, bufferRect, Matrix.ScaleToFit.FILL)
            val scale = max(viewH / contentH, viewW / contentW)
            matrix.postScale(scale, scale, centerX, centerY)
            matrix.postRotate((90 * (rotation - 2)).toFloat(), centerX, centerY)
        } else {
            val viewAspect = viewW / viewH
            val contentAspect = contentW / contentH
            val scaleX: Float
            val scaleY: Float
            if (contentAspect > viewAspect) {
                scaleX = contentAspect / viewAspect
                scaleY = 1f
            } else {
                scaleX = 1f
                scaleY = viewAspect / contentAspect
            }
            matrix.setScale(scaleX, scaleY, centerX, centerY)
        }
        tv.setTransform(matrix)
    }

    private fun chooseOptimalSize(
        choices: List<Size>,
        targetW: Int,
        targetH: Int,
        aspect: AspectRatioOption
    ): Size {
        val wantedRatio = aspect.ratio ?: (max(targetW, targetH).toFloat() / max(1, min(targetW, targetH)))
        val bounded = choices
            .filter { it.width <= 1920 && it.height <= 1920 && it.width >= 480 && it.height >= 480 }
            .ifEmpty { choices.filter { it.width <= 1920 && it.height <= 1920 } }
            .ifEmpty { choices }
        val minDiff = bounded.minOfOrNull { s ->
            abs((s.width.toFloat() / max(1, s.height)) - wantedRatio)
        } ?: 0f
        return bounded
            .filter { abs((it.width.toFloat() / max(1, it.height)) - wantedRatio) <= minDiff + 0.02f }
            .maxByOrNull { it.width.toLong() * it.height.toLong() }
            ?: bounded.firstOrNull()
            ?: Size(1440, 1080)
    }

    fun closeCamera() {
        livePhotoJob?.cancel()
        livePhotoJob = null
        if (liveRecorder != null) {
            finishLivePhoto(save = false, mp4Name = "", restorePreview = false)
        }
        runCatching { captureSession?.close() }
        captureSession = null
        runCatching { cameraDevice?.close() }
        cameraDevice = null
        jpegReader?.close()
        jpegReader = null
        rawReader?.close()
        rawReader = null
        pendingRawImage?.close()
        pendingRawImage = null
    }
}
