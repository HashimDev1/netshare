package com.example.netshare_node_app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import android.os.Build
import android.util.Log
import android.util.Base64
import java.io.ByteArrayOutputStream
import androidx.annotation.NonNull
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/**
 * MainActivity with Flutter Platform-Channel Bridge for NetShare VpnService.
 *
 * Exposes:
 * - MethodChannel: "io.netshare.node/vpn"
 *     - checkPermission
 *     - requestPermission
 *     - startService
 *     - stopService
 *     - getStatus
 * - EventChannel: "io.netshare.node/vpn_events"
 *     - Streams real-time VPN state changes (e.g. connected, disconnected, onRevoke)
 */
class MainActivity : FlutterActivity() {

    companion object {
        private const val TAG = "MainActivity"
        private const val FOREGROUND_METHOD_CHANNEL = "io.netshare.node/foreground_ui"
        private const val VPN_REQUEST_CODE = 0x2026
        private const val PROOF_REQUEST_CODE = 0x2027
        private const val CSV_REQUEST_CODE = 0x2028
        private const val NOTIFICATION_PERMISSION_REQUEST_CODE = 0x2029
    }

    private var pendingPermissionResult: MethodChannel.Result? = null
    private var pendingNotificationPermissionResult: MethodChannel.Result? = null
    private var pendingDocumentResult: MethodChannel.Result? = null
    private var pendingCsv: String? = null
    private var pendingPng: ByteArray? = null

    override fun provideFlutterEngine(@NonNull context: Context): FlutterEngine? {
        return NetShareNodeApplication.ensureEngine(context.applicationContext)
    }

    override fun shouldDestroyEngineWithHost(): Boolean {
        // Keep the cached FlutterEngine alive so Socket.IO, heartbeats, and WebRTC
        // task handlers continue uninterrupted when Activity is closed or backgrounded.
        return false
    }

