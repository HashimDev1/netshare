pluginManagement {
    val flutterSdkPath =
        run {
            val properties = java.util.Properties()
            val localProps = file("local.properties")
            if (localProps.exists()) {
                localProps.inputStream().use { properties.load(it) }
            }
            val sdkFromProp = properties.getProperty("flutter.sdk")?.takeIf { it.isNotBlank() }
            val sdkFromEnv = System.getenv("FLUTTER_ROOT")?.takeIf { it.isNotBlank() }
            val resolved = sdkFromProp ?: sdkFromEnv
            require(resolved != null) { "flutter.sdk not set in local.properties and FLUTTER_ROOT is unset" }
            resolved
        }

    includeBuild("$flutterSdkPath/packages/flutter_tools/gradle")

    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    id("dev.flutter.flutter-plugin-loader") version "1.0.0"
    id("com.android.application") version "8.11.1" apply false
    id("org.jetbrains.kotlin.android") version "2.2.20" apply false
}

include(":app")
