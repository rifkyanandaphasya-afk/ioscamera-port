package com.kameralabs.s21fe

import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.RenderEffect
import android.graphics.SurfaceTexture
import android.hardware.camera2.CaptureRequest
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.TextureView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.abs
import kotlin.math.roundToInt

// AMOLED-Black & Deep Dark Navy palette
private val AmoledBlack = Color(0xFF05070B)
private val DeepNavy = Color(0xFF0D131F)
private val NavyGlass = Color(0xCC0D131F)
private val NavyBorder = Color(0x33FFFFFF)
private val AccentAmber = Color(0xFFFFD60A)
private val LevelGreen = Color(0xFF34C759)
private val RecordRed = Color(0xFFFF3B30)
private val MutedText = Color(0xFF9BA8BC)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CameraScreen(
    state: CameraHudUiState,
    viewModel: CameraHudViewModel,
    controller: CameraController,
    onRequestPermissions: () -> Unit,
    onOpenGallery: () -> Unit
) {
    val view = LocalView.current
    val haptic = LocalHapticFeedback.current
    val currentState by rememberUpdatedState(state)

    // Smoothly interpolate currentZoomRatio toward targetZoomRatio (~60fps easing)
    LaunchedEffect(state.targetZoomRatio) {
        while (true) {
            val live = viewModel.uiState.value
            if (abs(live.targetZoomRatio - live.currentZoomRatio) <= 0.005f) {
                if (live.currentZoomRatio != live.targetZoomRatio) {
                    viewModel.stepZoomTowardTarget(alpha = 1f)
                    controller.updateRepeatingRequest()
                }
                break
            }
            val changed = viewModel.stepZoomTowardTarget(alpha = 0.28f)
            if (changed) {
                controller.updateRepeatingRequest()
            }
            kotlinx.coroutines.delay(16L)
        }
    }

    // Re-trigger toast auto-dismiss
    LaunchedEffect(state.statusToast) {
        if (state.statusToast != null) {
            kotlinx.coroutines.delay(2200)
            viewModel.clearToast()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(AmoledBlack)
    ) {
        if (!state.hasPermissions) {
            PermissionPrompt(onRequestPermissions = onRequestPermissions)
            return@Box
        }

        // Full-screen gesture layer + aspect-accurate centered viewfinder (zero vertical stretch)
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val firstDown = awaitFirstDown(requireUnconsumed = false)
                        var prevX = firstDown.position.x
                        var dragAccum = 0f
                        var didPinch = false
                        var pinchZoom = currentState.targetZoomRatio
                        var tracking = true

                        while (tracking) {
                            val event = awaitPointerEvent()
                            val activeChanges = event.changes
                            val anyPressed = activeChanges.any { it.pressed }

                            if (activeChanges.size >= 2) {
                                if (!didPinch) {
                                    didPinch = true
                                    pinchZoom = currentState.targetZoomRatio
                                    viewModel.setPinching(true)
                                }
                                val zoomChange = event.calculateZoom()
                                if (!zoomChange.isNaN() && zoomChange != 1f) {
                                    val stops = currentState.discoveredSet?.zoomStops.orEmpty()
                                    val minZoom = (stops.minOfOrNull { it.ratio } ?: 0.6f).coerceAtMost(1f)
                                    val maxZoom = (stops.maxOfOrNull { it.ratio } ?: 10f).coerceAtLeast(10f)
                                    pinchZoom = (pinchZoom * zoomChange).coerceIn(minZoom, maxZoom)
                                    val label = formatZoomBadge(pinchZoom, stops)
                                    val matchingStop = stops.minByOrNull { abs(it.ratio - pinchZoom) }
                                    val nextLens = if (matchingStop != null && abs(matchingStop.ratio - pinchZoom) < 0.08f) {
                                        matchingStop.backingLens
                                    } else {
                                        currentState.activeLens
                                    }
                                    viewModel.setTargetZoom(pinchZoom, label, nextLens, immediate = false)
                                }
                                activeChanges.forEach { it.consume() }
                            } else if (!didPinch && activeChanges.size == 1) {
                                val single = activeChanges.first()
                                if (single.pressed) {
                                    val dx = single.position.x - prevX
                                    dragAccum += dx
                                    prevX = single.position.x
                                    if (abs(dragAccum) > 24f) {
                                        single.consume()
                                    }
                                }
                            }

                            if (!anyPressed) {
                                tracking = false
                            }
                        }

                        if (didPinch) {
                            viewModel.setPinching(false)
                        } else if (!currentState.isRecording && abs(dragAccum) > 120f) {
                            val modes = CameraMode.entries
                            val idx = modes.indexOf(currentState.mode)
                            val nextIdx = if (dragAccum < 0) (idx + 1).coerceAtMost(modes.lastIndex)
                            else (idx - 1).coerceAtLeast(0)
                            if (nextIdx != idx) {
                                viewModel.setMode(modes[nextIdx])
                                controller.openCamera(currentState.activeLens)
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            }
                        }
                    }
                }
        ) {
            val containerAspect = maxWidth.value / maxHeight.value.coerceAtLeast(1f)
            val targetPortraitAspect = when (state.aspectRatio) {
                AspectRatioOption.RATIO_4_3 -> 3f / 4f
                AspectRatioOption.RATIO_16_9 -> 9f / 16f
                AspectRatioOption.RATIO_1_1 -> 1f
                AspectRatioOption.FULL -> containerAspect
            }
            val frameModifier = if (state.aspectRatio == AspectRatioOption.FULL) {
                Modifier.fillMaxSize()
            } else if (targetPortraitAspect >= containerAspect) {
                Modifier.fillMaxWidth().aspectRatio(targetPortraitAspect)
            } else {
                Modifier.fillMaxHeight().aspectRatio(targetPortraitAspect)
            }

            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .then(frameModifier)
                    .clip(RoundedCornerShape(0.dp))
                    .pointerInput(Unit) {
                        detectTapGestures(
                            onTap = { offset ->
                                if (currentState.isPinching) return@detectTapGestures
                                val xf = offset.x / size.width.coerceAtLeast(1)
                                val yf = offset.y / size.height.coerceAtLeast(1)
                                viewModel.setFocusPoint(xf, yf, locked = false)
                                controller.triggerFocusAndMetering(xf, yf, lock = false)
                            },
                            onLongPress = { offset ->
                                if (currentState.isPinching) return@detectTapGestures
                                val xf = offset.x / size.width.coerceAtLeast(1)
                                val yf = offset.y / size.height.coerceAtLeast(1)
                                viewModel.setFocusPoint(xf, yf, locked = true)
                                controller.triggerFocusAndMetering(xf, yf, lock = true)
                                view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            }
                        )
                    }
            ) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        TextureView(ctx).apply {
                            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                                override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
                                    controller.attachTextureView(this@apply)
                                    controller.openCamera(state.activeLens)
                                    controller.configurePreviewTransform(this@apply, currentState.previewSize)
                                }
                                override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {
                                    controller.configurePreviewTransform(this@apply, currentState.previewSize)
                                }
                                override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
                                    controller.closeCamera()
                                    return true
                                }
                                override fun onSurfaceTextureUpdated(st: SurfaceTexture) = Unit
                            }
                            controller.attachTextureView(this)
                        }
                    },
                    update = { tv ->
                        controller.configurePreviewTransform(tv, state.previewSize)
                        applyLutRenderEffect(tv, state.lutPreset)
                    }
                )

                // Composition grid (Rule of thirds / Golden Ratio)
                if (state.gridMode != GridMode.OFF) {
                    CompositionGrid(mode = state.gridMode, modifier = Modifier.fillMaxSize())
                }

                // Subtle Rotation Vector Horizon Level (turns green at 0° lock)
                if (state.showLevel) {
                    HorizonLevelOverlay(
                        rollDegrees = state.rollDegrees,
                        isLocked = state.isLevelLocked,
                        modifier = Modifier.align(Alignment.Center)
                    )
                }

                // Tap-to-focus ring + vertical EV slider beside it
                state.focusPoint?.let { fp ->
                    FocusRingWithEvSlider(
                        focusPoint = fp,
                        evIndex = state.manual.evIndex,
                        evRange = state.activeLens?.evRange,
                        onEvChange = { newEv ->
                            viewModel.updateManual { it.copy(evIndex = newEv) }
                            controller.updateRepeatingRequest()
                        }
                    )
                }
            }
        }

        // Top HUD Bar (minimal, single row)
        TopHudBar(
            state = state,
            flashSupported = viewModel.isFlashSupported(state),
            onCycleFlash = {
                viewModel.cycleFlash()
                controller.updateRepeatingRequest(immediate = true)
            },
            onCycleTimer = viewModel::cycleTimer,
            onCycleRatio = {
                if (!state.isRecording && !state.isCapturingLivePhoto) {
                    viewModel.cycleAspectRatio()
                    controller.openCamera(viewModel.uiState.value.activeLens)
                }
            },
            onToggleRaw = {
                if (!state.isRecording && !state.isCapturingLivePhoto) {
                    viewModel.toggleCaptureFormat()
                    controller.openCamera(viewModel.uiState.value.activeLens)
                }
            },
            onOpenSettings = { viewModel.toggleSettingsSheet(true) },
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 14.dp, vertical = 10.dp)
        )

        // Compact live Histogram + Highlight Clipping Warning (top-right below HUD)
        if (state.showHistogram) {
            HistogramCard(
                snapshot = state.histogram,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .statusBarsPadding()
                    .padding(top = 60.dp, end = 14.dp)
            )
        }

        // Honest LUT / 10-bit LOG availability tooltip when LOG preview is enabled
        AnimatedVisibility(
            visible = state.showLutTooltip,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(top = 64.dp, start = 20.dp, end = 20.dp)
        ) {
            val hw10 = state.activeLens?.supports10BitDynamicRange == true
            val tooltipText = when (state.lutPreset) {
                LutPreset.APPLE_LOG_2 ->
                    "Pratinjau LUT Apple 2 Log aktif (non-destruktif): shadow matte & highlight lembut."
                else -> if (hw10) {
                    "Pratinjau Flat/LOG aktif (non-destruktif). Perangkat mendukung profil dinamis 10-bit via Camera2."
                } else {
                    "Pratinjau Flat/LOG bersifat non-destruktif. Ketersediaan LOG 10-bit hardware bergantung pada dukungan Camera2 perangkat."
                }
            }
            Surface(
                color = NavyGlass,
                shape = RoundedCornerShape(16.dp),
                border = androidx.compose.foundation.BorderStroke(1.dp, NavyBorder),
                onClick = viewModel::dismissLutTooltip
            ) {
                Text(
                    text = tooltipText,
                    color = Color.White,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }
        }

        // Status toast pill
        AnimatedVisibility(
            visible = state.statusToast != null,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(top = 114.dp)
        ) {
            state.statusToast?.let { msg ->
                Surface(
                    color = NavyGlass,
                    shape = RoundedCornerShape(50),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AccentAmber.copy(alpha = 0.5f))
                ) {
                    Text(
                        text = msg,
                        color = AccentAmber,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp)
                    )
                }
            }
        }

        // Bottom Controls Stack (Pro bar / Floating Quick Dock / Zoom Pill / Modes / Shutter)
        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(Color.Transparent, AmoledBlack.copy(alpha = 0.85f), AmoledBlack)
                    )
                )
                .navigationBarsPadding()
                .padding(bottom = 14.dp, top = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            // Pro manual control strip (only visible in PRO mode)
            if (state.mode == CameraMode.PRO) {
                ProControlsStrip(
                    state = state,
                    onUpdate = { fn ->
                        viewModel.updateManual(fn)
                        controller.updateRepeatingRequest()
                    }
                )
            }

            // Real-time dB audio meter during VIDEO mode
            if (state.mode == CameraMode.VIDEO && state.audioMeterEnabled) {
                VideoAudioMeterRow(
                    dbLevel = state.audioDbLevel,
                    micEnabled = state.micEnabled,
                    onToggleMic = {
                        viewModel.toggleMic()
                    }
                )
            }

            // Single horizontal scrollable Floating Quick Dock (replaces bulky 3x3 modal)
            FloatingQuickDock(
                state = state,
                onCycleGrid = viewModel::cycleGrid,
                onToggleLevel = viewModel::toggleLevel,
                onToggleHdr = viewModel::toggleHdr,
                onToggleNight = viewModel::toggleNight,
                onToggleStab = {
                    viewModel.toggleOis()
                    viewModel.toggleEis()
                    controller.updateRepeatingRequest()
                },
                onCycleLut = viewModel::cycleLutPreset,
                onCycleFilm = viewModel::cycleFilmPreset,
                onCycleFrame = viewModel::cycleFrameTemplate,
                onToggleAudioMeter = viewModel::toggleAudioMeter,
                onToggleLivePhoto = viewModel::toggleLivePhoto,
                onOpenImproveImage = {
                    if (state.lastCaptureUri == null) {
                        viewModel.showToast("Ambil foto dulu untuk Improve Gambar")
                    } else {
                        viewModel.toggleInspectorSheet(true)
                    }
                }
            )

            // Live 3-second active indicator pill
            AnimatedVisibility(visible = state.isCapturingLivePhoto, enter = fadeIn(), exit = fadeOut()) {
                val remainSec = ((1f - state.livePhotoProgress) * 3f).coerceAtLeast(0f)
                Surface(
                    color = AccentAmber.copy(alpha = 0.2f),
                    shape = RoundedCornerShape(50),
                    border = androidx.compose.foundation.BorderStroke(1.dp, AccentAmber)
                ) {
                    Text(
                        text = "● LIVE · ${String.format("%.1f", remainSec)} dtk",
                        color = AccentAmber,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)
                    )
                }
            }

            // Unified Optical/Digital Zoom Pill with smooth interpolation & haptic ticks
            ZoomStopPill(
                stops = state.discoveredSet?.zoomStops.orEmpty(),
                currentZoom = state.currentZoomRatio,
                targetZoom = state.targetZoomRatio,
                activeLabel = state.activeZoomLabel,
                onSelectStop = { stop ->
                    if (!state.isRecording && !state.isCapturingLivePhoto) {
                        val prevLens = state.activeLens
                        val lensChanged = prevLens?.logicalCameraId != stop.backingLens.logicalCameraId ||
                            prevLens.physicalCameraId != stop.backingLens.physicalCameraId
                        viewModel.setTargetZoom(
                            ratio = stop.ratio,
                            label = stop.detailLabel,
                            backingLens = stop.backingLens,
                            immediate = false
                        )
                        if (lensChanged) {
                            controller.openCamera(stop.backingLens)
                        }
                        if (stop.isOptical) {
                            view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                        }
                    }
                }
            )

            // Clean horizontal mode strip (FOTO, POTRET, PRO, VIDEO)
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(50))
                    .background(NavyGlass)
                    .border(1.dp, NavyBorder, RoundedCornerShape(50))
                    .padding(horizontal = 6.dp, vertical = 4.dp)
            ) {
                CameraMode.entries.forEach { mode ->
                    val selected = state.mode == mode
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(if (selected) AccentAmber.copy(alpha = 0.16f) else Color.Transparent)
                            .clickable(enabled = !state.isRecording && !state.isCapturingLivePhoto) {
                                viewModel.setMode(mode)
                                controller.openCamera(state.activeLens)
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            }
                            .padding(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text(
                            text = mode.labelId.uppercase(),
                            color = if (selected) AccentAmber else MutedText,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.8.sp
                        )
                    }
                }
            }

            // Bottom Shutter Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 32.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                // Square Gallery Thumbnail (tap opens EXIF inspector / gallery)
                Box(
                    modifier = Modifier
                        .size(50.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(DeepNavy)
                        .border(1.5.dp, NavyBorder, RoundedCornerShape(14.dp))
                        .clickable {
                            if (state.lastCaptureExif != null) {
                                viewModel.toggleInspectorSheet(true)
                            } else {
                                onOpenGallery()
                            }
                        },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PhotoLibrary,
                        contentDescription = "Galeri",
                        tint = if (state.lastCaptureUri != null) AccentAmber else Color.White,
                        modifier = Modifier.size(22.dp)
                    )
                }

                // High-contrast Circular Shutter Button (long-press burst / video / Live 3s progress)
                Box(
                    modifier = Modifier
                        .size(76.dp)
                        .clip(CircleShape)
                        .border(
                            width = 3.5.dp,
                            color = if (state.isCapturingLivePhoto) AccentAmber.copy(alpha = 0.4f) else Color.White,
                            shape = CircleShape
                        )
                        .pointerInput(state.mode, state.isRecording, state.isCapturingLivePhoto, state.livePhotoEnabled) {
                            detectTapGestures(
                                onTap = {
                                    if (state.isCapturingLivePhoto) return@detectTapGestures
                                    view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                                    if (state.mode == CameraMode.VIDEO) {
                                        controller.toggleVideoRecording()
                                    } else {
                                        controller.capturePhoto()
                                    }
                                },
                                onLongPress = {
                                    if (state.isCapturingLivePhoto || state.livePhotoEnabled) return@detectTapGestures
                                    if (state.mode == CameraMode.VIDEO) {
                                        controller.toggleVideoRecording()
                                    } else {
                                        controller.startBurstCapture()
                                    }
                                },
                                onPress = {
                                    tryAwaitRelease()
                                    controller.stopBurstCapture()
                                }
                            )
                        },
                    contentAlignment = Alignment.Center
                ) {
                    if (state.isCapturingLivePhoto) {
                        CircularProgressIndicator(
                            progress = { state.livePhotoProgress },
                            color = AccentAmber,
                            trackColor = Color.Transparent,
                            strokeWidth = 4.dp,
                            modifier = Modifier.size(76.dp)
                        )
                    }
                    val innerColor = when {
                        state.mode == CameraMode.VIDEO -> RecordRed
                        state.livePhotoEnabled && state.mode == CameraMode.PHOTO -> AccentAmber
                        else -> Color.White
                    }
                    val innerShape = if (state.isRecording) RoundedCornerShape(8.dp) else CircleShape
                    val innerSize = when {
                        state.isRecording -> 30.dp
                        state.isCapturingLivePhoto -> 52.dp
                        else -> 60.dp
                    }
                    Box(
                        modifier = Modifier
                            .size(innerSize)
                            .clip(innerShape)
                            .background(innerColor)
                    )
                }

                // Camera Flip Button
                IconButton(
                    onClick = {
                        viewModel.flipCamera()
                        controller.openCamera(viewModel.uiState.value.activeLens)
                    },
                    enabled = !state.isRecording && !state.isCapturingLivePhoto,
                    modifier = Modifier
                        .size(50.dp)
                        .clip(CircleShape)
                        .background(NavyGlass)
                        .border(1.dp, NavyBorder, CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Cameraswitch,
                        contentDescription = "Ganti Kamera",
                        tint = Color.White
                    )
                }
            }
        }

        // Settings & Hardware Info Bottom Sheet
        if (state.showSettingsSheet) {
            ModalBottomSheet(
                onDismissRequest = { viewModel.toggleSettingsSheet(false) },
                containerColor = DeepNavy,
                contentColor = Color.White
            ) {
                SettingsInfoSheetContent(state = state, viewModel = viewModel)
            }
        }

        // Quick EXIF / Capture Inspector Sheet
        if (state.showInspectorSheet && state.lastCaptureExif != null) {
            ModalBottomSheet(
                onDismissRequest = { viewModel.toggleInspectorSheet(false) },
                containerColor = DeepNavy,
                contentColor = Color.White
            ) {
                ExifInspectorSheetContent(
                    exif = state.lastCaptureExif,
                    selectedProfile = state.improveProfile,
                    isImproving = state.isImprovingImage,
                    onSelectProfile = viewModel::selectImproveProfile,
                    onImproveImage = viewModel::improveLastCapture,
                    onOpenGallery = {
                        viewModel.toggleInspectorSheet(false)
                        onOpenGallery()
                    }
                )
            }
        }
    }
}

