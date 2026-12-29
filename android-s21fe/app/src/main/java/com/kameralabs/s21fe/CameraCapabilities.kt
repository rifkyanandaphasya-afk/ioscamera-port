package com.kameralabs.s21fe

import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.os.Build
import android.util.Range
import android.util.Size
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.roundToInt

/**
 * Optical lens role resolved strictly from Camera2 optical metadata (focal length & sensor width)
 * rather than hardcoded static IDs so it works across Exynos/Snapdragon Galaxy S21 FE variants.
 */
enum class LensRole {
    ULTRAWIDE,
    MAIN_WIDE,
    TELEPHOTO,
    FRONT,
    UNKNOWN
}

data class CameraLensSpec(
    val logicalCameraId: String,
    val physicalCameraId: String?, // null when addressed as a standalone logical camera
    val role: LensRole,
    val displayLabel: String, // e.g., "0.6x UW", "1x Main", "3x Tele"
    val focalLengthMm: Float,
    val equivalent35mm: Float,
    val nominalZoomRatio: Float, // relative to main wide lens
    val aperture: Float?,
    val hardwareLevel: Int,
    val supportsRawSensor: Boolean,
    val supportsManualSensor: Boolean,
    val supportsManualPostProcessing: Boolean,
    val supportsOis: Boolean,
    val supportsEis: Boolean,
    val supportsAwbLock: Boolean,
    val supportsAeLock: Boolean,
    val supportsFlash: Boolean,
    val supportsLogicalMultiCamera: Boolean,
    val supports10BitDynamicRange: Boolean,
    val isoRange: Range<Int>?,
    val exposureTimeRangeNs: Range<Long>?,
    val evRange: Range<Int>?,
    val evStep: Float,
    val minFocusDistance: Float, // 0f means fixed focus
    val zoomRatioRange: Range<Float>,
    val jpegSizes: List<Size>,
    val rawSizes: List<Size>,
    val videoSizes: List<Size>,
    val sensorOrientation: Int,
    val isVendorRestricted: Boolean = false
)

data class ZoomStop(
    val ratio: Float,
    val shortLabel: String,
    val detailLabel: String,
    val isOptical: Boolean,
    val backingLens: CameraLensSpec
)

data class DiscoveredCameraSet(
    val defaultBackLogicalId: String?,
    val frontLens: CameraLensSpec?,
    val backLenses: List<CameraLensSpec>,
    val zoomStops: List<ZoomStop>,
    val vendorNotes: List<String>
)

/**
 * Dynamically inspects CameraManager to discover logical and physical cameras,
 * handling Samsung One UI vendor restrictions gracefully without crashing.
 */
object CameraCapabilityDiscovery {

