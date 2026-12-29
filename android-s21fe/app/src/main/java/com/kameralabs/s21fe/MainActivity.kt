package com.kameralabs.s21fe

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : ComponentActivity() {

    private val viewModel: CameraHudViewModel by viewModels()
    private lateinit var controller: CameraController

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val cameraOk = result[Manifest.permission.CAMERA] == true
        viewModel.setPermissionsGranted(cameraOk)
        if (cameraOk) {
            viewModel.refreshCapabilities()
            controller.openCamera(viewModel.uiState.value.activeLens)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }

        controller = CameraController(this, viewModel)
        viewModel.updateAudioAssetAvailability(
            hasShutter = controller.hasCustomShutterAudio(),
            hasBurst = controller.hasCustomBurstAudio()
        )
        checkPermissions()

        setContent {
            val state by viewModel.uiState.collectAsState()
            CameraScreen(
                state = state,
                viewModel = viewModel,
                controller = controller,
                onRequestPermissions = ::requestRequiredPermissions,
                onOpenGallery = ::openSystemGallery
            )
        }
    }

    override fun onResume() {
        super.onResume()
        controller.startBackgroundThread()
        viewModel.startHorizonSensor()
        if (hasCameraPermission()) {
            viewModel.setPermissionsGranted(true)
            controller.openCamera(viewModel.uiState.value.activeLens)
        }
    }

    override fun onPause() {
        viewModel.stopHorizonSensor()
        controller.stopBackgroundThread()
        super.onPause()
    }

    override fun onDestroy() {
        controller.release()
        super.onDestroy()
    }

    private fun hasCameraPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun checkPermissions() {
        if (hasCameraPermission()) {
            viewModel.setPermissionsGranted(true)
        } else {
            requestRequiredPermissions()
        }
    }

    private fun requestRequiredPermissions() {
        permissionLauncher.launch(
            arrayOf(
                Manifest.permission.CAMERA,
                Manifest.permission.RECORD_AUDIO
            )
        )
    }

    private fun openSystemGallery() {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            type = "image/*"
        }
        runCatching { startActivity(intent) }
    }
}
