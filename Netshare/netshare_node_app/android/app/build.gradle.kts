import java.io.File
import java.util.Properties
import org.gradle.api.GradleException

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val keyPropertiesFile = rootProject.file("key.properties")
val keyProperties = Properties()
if (keyPropertiesFile.exists()) {
    keyPropertiesFile.inputStream().use { keyProperties.load(it) }
}

fun resolveSigningValue(envKeys: List<String>, propKey: String): String {
    for (envKey in envKeys) {
        val envValue = System.getenv(envKey)?.trim()
        if (!envValue.isNullOrEmpty()) return envValue
    }
    return keyProperties.getProperty(propKey)?.trim().orEmpty()
}

val releaseKeystorePath = resolveSigningValue(
    listOf("NETSHARE_ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PATH"),
    "storeFile",
)
val releaseStorePassword = resolveSigningValue(
    listOf("NETSHARE_ANDROID_STORE_PASSWORD", "ANDROID_KEYSTORE_PASSWORD"),
    "storePassword",
)
val releaseKeyAlias = resolveSigningValue(
    listOf("NETSHARE_ANDROID_KEY_ALIAS", "ANDROID_KEY_ALIAS"),
    "keyAlias",
)
val releaseKeyPassword = resolveSigningValue(
    listOf("NETSHARE_ANDROID_KEY_PASSWORD", "ANDROID_KEY_PASSWORD"),
    "keyPassword",
)

val releaseKeystoreFile: File? = if (releaseKeystorePath.isNotEmpty()) {
    val candidate = File(releaseKeystorePath)
    if (candidate.isAbsolute) candidate else rootProject.file(releaseKeystorePath)
} else {
    null
}

val hasReleaseSigning =
    releaseKeystoreFile != null &&
        releaseKeystoreFile.exists() &&
        releaseStorePassword.isNotEmpty() &&
        releaseKeyAlias.isNotEmpty() &&
        releaseKeyPassword.isNotEmpty()

android {
    namespace = "com.example.netshare_node_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.example.netshare_node_app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        // API 21 probe fails: shared_preferences_android 2.4.23 requires 24;
        // Flutter 3.41.9 itself supports API 24+. See Phase 9 release report.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseKeystoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            // Release builds must use explicit release signing credentials
            // (via environment variables or android/key.properties), never debug keys.
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
}

gradle.taskGraph.whenReady {
    val runningReleasePackaging = allTasks.any { task ->
        val name = task.name
        name.contains("Release", ignoreCase = false) &&
            (name.startsWith("assemble") ||
                name.startsWith("bundle") ||
                name.startsWith("package") ||
                name.startsWith("sign"))
    }
    if (runningReleasePackaging && !hasReleaseSigning) {
        val missingDetail = if (releaseKeystoreFile != null && !releaseKeystoreFile.exists()) {
            "Configured keystore file does not exist: ${releaseKeystoreFile.path}"
        } else {
            "Provide android/key.properties or NETSHARE_ANDROID_KEYSTORE_PATH, NETSHARE_ANDROID_STORE_PASSWORD, NETSHARE_ANDROID_KEY_ALIAS, and NETSHARE_ANDROID_KEY_PASSWORD."
        }
        throw GradleException(
            "Release signing credentials are required; debug-key fallback is disabled for release builds. $missingDetail"
        )
    }
}

flutter {
    source = "../.."
}

dependencies {
    // WebViewCompat.addDocumentStartJavaScript for the page-load metrics script
    implementation("androidx.webkit:webkit:1.12.1")
    testImplementation("junit:junit:4.13.2")
}