@Composable
private fun TopHudBar(
    state: CameraHudUiState,
    flashSupported: Boolean,
    onCycleFlash: () -> Unit,
    onCycleTimer: () -> Unit,
    onCycleRatio: () -> Unit,
    onToggleRaw: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(NavyGlass)
            .border(1.dp, NavyBorder, RoundedCornerShape(50))
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        IconButton(onClick = onCycleFlash, modifier = Modifier.size(38.dp)) {
            val flashIcon = when (state.flashState) {
                FlashState.OFF -> Icons.Rounded.FlashOff
                FlashState.AUTO -> Icons.Rounded.FlashAuto
                FlashState.ON -> Icons.Rounded.FlashOn
                FlashState.TORCH -> Icons.Rounded.Highlight
            }
            val flashTint = when {
                !flashSupported -> MutedText.copy(alpha = 0.45f)
                state.flashState == FlashState.OFF -> Color.White
                else -> AccentAmber
            }
            Icon(
                imageVector = flashIcon,
                contentDescription = "Flash ${state.flashState.labelId}",
                tint = flashTint,
                modifier = Modifier.size(20.dp)
            )
        }

        TextButton(onClick = onCycleTimer, contentPadding = PaddingValues(horizontal = 8.dp)) {
            Text(
                text = if (state.timerSeconds > 0) "${state.timerSeconds}s" else "0s",
                color = if (state.timerSeconds > 0) AccentAmber else Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
        }

        TextButton(onClick = onCycleRatio, contentPadding = PaddingValues(horizontal = 8.dp)) {
            Text(
                text = state.aspectRatio.label,
                color = Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
        }

        val rawSupported = state.activeLens?.supportsRawSensor == true
        Surface(
            color = if (state.captureFormat == CaptureFormat.RAW_JPEG) AccentAmber.copy(alpha = 0.22f) else Color.Transparent,
            shape = RoundedCornerShape(8.dp),
            border = androidx.compose.foundation.BorderStroke(
                1.dp,
                if (rawSupported) NavyBorder else Color.White.copy(alpha = 0.1f)
            ),
            modifier = Modifier.clickable(onClick = onToggleRaw)
        ) {
            Text(
                text = state.captureFormat.label,
                color = when {
                    !rawSupported -> MutedText.copy(alpha = 0.5f)
                    state.captureFormat == CaptureFormat.RAW_JPEG -> AccentAmber
                    else -> Color.White
                },
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp)
            )
        }

        IconButton(onClick = onOpenSettings, modifier = Modifier.size(38.dp)) {
            Icon(
                imageVector = Icons.Rounded.Tune,
                contentDescription = "Pengaturan",
                tint = Color.White,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
private fun FloatingQuickDock(
    state: CameraHudUiState,
    onCycleGrid: () -> Unit,
    onToggleLevel: () -> Unit,
    onToggleHdr: () -> Unit,
    onToggleNight: () -> Unit,
    onToggleStab: () -> Unit,
    onCycleLut: () -> Unit,
    onCycleFilm: () -> Unit,
    onCycleFrame: () -> Unit,
    onToggleAudioMeter: () -> Unit,
    onToggleLivePhoto: () -> Unit,
    onOpenImproveImage: () -> Unit
) {
    val activeFilm = state.availableFilms.firstOrNull { it.id == state.selectedFilmId }
    val activeFrame = state.availableFrames.firstOrNull { it.id == state.selectedFrameId }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (state.mode == CameraMode.PHOTO) {
            DockChip(
                label = if (state.livePhotoEnabled) "LIVE 3d ●" else "LIVE 3d",
                active = state.livePhotoEnabled,
                onClick = onToggleLivePhoto
            )
        }
        DockChip("Improve Gambar", state.isImprovingImage, onOpenImproveImage)
        DockChip("Grid: ${state.gridMode.labelId}", state.gridMode != GridMode.OFF, onCycleGrid)
        DockChip("Level", state.showLevel, onToggleLevel)
        DockChip("HDR", state.hdrEnabled, onToggleHdr)
        DockChip("Malam", state.nightEnabled, onToggleNight)
        DockChip("OIS/EIS", state.oisEnabled || state.eisEnabled, onToggleStab)
        DockChip("LUT: ${state.lutPreset.label}", state.lutPreset != LutPreset.NORMAL, onCycleLut)
        if (activeFilm != null) {
            DockChip("Film: ${activeFilm.name.take(14)}", !activeFilm.isFallback, onCycleFilm)
        }
        if (activeFrame != null) {
            DockChip("Frame: ${activeFrame.displayName}", activeFrame.id != "none", onCycleFrame)
        }
        if (state.mode == CameraMode.VIDEO) {
            DockChip("Audio dB", state.audioMeterEnabled, onToggleAudioMeter)
        }
    }
}

@Composable
private fun DockChip(label: String, active: Boolean, onClick: () -> Unit) {
    Surface(
        color = if (active) AccentAmber.copy(alpha = 0.2f) else NavyGlass,
        shape = RoundedCornerShape(50),
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            if (active) AccentAmber.copy(alpha = 0.65f) else NavyBorder
        ),
        modifier = Modifier.clickable(onClick = onClick)
    ) {
        Text(
            text = label,
            color = if (active) AccentAmber else Color.White,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
        )
    }
}

@Composable
private fun ZoomStopPill(
    stops: List<ZoomStop>,
    currentZoom: Float,
    targetZoom: Float,
    activeLabel: String,
    onSelectStop: (ZoomStop) -> Unit
) {
    val liveBadge = if (abs(targetZoom - currentZoom) > 0.03f) {
        "${String.format("%.1f", currentZoom)}x"
    } else {
        activeLabel
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            text = liveBadge,
            color = AccentAmber,
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace
        )
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(50))
                .background(NavyGlass)
                .border(1.dp, NavyBorder, RoundedCornerShape(50))
                .padding(horizontal = 6.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            stops.forEach { stop ->
                val selected = abs(targetZoom - stop.ratio) < 0.25f
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(50))
                        .background(if (selected) AccentAmber.copy(alpha = 0.22f) else Color.Transparent)
                        .clickable { onSelectStop(stop) }
                        .padding(horizontal = 11.dp, vertical = 5.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = stop.shortLabel,
                        color = if (selected) AccentAmber else Color.White,
                        fontSize = 11.sp,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }
    }
}

@Composable
private fun ProControlsStrip(
    state: CameraHudUiState,
    onUpdate: ((ManualSettings) -> ManualSettings) -> Unit
) {
    val lens = state.activeLens
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        DockChip(
            label = if (state.manual.autoIso) "ISO Auto" else "ISO ${state.manual.iso}",
            active = !state.manual.autoIso
        ) {
            val next = if (state.manual.autoIso) 100 else when (state.manual.iso) {
                100 -> 200; 200 -> 400; 400 -> 800; 800 -> 1600; else -> 0
            }
            onUpdate {
                if (next == 0) it.copy(autoIso = true) else it.copy(autoIso = false, iso = next)
            }
        }
        DockChip(
            label = if (state.manual.autoShutter) "SS Auto" else "1/${(1_000_000_000L / state.manual.shutterSpeedNs).coerceAtLeast(1)}s",
            active = !state.manual.autoShutter
        ) {
            val ns = if (state.manual.autoShutter) 4_000_000L else when (state.manual.shutterSpeedNs) {
                4_000_000L -> 10_000_000L
                10_000_000L -> 20_000_000L
                20_000_000L -> 40_000_000L
                else -> 0L
            }
            onUpdate {
                if (ns == 0L) it.copy(autoShutter = true) else it.copy(autoShutter = false, shutterSpeedNs = ns)
            }
        }
        DockChip(
            label = if (state.manual.autoFocus) "AF" else "MF",
            active = !state.manual.autoFocus
        ) {
            val maxDist = lens?.minFocusDistance ?: 0f
            onUpdate {
                if (it.autoFocus && maxDist > 0f) it.copy(autoFocus = false, focusDistance = maxDist * 0.35f)
                else it.copy(autoFocus = true)
            }
        }
        DockChip(
            label = if (state.manual.awbLocked) "AWB Lock" else "AWB",
            active = state.manual.awbLocked
        ) {
            onUpdate { it.copy(awbLocked = !it.awbLocked) }
        }
        DockChip(
            label = "EV ${if (state.manual.evIndex >= 0) "+" else ""}${state.manual.evIndex}",
            active = state.manual.evIndex != 0
        ) {
            onUpdate {
                val next = if (it.evIndex >= 3) -3 else it.evIndex + 1
                it.copy(evIndex = next)
            }
        }
    }
}

