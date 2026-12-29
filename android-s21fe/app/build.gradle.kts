import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val localProps = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) {
        file.inputStream().use(::load)
    }
}

val aiEnhanceBackendUrl = (localProps.getProperty("AI_ENHANCE_BACKEND_URL") ?: "")
    .trim()
    .replace("\"", "\\\"")

android {
    namespace = "com.kameralabs.s21fe"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.kameralabs.s21fe"
        // Galaxy S21 FE supports CONTROL_ZOOM_RATIO_RANGE (API 30+) and ships with Android 12+
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        // Points to your deployed server hosting POST /api/ai-cam/enhance (keeps FAL_KEY on server)
        buildConfigField("String", "AI_ENHANCE_BACKEND_URL", "\"$aiEnhanceBackendUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.02.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")

    // Coroutines for non-blocking capture, MediaStore I/O, AI DSLR HTTP, and audio/histogram streams
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    // CameraX optional interop (e.g., future ExtensionMode bokeh/night fallback)
    val cameraXVersion = "1.4.1"
    implementation("androidx.camera:camera-core:$cameraXVersion")
    implementation("androidx.camera:camera-camera2:$cameraXVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraXVersion")
    implementation("androidx.camera:camera-extensions:$cameraXVersion")

    // EXIF metadata reading for the Capture Inspector sheet
    implementation("androidx.exifinterface:exifinterface:1.3.7")
}
