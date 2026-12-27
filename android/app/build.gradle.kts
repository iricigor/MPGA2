import com.android.build.api.variant.BuildConfigField

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.kotlin.serialization)
}

val websiteSettings = providers.fileContents(rootProject.layout.projectDirectory.file("../.env.local")).asText
val productionRelease = providers.gradleProperty("enableProductionRelease").map { it == "true" }.orElse(false)

fun releaseSetting(name: String, valid: (String) -> Boolean): BuildConfigField<String> {
    val value = providers.environmentVariable(name).orNull.orEmpty()
    if (!valid(value)) throw GradleException("$name must be explicitly supplied and valid for a production release.")
    return BuildConfigField("String", "\"$value\"", null)
}

/**
 * Reads a public setting shared with the website: the environment first, then the repository's .env.local,
 * then the same development default as in vite.config.ts.
 */
fun setting(
    name: String,
    default: String,
    expected: String,
    isValid: (String) -> Boolean,
): Provider<BuildConfigField<String>> =
    providers.environmentVariable(name)
        .filter { it.isNotBlank() }
        .orElse(
            websiteSettings.map { text ->
                text.lineSequence()
                    .map { it.trim() }
                    .firstOrNull { it.startsWith("$name=") }
                    ?.substringAfter('=')
                    ?.trim()
                    ?.trim('"', '\'')
                    .orEmpty()
            },
        )
        .orElse("")
        .map { text ->
            val value = text.ifEmpty { default }
            if (!isValid(value)) {
                throw GradleException("$name, from the environment or .env.local, must be $expected.")
            }
            BuildConfigField("String", "\"$value\"", null)
        }

android {
    namespace = "online.iric.galleb"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        // Registered with Clerk, whose sign-in callback depends on it. Changing it breaks sign-in.
        applicationId = "online.iric.galleb"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "online.iric.galleb.TestRunner"
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

androidComponents {
    // Ordinary builds remain dev-only. This opt-in prepares an unsigned APK, not production approval.
    beforeVariants(selector().withBuildType("release")) { it.enable = productionRelease.get() }

    onVariants { variant ->
        if (variant.buildType == "release") {
            variant.buildConfigFields?.put(
                "CLERK_PUBLISHABLE_KEY",
                releaseSetting("GALLEB_RELEASE_CLERK_PUBLISHABLE_KEY") { it.matches(Regex("pk_live_[A-Za-z0-9+/=_-]+")) },
            )
            variant.buildConfigFields?.put(
                "GALLERY_API_ORIGIN",
                releaseSetting("GALLEB_RELEASE_API_ORIGIN") {
                    it.matches(Regex("https://[A-Za-z0-9.-]+(:[0-9]+)?")) &&
                        !it.contains("-dev.", ignoreCase = true)
                },
            )
            val code = providers.environmentVariable("GALLEB_RELEASE_VERSION_CODE").orNull?.toIntOrNull()
            val name = providers.environmentVariable("GALLEB_RELEASE_VERSION_NAME").orNull.orEmpty()
            if (code == null || code < 2 || !name.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+"))) {
                throw GradleException("Supply GALLEB_RELEASE_VERSION_CODE >= 2 and GALLEB_RELEASE_VERSION_NAME (x.y.z).")
            }
            variant.outputs.forEach {
                it.versionCode.set(code)
                it.versionName.set(name)
            }
            return@onVariants
        }
        variant.buildConfigFields?.put(
            "CLERK_PUBLISHABLE_KEY",
            setting(
                name = "VITE_CLERK_PUBLISHABLE_KEY",
                default = "pk_test_ZW5hYmxpbmctc2tpbmstOTkzMy5jbGVyay5hY2NvdW50cy5kZXYk",
                expected = "a Clerk development key that starts with pk_test_",
            ) { it.matches(Regex("pk_test_[A-Za-z0-9+/=_-]+")) },
        )
        variant.buildConfigFields?.put(
            "GALLERY_API_ORIGIN",
            setting(
                name = "VITE_GALLERY_API_ORIGIN",
                default = "https://func-galleb-dev.azurewebsites.net",
                expected = "the HTTPS origin of the development gallery API, without a path",
            ) { it.matches(Regex("https://[A-Za-z0-9.-]+(:[0-9]+)?")) },
        )
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.compose.material3)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.navigation.compose)

    implementation(libs.clerk.api)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.serialization.json)

    testImplementation(libs.coroutines.test)
    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.compose.ui.test.junit4)
}