@Composable
private fun VideoAudioMeterRow(
    dbLevel: Float,
    micEnabled: Boolean,
    onToggleMic: () -> Unit
) {
    val norm = ((dbLevel + 60f) / 60f).coerceIn(0f, 1f)
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(NavyGlass)
            .border(1.dp, NavyBorder, RoundedCornerShape(50))
            .padding(horizontal = 12.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            imageVector = if (micEnabled) Icons.Rounded.Mic else Icons.Rounded.MicOff,
            contentDescription = "Suara",
            tint = if (micEnabled) AccentAmber else MutedText,
            modifier = Modifier
                .size(18.dp)
                .clickable(onClick = onToggleMic)
        )
        Box(
            modifier = Modifier
                .width(120.dp)
                .height(6.dp)
                .clip(RoundedCornerShape(50))
                .background(Color.White.copy(alpha = 0.14f))
        ) {
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(norm)
                    .background(if (dbLevel > -6f) RecordRed else LevelGreen)
            )
        }
        Text(
            text = "${dbLevel.roundToInt()} dB",
            color = Color.White,
            fontSize = 10.sp,
            fontFamily = FontFamily.Monospace
        )
    }
}

@Composable
private fun CompositionGrid(mode: GridMode, modifier: Modifier = Modifier) {
    val lineColor = Color.White.copy(alpha = 0.28f)
    val ratios = if (mode == GridMode.GOLDEN_RATIO) listOf(0.382f, 0.618f) else listOf(1f / 3f, 2f / 3f)
    Canvas(modifier = modifier) {
        for (r in ratios) {
            drawLine(lineColor, Offset(size.width * r, 0f), Offset(size.width * r, size.height), strokeWidth = 1.5f)
            drawLine(lineColor, Offset(0f, size.height * r), Offset(size.width, size.height * r), strokeWidth = 1.5f)
        }
    }
}