    fun discover(context: Context): DiscoveredCameraSet {
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val notes = mutableListOf<String>()
        val discoveredBack = mutableListOf<CameraLensSpec>()
        var frontLens: CameraLensSpec? = null
        var logicalMultiBackId: String? = null

        val idList = runCatching { manager.cameraIdList }.getOrElse {
            notes += "CameraManager tidak dapat membaca daftar lensa: ${it.message}"
            emptyArray()
        }

        val inspectedIds = mutableSetOf<String>()

        for (id in idList) {
            val chars = runCatching { manager.getCameraCharacteristics(id) }.getOrNull() ?: continue
            val facing = chars.get(CameraCharacteristics.LENS_FACING) ?: continue

            if (facing == CameraCharacteristics.LENS_FACING_FRONT && frontLens == null) {
                frontLens = buildLensSpec(
                    logicalId = id,
                    physicalId = null,
                    chars = chars,
                    roleHint = LensRole.FRONT,
                    mainEq35 = null
                )
                continue
            }

            if (facing != CameraCharacteristics.LENS_FACING_BACK) continue

            val caps = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
            val isLogicalMulti =
                caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA)

            if (isLogicalMulti && logicalMultiBackId == null) {
                logicalMultiBackId = id
            }

            // Inspect physical cameras nested inside a logical multi-camera ID (S21 FE exposes 0.6x/1x/3x here on newer One UI).
            val physicalIds = if (isLogicalMulti) {
                runCatching { chars.physicalCameraIds }.getOrDefault(emptySet())
            } else {
                emptySet()
            }

            if (physicalIds.isNotEmpty()) {
                for (pid in physicalIds) {
                    if (!inspectedIds.add("phys:$id:$pid")) continue
                    val pChars = runCatching { manager.getCameraCharacteristics(pid) }
                        .onFailure {
                            notes += "Lensa fisik $pid dibatasi vendor Samsung; memakai fallback zoom logis."
                        }
                        .getOrNull() ?: continue
                    val spec = buildLensSpec(
                        logicalId = id,
                        physicalId = pid,
                        chars = pChars,
                        roleHint = null,
                        mainEq35 = null,
                        isLogicalMultiParent = true
                    )
                    if (spec != null) discoveredBack += spec
                }
            }

            // Also inspect the standalone ID itself (Samsung sometimes exposes Telephoto/UW as separate IDs outside logical group).
            if (inspectedIds.add("log:$id")) {
                val spec = buildLensSpec(
                    logicalId = id,
                    physicalId = null,
                    chars = chars,
                    roleHint = null,
                    mainEq35 = null,
                    isLogicalMultiParent = isLogicalMulti
                )
                if (spec != null) discoveredBack += spec
            }
        }

        // Deduplicate lenses that share the exact same physical focal length while keeping the richest capability entry.
        val deduped = deduplicateBackLenses(discoveredBack)
        val mainEq35 = resolveMainEquivalentFocalLength(deduped)

        val classified = deduped.map { spec ->
            val ratio = if (mainEq35 > 0f && spec.equivalent35mm > 0f) {
                spec.equivalent35mm / mainEq35
            } else {
                1f
            }
            val role = when {
                ratio <= 0.78f -> LensRole.ULTRAWIDE
                ratio >= 2.2f -> LensRole.TELEPHOTO
                else -> LensRole.MAIN_WIDE
            }
            val normalizedRatio = when (role) {
                LensRole.ULTRAWIDE -> 0.6f
                LensRole.MAIN_WIDE -> 1.0f
                LensRole.TELEPHOTO -> (ratio * 10f).roundToInt() / 10f // ~3.0x on S21 FE
                else -> ratio
            }
            val label = when (role) {
                LensRole.ULTRAWIDE -> "0.6x UW"
                LensRole.MAIN_WIDE -> "1x Main"
                LensRole.TELEPHOTO -> "${formatOneDecimal(normalizedRatio)}x Tele"
                else -> "${formatOneDecimal(normalizedRatio)}x"
            }
            spec.copy(
                role = role,
                nominalZoomRatio = normalizedRatio,
                displayLabel = label
            )
        }.sortedBy { it.nominalZoomRatio }

        // Ensure we have a usable primary back camera fallback.
        val mainLens = classified.firstOrNull { it.role == LensRole.MAIN_WIDE }
            ?: classified.firstOrNull()
        val uwLens = classified.firstOrNull { it.role == LensRole.ULTRAWIDE }
        val teleLens = classified.firstOrNull { it.role == LensRole.TELEPHOTO }

        if (uwLens == null) {
            notes += "Ultrawide (0.6x) tidak diekspos ke Camera2 pihak ketiga oleh firmware ini."
        }
        if (teleLens == null) {
            notes += "Telephoto optik (3x) mungkin dikunci di balik zoom logis Samsung; tombol 3x akan memakai zoom rasio logis."
        }

        val zoomStops = buildZoomStops(mainLens, uwLens, teleLens)

