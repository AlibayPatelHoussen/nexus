plugins {
    alias(libs.plugins.android)
    alias(libs.plugins.compose)
    alias(libs.plugins.serialization)
}

android {
    namespace = "app.nexus.tv"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        applicationId = "app.nexus.tv"
        minSdk = 24
        targetSdk = 36
        // Never raised: Nexus knows its versions by their files (backend/src/services/tv/android.ts), and the system
        // must also take an older one when Nexus itself goes back
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            // Not signed here: each Nexus signs the app it gives with its own key
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // (the languages of the libraries' own texts, none of which is shown)
    androidResources.localeFilters += "fr"

    packaging.resources.excludes += setOf("META-INF/*.version", "META-INF/**/LICENSE*", "kotlin/**", "DebugProbesKt.bin")

    testOptions.unitTests.isIncludeAndroidResources = true

    lint {
        warningsAsErrors = true
        // Versions are Dependabot's work
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
        // A television is xhdpi, xxxhdpi in 4K
        disable += "IconMissingDensityFolder"
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.activity)
    implementation(libs.core)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.hls)
    implementation(libs.media3.okhttp)
    implementation(libs.coil)
    implementation(libs.coil.okhttp)
    implementation(libs.okhttp)
    implementation(libs.serialization)
    implementation(libs.coroutines)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.okhttp.server)
}