@Composable
private fun HorizonLevelOverlay(
    rollDegrees: Float,
    isLocked: Boolean,
    modifier: Modifier = Modifier
) {
    val color = if (isLocked) LevelGreen else Color.White.copy(alpha = 0.7f)
    Canvas(modifier = modifier.size(180.dp, 40.dp)) {
        val cy = size.height / 2f
        // Fixed side ticks
        drawLine(color.copy(alpha = 0.45f), Offset(0f, cy), Offset(30f, cy), strokeWidth = 2f)
        drawLine(color.copy(alpha = 0.45f), Offset(size.width - 30f, cy), Offset(size.width, cy), strokeWidth = 2f)
        rotate(degrees = -rollDegrees) {
            drawLine(
                color = color,
                start = Offset(40f, cy),
                end = Offset(size.width - 40f, cy),
                strokeWidth = 3f,
                cap = StrokeCap.Round
            )
        }
    }
}

@Composable
private fun HistogramCard(snapshot: HistogramSnapshot, modifier: Modifier = Modifier) {
    val clipped = snapshot.highlightClippingPercent >= 2.0f
    Column(
        modifier = modifier
            .width(108.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(NavyGlass)
            .border(1.dp, if (clipped) RecordRed.copy(alpha = 0.8f) else NavyBorder, RoundedCornerShape(10.dp))
            .padding(6.dp)
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(34.dp)
        ) {
            val barW = size.width / snapshot.bins.size
            snapshot.bins.forEachIndexed { idx, value ->
                val h = size.height * value.coerceIn(0f, 1f)
                val isHigh = idx >= snapshot.bins.size - 2 && clipped
                drawRect(
                    color = if (isHigh) RecordRed else Color.White.copy(alpha = 0.78f),
                    topLeft = Offset(idx * barW, size.height - h),
                    size = Size(barW - 1f, h)
                )
            }
        }
        if (clipped) {
            Text(
                text = "CLIP ${String.format("%.1f", snapshot.highlightClippingPercent)}%",
                color = RecordRed,
                fontSize = 8.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace
            )
        }
    }
}

