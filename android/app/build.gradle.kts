import com.android.build.api.variant.BuildConfigField
import java.net.URI
import java.util.Base64

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.kotlin.serialization)
}

val websiteSettings = providers.fileContents(rootProject.layout.projectDirectory.file("../.env.local")).asText
val productionRelease = providers.gradleProperty("enableProductionRelease").map { it == "true" }.orElse(false)
val requireDevelopmentSettings = providers.gradleProperty("requireDevelopmentSettings").map { it == "true" }.orElse(false)

fun validHost(value: String): Boolean =
    value.length <= 253 && value.contains('.') && value.split('.').all {
        it.matches(Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"))
    }

fun validKey(value: String, prefix: String): Boolean {
    if (!value.startsWith(prefix)) return false
    val decoded = try {
        String(Base64.getDecoder().decode(value.removePrefix(prefix)), Charsets.UTF_8)
    } catch (_: IllegalArgumentException) {
        return false
    }
    return decoded.endsWith('$') && validHost(decoded.dropLast(1))
}

fun validOrigin(value: String): Boolean {
    val uri = try {
        URI(value)
    } catch (_: java.net.URISyntaxException) {
        return false
    }
    return uri.scheme == "https" && validHost(uri.host.orEmpty()) &&
        uri.rawUserInfo == null && uri.rawPath.orEmpty().isEmpty() &&
        uri.rawQuery == null && uri.rawFragment == null &&
        (uri.port == -1 || uri.port in 1..65535)
}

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
): Provider<BuildConfigField<String>> {
    if (requireDevelopmentSettings.get()) {
        val value = providers.environmentVariable(name).orNull.orEmpty()
        if (!isValid(value) || (name == "VITE_GALLERY_API_ORIGIN" &&
                value != "https://func-galleb-dev.azurewebsites.net")) {
            throw GradleException("$name must be explicitly supplied and valid for the deployed development instance.")
        }
        return providers.provider { BuildConfigField("String", "\"$value\"", null) }
    }
    return providers.environmentVariable(name)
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
        // Smaller to download. The code is large, and the app does not come from a store that would compress it.
        jniLibs.useLegacyPackaging = true
        // Face recognition works on 64-bit phones. Everything else works on all others too, so they can still install the app.
        jniLibs.excludes += listOf("lib/armeabi-v7a/libonnxruntime*.so", "lib/x86/libonnxruntime*.so")
    }

    sourceSets {
        getByName("main").assets.directories += "../../public/demo"
        getByName("androidTest").assets.directories += "../../recognition/tests"
    }
}

/** Puts the licences of what the app contains into the app. */
abstract class CopyNotices : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val notices: RegularFileProperty

    @get:OutputDirectory
    abstract val assets: DirectoryProperty

    @TaskAction
    fun copy() {
        notices.get().asFile.copyTo(assets.file("third-party-notices.txt").get().asFile, overwrite = true)
    }
}

val copyNotices = tasks.register<CopyNotices>("copyNotices") {
    notices = rootProject.layout.projectDirectory.file("../public/third-party-notices.txt")
}

tasks.withType<Test>().configureEach {
    inputs.dir(rootProject.layout.projectDirectory.dir("../recognition/tests")).withPathSensitivity(PathSensitivity.RELATIVE)
    environment("ORT_DISABLE_TELEMETRY", "1")
}

androidComponents {
    // Ordinary builds remain dev-only. This opt-in prepares an unsigned APK, not production approval.
    beforeVariants(selector().withBuildType("release")) { it.enable = productionRelease.get() }

    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(copyNotices, CopyNotices::assets)
        if (variant.buildType == "release") {
            // Only emulators and a few old tablets have these processors.
            variant.packaging.jniLibs.excludes.add("lib/x86_64/libonnxruntime*.so")
            variant.buildConfigFields?.put(
                "CLERK_PUBLISHABLE_KEY",
                releaseSetting("GALLEB_RELEASE_CLERK_PUBLISHABLE_KEY") { validKey(it, "pk_live_") },
            )
            variant.buildConfigFields?.put(
                "GALLERY_API_ORIGIN",
                releaseSetting("GALLEB_RELEASE_API_ORIGIN") {
                    validOrigin(it) &&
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
            ) { validKey(it, "pk_test_") },
        )
        variant.buildConfigFields?.put(
            "GALLERY_API_ORIGIN",
            setting(
                name = "VITE_GALLERY_API_ORIGIN",
                default = "https://func-galleb-dev.azurewebsites.net",
                expected = "the HTTPS origin of the development gallery API, without a path",
            ) { validOrigin(it) },
        )
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.core)
    implementation(libs.exifinterface)
    implementation(libs.compose.material3)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.navigation.compose)

    implementation(libs.clerk.api)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.onnxruntime.android)
    implementation(libs.serialization.json)

    testImplementation(libs.coroutines.test)
    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.onnxruntime)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.compose.ui.test.junit4)
}
