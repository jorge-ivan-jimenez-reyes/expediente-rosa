plugins {
    id("com.android.application")
    kotlin("plugin.compose")
    kotlin("plugin.serialization")
    id("com.google.devtools.ksp")
}

/** A qué servidor habla: `-Prosa.api=https://…/api`. La variante de desarrollo usa la Mac si no se dice otra. */
val api: String? = providers.gradleProperty("rosa.api").orNull
/** Solo para tomar capturas de las pantallas en desarrollo: `-Prosa.capturas`. */
val capturas = providers.gradleProperty("rosa.capturas").isPresent

android {
    namespace = "expedienterosa.app"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "org.expedienterosa.app"
        minSdk = 26 // Android 8: java.time, y Keystore con AES en todos los equipos.
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".desarrollo"
            // 10.0.2.2 es la computadora vista desde el emulador.
            buildConfigField("String", "API_URL", "\"${api ?: "http://10.0.2.2:8787/api"}\"")
            buildConfigField("boolean", "PERMITE_HTTP", "true")
            buildConfigField("boolean", "PERMITE_CAPTURAS", "$capturas")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            buildConfigField("String", "API_URL", "\"${api.orEmpty()}\"")
            buildConfigField("boolean", "PERMITE_HTTP", "false")
            buildConfigField("boolean", "PERMITE_CAPTURAS", "false")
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
    testOptions.unitTests.isIncludeAndroidResources = true
    lint {
        warningsAsErrors = true
        // Las versiones se suben a propósito, no porque salió otra.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
        disable += "ModifierParameter" // solo estilo: el orden de los parámetros
    }
}

ksp { arg("room.schemaLocation", "$projectDir/esquemas") }

// Una app entregada sin servidor, o con uno sin cifrar, no se compila.
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    val url = api
    doFirst { check(url?.startsWith("https://") == true) { "Falta -Prosa.api=https://…/api" } }
}

dependencies {
    implementation(project(":nucleo"))
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.12.0")

    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.navigation:navigation-compose:2.10.2")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.room:room-runtime:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
    implementation("androidx.work:work-runtime:2.12.0")

    testImplementation(testFixtures(project(":nucleo")))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test.ext:junit:1.3.0")
    testImplementation("androidx.work:work-testing:2.12.0")
    testImplementation(platform("androidx.compose:compose-bom:2026.12.00"))
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    androidTestImplementation(platform("androidx.compose:compose-bom:2026.12.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