@Composable
private fun BoxScope.FocusRingWithEvSlider(
    focusPoint: FocusPointState,
    evIndex: Int,
    evRange: android.util.Range<Int>?,
    onEvChange: (Int) -> Unit
) {
    val ringColor = if (focusPoint.isLocked) AccentAmber else Color.White
    Box(
        modifier = Modifier
            .align(Alignment.TopStart)
            .fillMaxSize()
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val cx = focusPoint.xFraction * size.width
            val cy = focusPoint.yFraction * size.height
            drawRect(
                color = ringColor,
                topLeft = Offset(cx - 32f, cy - 32f),
                size = Size(64f, 64f),
                style = Stroke(width = 3f)
            )
        }
        if (evRange != null) {
            Column(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 18.dp)
                    .clip(RoundedCornerShape(50))
                    .background(NavyGlass)
                    .padding(horizontal = 6.dp, vertical = 8.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Icon(Icons.Rounded.WbSunny, null, tint = AccentAmber, modifier = Modifier.size(14.dp))
                Text(
                    text = "${if (evIndex >= 0) "+" else ""}$evIndex",
                    color = Color.White,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace
                )
                IconButton(
                    onClick = { onEvChange((evIndex + 1).coerceAtMost(evRange.upper)) },
                    modifier = Modifier.size(26.dp)
                ) {
                    Icon(Icons.Rounded.Add, null, tint = Color.White, modifier = Modifier.size(14.dp))
                }
                IconButton(
                    onClick = { onEvChange((evIndex - 1).coerceAtLeast(evRange.lower)) },
                    modifier = Modifier.size(26.dp)
                ) {
                    Icon(Icons.Rounded.Remove, null, tint = Color.White, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}

@Composable
private fun SettingsInfoSheetContent(state: CameraHudUiState, viewModel: CameraHudViewModel) {
    val lens = state.activeLens
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text("Pengaturan & Info Lensa", fontSize = 17.sp, fontWeight = FontWeight.Bold)
        InfoRow("Lensa aktif", lens?.displayLabel ?: "-")
        InfoRow("ID Logis / Fisik", "${lens?.logicalCameraId ?: "-"} / ${lens?.physicalCameraId ?: "auto"}")
        InfoRow("RAW (DNG)", if (lens?.supportsRawSensor == true) "Didukung" else "Tidak didukung")
        InfoRow("OIS / EIS", "${if (lens?.supportsOis == true) "OIS✓" else "OIS✗"} · ${if (lens?.supportsEis == true) "EIS✓" else "EIS✗"}")
        InfoRow("Kontrol Manual", if (lens?.supportsManualSensor == true) "Penuh (ISO/SS/AF)" else "Terbatas")
        InfoRow("10-bit Dinamis", if (lens?.supports10BitDynamicRange == true) "Tersedia (Camera2)" else "Tidak tersedia")

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Suara Shutter", color = Color.White, fontSize = 14.sp)
            Switch(checked = state.soundEnabled, onCheckedChange = { viewModel.toggleSound() })
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Histogram Langsung", color = Color.White, fontSize = 14.sp)
            Switch(checked = state.showHistogram, onCheckedChange = { viewModel.toggleHistogram() })
        }

        val flags = state.assetFlags
        InfoRow("Film JSON", if (flags.hasFilmsJson) "${flags.filmPresetCount} preset" else "Fallback bawaan")
        InfoRow("Frame JSON", if (flags.frameJsonCount > 0) "${flags.frameJsonCount} template" else "Fallback bawaan")
        InfoRow(
            "Audio Shutter",
            if (flags.hasCustomShutterAudio || flags.hasCustomBurstAudio) {
                "S:${if (flags.hasCustomShutterAudio) "✓" else "✗"} B:${if (flags.hasCustomBurstAudio) "✓" else "✗"}"
            } else {
                "MediaActionSound"
            }
        )
        InfoRow("Shader Glass", if (flags.hasGlassShaderAssets) "${flags.glassShaderFiles.size} file" else "Belum ada")

        Text(
            "Improve Gambar, LUT Apple 2 Log, & pemuatan preset berjalan 100% lokal di perangkat.",
            color = MutedText,
            fontSize = 11.sp
        )

        state.discoveredSet?.vendorNotes?.forEach { note ->
            Text("• $note", color = MutedText, fontSize = 11.sp)
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun ExifInspectorSheetContent(
    exif: ExifInspectorData,
    selectedProfile: ImproveProfile,
    isImproving: Boolean,
    onSelectProfile: (ImproveProfile) -> Unit,
    onImproveImage: () -> Unit,
    onOpenGallery: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text("Inspektor EXIF & Improve Gambar", fontSize = 17.sp, fontWeight = FontWeight.Bold)
        InfoRow("File", exif.fileName)
        InfoRow("Resolusi", exif.resolution)
        InfoRow("Panjang Fokus", exif.focalLength)
        InfoRow("ISO / Shutter", "${exif.iso} · ${exif.shutterSpeed}")
        InfoRow("Bukaan", exif.aperture)
        InfoRow("Format / Ukuran", "${exif.format} · ${exif.fileSizeText}")
        if (exif.livePhotoClipName != null) {
            InfoRow("Clip Live (3 dtk)", exif.livePhotoClipName)
        }
        Spacer(Modifier.height(4.dp))
        Text(
            text = "Profil Improve Gambar (Lokal)",
            color = AccentAmber,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            ImproveProfile.entries.forEach { profile ->
                DockChip(
                    label = profile.label,
                    active = profile == selectedProfile,
                    onClick = { onSelectProfile(profile) }
                )
            }
        }
        Text(
            text = selectedProfile.subtitle,
            color = MutedText,
            fontSize = 11.sp
        )
        Button(
            onClick = onImproveImage,
            enabled = !isImproving,
            colors = ButtonDefaults.buttonColors(containerColor = NavyGlass, contentColor = AccentAmber),
            modifier = Modifier.fillMaxWidth()
        ) {
            if (isImproving) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = AccentAmber
                )
                Spacer(Modifier.width(8.dp))
                Text("Memproses Gambar...", fontWeight = FontWeight.Bold)
            } else {
                Text("Improve Gambar", fontWeight = FontWeight.Bold)
            }
        }
        Button(
            onClick = onOpenGallery,
            colors = ButtonDefaults.buttonColors(containerColor = AccentAmber, contentColor = Color.Black),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Buka Galeri", fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = MutedText, fontSize = 13.sp)
        Text(value, color = Color.White, fontSize = 13.sp, fontFamily = FontFamily.Monospace)
    }
}

@Composable
private fun PermissionPrompt(onRequestPermissions: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(AmoledBlack)
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(Icons.Rounded.CameraAlt, null, tint = AccentAmber, modifier = Modifier.size(48.dp))
        Spacer(Modifier.height(16.dp))
        Text("Izin Kamera Diperlukan", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text(
            "Aktifkan izin Kamera dan Mikrofon untuk memotret, merekam video, dan menampilkan meteran dB.",
            color = MutedText,
            fontSize = 13.sp
        )
        Spacer(Modifier.height(24.dp))
        Button(
            onClick = onRequestPermissions,
            colors = ButtonDefaults.buttonColors(containerColor = AccentAmber, contentColor = Color.Black)
        ) {
            Text("Izinkan Akses", fontWeight = FontWeight.Bold)
        }
    }
}

private fun applyLutRenderEffect(textureView: TextureView, preset: LutPreset) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    val matrix = when (preset) {
        LutPreset.NORMAL -> null
        LutPreset.NATURAL -> ColorMatrix().apply {
            setSaturation(0.92f)
            postConcat(
                ColorMatrix(
                    floatArrayOf(
                        1.02f, 0f, 0f, 0f, 4f,
                        0f, 1.01f, 0f, 0f, 2f,
                        0f, 0f, 0.98f, 0f, 0f,
                        0f, 0f, 0f, 1f, 0f
                    )
                )
            )
        }
        LutPreset.FLAT_LOG -> ColorMatrix().apply {
            // Non-destructive flat/LOG-style preview: lifted shadow floor + soft highlight knee + lower saturation
            setSaturation(0.76f)
            postConcat(
                ColorMatrix(
                    floatArrayOf(
                        0.82f, 0f, 0f, 0f, 24f,
                        0f, 0.82f, 0f, 0f, 24f,
                        0f, 0f, 0.84f, 0f, 26f,
                        0f, 0f, 0f, 1f, 0f
                    )
                )
            )
        }
        LutPreset.APPLE_LOG_2 -> ColorMatrix().apply {
            // Apple Log 2 preview: 0.90 saturation + lifted matte charcoal shadows + creamy warm highlight roll-off
            setSaturation(0.90f)
            postConcat(
                ColorMatrix(
                    floatArrayOf(
                        0.96f, 0f, 0f, 0f, 13f,
                        0f, 0.95f, 0f, 0f, 11f,
                        0f, 0f, 0.93f, 0f, 8f,
                        0f, 0f, 0f, 1f, 0f
                    )
                )
            )
        }
    }
    textureView.setRenderEffect(
        matrix?.let { RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(it)) }
    )
}

private fun formatZoomBadge(ratio: Float, stops: List<ZoomStop>): String {
    val exact = stops.minByOrNull { abs(it.ratio - ratio) }
    return if (exact != null && abs(exact.ratio - ratio) < 0.15f) {
        exact.detailLabel
    } else {
        "${String.format("%.1f", ratio)}x Digital"
    }
}