        return DiscoveredCameraSet(
            defaultBackLogicalId = logicalMultiBackId ?: mainLens?.logicalCameraId,
            frontLens = frontLens,
            backLenses = classified,
            zoomStops = zoomStops,
            vendorNotes = notes
        )
    }

    private fun buildZoomStops(
        main: CameraLensSpec?,
        uw: CameraLensSpec?,
        tele: CameraLensSpec?
    ): List<ZoomStop> {
        if (main == null) return emptyList()
        val stops = mutableListOf<ZoomStop>()

        if (uw != null) {
            stops += ZoomStop(
                ratio = 0.6f,
                shortLabel = "0.6x",
                detailLabel = "0.6x UW",
                isOptical = true,
                backingLens = uw
            )
        } else if (main.zoomRatioRange.lower < 0.8f) {
            stops += ZoomStop(
                ratio = main.zoomRatioRange.lower.coerceAtLeast(0.5f),
                shortLabel = "0.6x",
                detailLabel = "0.6x UW",
                isOptical = true,
                backingLens = main
            )
        }

        stops += ZoomStop(
            ratio = 1.0f,
            shortLabel = "1x",
            detailLabel = "1x Main",
            isOptical = true,
            backingLens = main
        )

        stops += ZoomStop(
            ratio = 2.0f,
            shortLabel = "2x",
            detailLabel = "2x Crop",
            isOptical = false,
            backingLens = main
        )

        val teleRatio = tele?.nominalZoomRatio ?: 3.0f
        if (tele != null) {
            stops += ZoomStop(
                ratio = teleRatio,
                shortLabel = "3x",
                detailLabel = "3x Optical Tele",
                isOptical = true,
                backingLens = tele
            )
        } else if (main.zoomRatioRange.upper >= 3.0f) {
            stops += ZoomStop(
                ratio = 3.0f,
                shortLabel = "3x",
                detailLabel = "3x Optical/Logical",
                isOptical = main.supportsLogicalMultiCamera,
                backingLens = main
            )
        }

        val hybridTarget = 10.0f
        if ((tele?.zoomRatioRange?.upper ?: main.zoomRatioRange.upper) >= hybridTarget ||
            main.zoomRatioRange.upper >= 4.0f
        ) {
            stops += ZoomStop(
                ratio = hybridTarget,
                shortLabel = "10x",
                detailLabel = "10x Hybrid",
                isOptical = false,
                backingLens = tele ?: main
            )
        }

        return stops
    }

    private fun buildLensSpec(
        logicalId: String,
        physicalId: String?,
        chars: CameraCharacteristics,
        roleHint: LensRole?,
        mainEq35: Float?,
        isLogicalMultiParent: Boolean = false
    ): CameraLensSpec? {
        val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: return null
        val focalLengths = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
        val focal = focalLengths?.firstOrNull() ?: 4.0f
        val eq35 = compute35mmEquivalent(chars, focal)
        val apertures = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_APERTURES)
        val caps = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)

        val rawSizes = map.getOutputSizes(ImageFormat.RAW_SENSOR)?.toList().orEmpty()
        val supportsRaw = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_RAW) &&
            rawSizes.isNotEmpty()

        val jpegSizes = map.getOutputSizes(ImageFormat.JPEG)
            ?.sortedByDescending { it.width * it.height }
            .orEmpty()
        val videoSizes = map.getOutputSizes(android.media.MediaRecorder::class.java)
            ?.sortedByDescending { it.width * it.height }
            .orEmpty()

        val oisModes = chars.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)
            ?: IntArray(0)
        val eisModes = chars.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)
            ?: IntArray(0)

        val evStepRational = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP)
        val evStep = evStepRational?.toFloat() ?: (1f / 3f)

        val zoomRange = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE) ?: Range(1f, 8f)
        } else {
            val maxDigital = chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 8f
            Range(1f, maxDigital)
        }

        val supports10Bit = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val profiles = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_DYNAMIC_RANGE_PROFILES)
            profiles?.supportedProfiles?.any {
                it != android.hardware.camera2.params.DynamicRangeProfiles.STANDARD
            } == true
        } else {
            false
        }

        return CameraLensSpec(
            logicalCameraId = logicalId,
            physicalCameraId = physicalId,
            role = roleHint ?: LensRole.UNKNOWN,
            displayLabel = if (roleHint == LensRole.FRONT) "Depan" else "Lensa",
            focalLengthMm = focal,
            equivalent35mm = eq35,
            nominalZoomRatio = mainEq35?.let { eq35 / it } ?: 1f,
            aperture = apertures?.firstOrNull(),
            hardwareLevel = chars.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL)
                ?: CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED,
            supportsRawSensor = supportsRaw,
            supportsManualSensor = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR),
            supportsManualPostProcessing = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_POST_PROCESSING),
            supportsOis = oisModes.contains(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_ON),
            supportsEis = eisModes.contains(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_ON),
            supportsAwbLock = chars.get(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE) == true,
            supportsAeLock = chars.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE) == true,
            supportsFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true,
            supportsLogicalMultiCamera = isLogicalMultiParent ||
                caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA),
            supports10BitDynamicRange = supports10Bit,
            isoRange = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE),
            exposureTimeRangeNs = chars.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE),
            evRange = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE),
            evStep = evStep,
            minFocusDistance = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f,
            zoomRatioRange = zoomRange,
            jpegSizes = jpegSizes,
            rawSizes = rawSizes,
            videoSizes = videoSizes,
            sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
        )
    }

    private fun compute35mmEquivalent(chars: CameraCharacteristics, focalMm: Float): Float {
        val sensorSize = chars.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE) ?: return focalMm * 6f
        val diagSensor = kotlin.math.sqrt(
            (sensorSize.width * sensorSize.width + sensorSize.height * sensorSize.height).toDouble()
        )
        if (diagSensor <= 0.1) return focalMm * 6f
        // Full-frame 35mm sensor diagonal is 43.266mm
        val cropFactor = 43.266 / diagSensor
        val fovApprox = 2.0 * atan((sensorSize.width / (2.0 * focalMm)))
        return if (fovApprox > 0.0) (focalMm * cropFactor).toFloat() else focalMm * 6f
    }

    private fun deduplicateBackLenses(input: List<CameraLensSpec>): List<CameraLensSpec> {
        val groups = mutableListOf<CameraLensSpec>()
        for (candidate in input) {
            val existingIdx = groups.indexOfFirst {
                abs(it.equivalent35mm - candidate.equivalent35mm) < 2.2f
            }
            if (existingIdx == -1) {
                groups += candidate
            } else {
                val existing = groups[existingIdx]
                // Prefer entries with RAW_SENSOR + manual sensor + physical addressing over limited wrappers.
                val candidateScore = lensScore(candidate)
                val existingScore = lensScore(existing)
                if (candidateScore > existingScore) {
                    groups[existingIdx] = candidate
                }
            }
        }
        return groups
    }

    private fun lensScore(spec: CameraLensSpec): Int {
        var score = 0
        if (spec.supportsRawSensor) score += 10
        if (spec.supportsManualSensor) score += 6
        if (spec.supportsOis) score += 4
        if (spec.physicalCameraId != null) score += 3 // crisp physical routing inside logical camera
        if ((spec.jpegSizes.firstOrNull()?.let { it.width * it.height } ?: 0) >= 12_000_000) score += 2
        return score
    }

    private fun resolveMainEquivalentFocalLength(lenses: List<CameraLensSpec>): Float {
        // S21 FE Main Wide is ~26mm eq, Ultrawide ~13mm eq, Telephoto ~76mm eq.
        val closestTo26 = lenses.minByOrNull { abs(it.equivalent35mm - 26f) }
        if (closestTo26 != null && closestTo26.equivalent35mm in 20f..34f) {
            return closestTo26.equivalent35mm
        }
        return lenses.sortedBy { it.equivalent35mm }.getOrNull(lenses.size / 2)?.equivalent35mm ?: 26f
    }

    private fun formatOneDecimal(value: Float): String {
        val rounded = (value * 10f).roundToInt() / 10f
        return if (rounded % 1f == 0f) rounded.toInt().toString() else String.format("%.1f", rounded)
    }
}