    override fun configureFlutterEngine(@NonNull flutterEngine: FlutterEngine) {
        // Ensure NetShareNodeApplication background channels exist; do not re-destroy engine.
        NetShareNodeApplication.ensureEngine(applicationContext)
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, FOREGROUND_METHOD_CHANNEL).setMethodCallHandler { call, result ->
            when (call.method) {
                "checkNotificationPermission" -> {
                    val granted = if (Build.VERSION.SDK_INT >= 33) {
                        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
                    } else {
                        true
                    }
                    result.success(granted)
                }
                "requestNotificationPermission" -> {
                    if (Build.VERSION.SDK_INT < 33) {
                        result.success(true)
                    } else if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                        result.success(true)
                    } else if (pendingNotificationPermissionResult != null) {
                        result.error("CONCURRENT_REQUEST", "Notification permission request already in progress", null)
                    } else {
                        pendingNotificationPermissionResult = result
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATION_PERMISSION_REQUEST_CODE)
                    }
                }
                "moveToBackground" -> {
                    val moved = moveTaskToBack(true)
                    result.success(moved)
                }
                "openAppInfoSettings" -> {
                    result.success(launchAppDetailsSettings())
                }
                else -> result.notImplemented()
            }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "io.netshare.app/documents").setMethodCallHandler { call, result ->
            if (pendingDocumentResult != null) {
                result.error("DOCUMENT_BUSY", "A document operation is already in progress", null)
            } else if (call.method == "pickProof" || call.method == "saveCsv" || call.method == "saveText" || call.method == "savePng") {
                val saving = call.method == "saveCsv" || call.method == "saveText" || call.method == "savePng"
                val content: String? = if (call.method == "savePng") null else call.argument("content")
                val png: ByteArray? = if (call.method == "savePng") call.argument("content") else null
                val mimeType = if (call.method == "saveText") call.argument<String>("mimeType") ?: "text/plain" else if (call.method == "savePng") "image/png" else "text/csv"
                if ((call.method == "savePng" && (png == null || png.isEmpty() || png.size > 2 * 1024 * 1024)) ||
                    (saving && call.method != "savePng" && (content == null || content.toByteArray(Charsets.UTF_8).size > 2 * 1024 * 1024))) {
                    result.error("INVALID_REPORT", "Report is missing or exceeds 2 MB", null)
                } else if (call.method == "saveText" && mimeType != "text/plain") {
                    result.error("INVALID_TEXT_TYPE", "Fetched content must be saved as plain text", null)
                } else {
                    pendingDocumentResult = result
                    pendingCsv = if (saving) content else null
                    pendingPng = if (call.method == "savePng") png else null
                    val intent = Intent(if (saving) Intent.ACTION_CREATE_DOCUMENT else Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = if (call.method == "saveText") "text/plain" else if (call.method == "savePng") "image/png" else if (saving) "text/csv" else "*/*"
                        if (saving) putExtra(Intent.EXTRA_TITLE, call.argument<String>("filename") ?: if (call.method == "savePng") "netshare-screenshot.png" else "netshare-report.csv")
                        else putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/png", "image/jpeg", "application/pdf"))
                    }
                    try { startActivityForResult(intent, if (saving) CSV_REQUEST_CODE else PROOF_REQUEST_CODE) }
                    catch (error: Exception) {
                        pendingDocumentResult = null; pendingCsv = null; pendingPng = null
                        result.error("PICKER_UNAVAILABLE", "Could not open the document picker", null)
                    }
                }
            } else if (call.method == "openExternalUrl") {
                val url = call.argument<String>("url")?.trim()
                if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
                    result.error("INVALID_URL", "Only HTTP/HTTPS URLs are supported", null)
                } else {
                    try {
                        val intent = Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url))
                        startActivity(intent)
                        result.success(true)
                    } catch (error: Exception) {
                        result.error("LAUNCH_FAILED", "Could not open browser checkout", null)
                    }
                }
            } else result.notImplemented()
        }

        // Attach activity-UI helpers while application engine owns VPN & event channels cleanly
        NetShareNodeApplication.setCurrentActivity(this)
    }

    fun launchVpnPermissionPrompt(prepareIntent: Intent, result: MethodChannel.Result) {
        if (pendingPermissionResult != null) {
            result.error("CONCURRENT_REQUEST", "A VPN permission request is already in progress", null)
            return
        }
        pendingPermissionResult = result
        try {
            startActivityForResult(prepareIntent, VPN_REQUEST_CODE)
        } catch (e: Exception) {
            pendingPermissionResult = null
            result.error("INTENT_FAILED", "Failed to launch VPN permission intent: ${e.message}", null)
        }
    }

    fun launchBatterySettingsFromChannel(): Map<String, Any?> = launchBatterySettingsIntent()

    fun launchAppDetailsFromChannel(): Map<String, Any?> = mapOf(
        "supported" to canResolveIntent(buildAppDetailsIntent()),
        "launched" to launchAppDetailsSettings(),
        "target" to "app_details"
    )

    override fun onResume() {
        super.onResume()
        NetShareNodeApplication.setCurrentActivity(this)
    }

    override fun onDestroy() {
        if (NetShareNodeApplication.getCurrentActivity() === this) {
            NetShareNodeApplication.setCurrentActivity(null)
        }
        pendingPermissionResult?.error("ACTIVITY_CLOSED", "Activity closed before VPN permission completed", null)
        pendingPermissionResult = null
        pendingNotificationPermissionResult?.error("ACTIVITY_CLOSED", "Activity closed before notification permission completed", null)
        pendingNotificationPermissionResult = null
        pendingDocumentResult?.error("ACTIVITY_CLOSED", "Document activity closed; retry the operation", null)
        pendingDocumentResult = null
        pendingCsv = null
        pendingPng = null
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            pendingNotificationPermissionResult?.success(granted)
            pendingNotificationPermissionResult = null
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == PROOF_REQUEST_CODE || requestCode == CSV_REQUEST_CODE) {
            val result = pendingDocumentResult ?: return
            val uri = data?.data
            val csv = pendingCsv
            val png = pendingPng
            if (resultCode != Activity.RESULT_OK || uri == null) {
                pendingDocumentResult = null; pendingCsv = null; pendingPng = null
                result.success(if (requestCode == CSV_REQUEST_CODE) false else null)
                return
            }
            Thread {
                try {
                    val payload: Any = if (requestCode == CSV_REQUEST_CODE) {
                        contentResolver.openOutputStream(uri, "wt")?.use {
                            if (png != null) it.write(png) else it.write((csv ?: "").toByteArray(Charsets.UTF_8))
                        }
                            ?: throw IllegalStateException("Cannot write selected document")
                        true
                    } else {
                        val mime = contentResolver.getType(uri) ?: ""
                        require(mime in setOf("image/png", "image/jpeg", "application/pdf")) { "Proof must be PNG, JPEG or PDF" }
                        val bytes = contentResolver.openInputStream(uri)?.use { stream ->
                            val output = ByteArrayOutputStream()
                            val buffer = ByteArray(8192)
                            var size = 0
                            while (true) {
                                val count = stream.read(buffer)
                                if (count < 0) break
                                size += count
                                require(size <= 2 * 1024 * 1024) { "Proof exceeds 2 MB" }
                                output.write(buffer, 0, count)
                            }
                            require(size > 0) { "Proof is empty" }
                            output.toByteArray()
                        } ?: throw IllegalStateException("Cannot read selected document")
                        mapOf("mime" to mime, "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP), "size" to bytes.size)
                    }
                    runOnUiThread { if (pendingDocumentResult === result) { pendingDocumentResult = null; pendingCsv = null; pendingPng = null; result.success(payload) } }
                } catch (error: Exception) {
                    runOnUiThread { if (pendingDocumentResult === result) { pendingDocumentResult = null; pendingCsv = null; pendingPng = null; result.error("DOCUMENT_FAILED", error.message, null) } }
                }
            }.start()
            return
        }

        if (requestCode == VPN_REQUEST_CODE) {
            val granted = resultCode == Activity.RESULT_OK
            Log.d(TAG, "VPN permission activity result: granted=$granted (resultCode=$resultCode)")
            pendingPermissionResult?.success(granted)
            pendingPermissionResult = null
        }
    }

    private fun canResolveIntent(intent: Intent): Boolean {
        return try {
            intent.resolveActivity(packageManager) != null
        } catch (_: Exception) {
            false
        }
    }

    private fun buildAppDetailsIntent(): Intent {
        return Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = android.net.Uri.fromParts("package", packageName, null)
        }
    }

    private fun launchAppDetailsSettings(): Boolean {
        val intent = buildAppDetailsIntent()
        if (!canResolveIntent(intent)) return false
        return try {
            startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun launchBatterySettingsIntent(): Map<String, Any?> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val batteryListIntent = Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            if (canResolveIntent(batteryListIntent)) {
                try {
                    startActivity(batteryListIntent)
                    return mapOf(
                        "supported" to true,
                        "launched" to true,
                        "target" to "battery_optimization_list",
                        "fallbackUsed" to false
                    )
                } catch (_: Exception) {
                    // Fall through cleanly to App Info details if OEM blocks the battery list activity.
                }
            }
        }
        val appDetailsSupported = canResolveIntent(buildAppDetailsIntent())
        val appDetailsLaunched = launchAppDetailsSettings()
        return mapOf(
            "supported" to appDetailsSupported,
            "launched" to appDetailsLaunched,
            "target" to if (appDetailsLaunched) "app_details" else "none",
            "fallbackUsed" to true
        )
    }

    private fun readBatteryOptimizationStatus(): Map<String, Any?> {
        val powerManager = getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
        val activityManager = getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager
        val dozeExempt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && powerManager != null) {
            try {
                powerManager.isIgnoringBatteryOptimizations(packageName)
            } catch (_: Exception) {
                false
            }
        } else {
            true
        }
        val backgroundRestricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && activityManager != null) {
            try {
                activityManager.isBackgroundRestricted
            } catch (_: Exception) {
                false
            }
        } else {
            false
        }
        val batteryListSupported = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            canResolveIntent(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        } else {
            false
        }
        val appDetailsSupported = canResolveIntent(buildAppDetailsIntent())

        return mapOf(
            "verified" to true,
            "dozeExempt" to dozeExempt,
            "backgroundRestricted" to backgroundRestricted,
            "unrestrictedRecommended" to (dozeExempt && !backgroundRestricted),
            "manufacturer" to (Build.MANUFACTURER ?: ""),
            "model" to (Build.MODEL ?: ""),
            "androidRelease" to (Build.VERSION.RELEASE ?: ""),
            "sdkInt" to Build.VERSION.SDK_INT,
            "batteryListIntentSupported" to batteryListSupported,
            "appDetailsIntentSupported" to appDetailsSupported,
            "requiresOemManualCheck" to NodeAgentStatePolicy.requiresOemBatteryGuidance(Build.MANUFACTURER ?: "")
        )
    }

    private fun dummyAnchor() {}
}
