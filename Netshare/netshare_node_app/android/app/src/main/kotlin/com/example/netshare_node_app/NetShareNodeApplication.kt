package com.example.netshare_node_app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference
import io.flutter.FlutterInjector
import io.flutter.app.FlutterApplication
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterEngineCache
import io.flutter.embedding.engine.dart.DartExecutor
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.GeneratedPluginRegistrant

/**
 * Application class owning a cached FlutterEngine so background node networking
 * (Socket.IO, heartbeats, WebRTC signaling, and task execution) continues cleanly
 * even when MainActivity is moved to background or destroyed via Back navigation.
 */
class NetShareNodeApplication : FlutterApplication() {

    companion object {
        const val ENGINE_ID = "netshare_node_engine"
        const val FOREGROUND_EVENT_CHANNEL = "io.netshare.node/foreground_events"
        const val VPN_METHOD_CHANNEL = "io.netshare.node/vpn"
        const val VPN_EVENT_CHANNEL = "io.netshare.node/vpn_events"

        @Volatile
        private var eventSink: EventChannel.EventSink? = null
        @Volatile
        private var vpnEventSink: EventChannel.EventSink? = null
        private val mainHandler = Handler(Looper.getMainLooper())
        @Volatile
        private var channelsRegistered = false
        private val vpnStateListener = object : NetShareVpnService.VpnStateListener {
            override fun onStateChanged(state: NetShareVpnService.State, routingScope: String) {
                mainHandler.post {
                    vpnEventSink?.success(
                        mapOf(
                            "state" to state.name.lowercase(),
                            "routingScope" to routingScope
                        )
                    )
                }
            }
        }

        @Volatile
        private var currentActivityRef: WeakReference<Activity>? = null

        fun setCurrentActivity(activity: Activity?) {
            currentActivityRef = if (activity != null) WeakReference(activity) else null
        }

        fun getCurrentActivity(): Activity? {
            val act = currentActivityRef?.get()
            return if (act != null && !act.isFinishing && !act.isDestroyed) act else null
        }

        @Synchronized
        fun ensureEngine(context: Context): FlutterEngine {
            val cache = FlutterEngineCache.getInstance()
            var engine = cache.get(ENGINE_ID)
            if (engine == null) {
                val loader = FlutterInjector.instance().flutterLoader()
                if (!loader.initialized()) {
                    loader.startInitialization(context.applicationContext)
                }
                loader.ensureInitializationComplete(context.applicationContext, null)
                engine = FlutterEngine(context.applicationContext)
                GeneratedPluginRegistrant.registerWith(engine)
                engine.dartExecutor.executeDartEntrypoint(
                    DartExecutor.DartEntrypoint.createDefault()
                )
                cache.put(ENGINE_ID, engine)
            }
            if (!channelsRegistered) {
                registerBackgroundChannels(context.applicationContext, engine)
                channelsRegistered = true
            }
            return engine
        }

        private fun registerBackgroundChannels(appContext: Context, engine: FlutterEngine) {
            EventChannel(engine.dartExecutor.binaryMessenger, FOREGROUND_EVENT_CHANNEL)
                .setStreamHandler(object : EventChannel.StreamHandler {
                    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                        eventSink = events
                        events?.success(
                            mapOf(
                                "event" to "status",
                                "isRunning" to NetShareNodeService.isServiceRunning,
                                "network" to NetShareNodeService.inspectNetwork(appContext)
                            )
                        )
                    }

                    override fun onCancel(arguments: Any?) {
                        eventSink = null
                    }
                })

            MethodChannel(engine.dartExecutor.binaryMessenger, "io.netshare.node/background_control")
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "startForegroundAgent" -> {
                            val title = call.argument<String>("title") ?: "NetShare Node Active"
                            val detail = call.argument<String>("detail") ?: "Connected and ready for verified tasks"
                            try {
                                NetShareNodeService.startAgent(appContext, title, detail)
                                result.success(true)
                            } catch (e: Exception) {
                                result.error(
                                    "FGS_START_FAILED",
                                    "Failed to start foreground node service: ${e.message}",
                                    null
                                )
                            }
                        }
                        "updateForegroundNotification" -> {
                            val title = call.argument<String>("title") ?: "NetShare Node Active"
                            val detail = call.argument<String>("detail") ?: "Participating in background"
                            NetShareNodeService.updateNotificationText(appContext, title, detail)
                            result.success(true)
                        }
                        "stopForegroundAgent" -> {
                            NetShareNodeService.stopAgent(appContext)
                            result.success(true)
                        }
                        "isForegroundAgentRunning" -> {
                            result.success(NetShareNodeService.isServiceRunning)
                        }
                        "getNetworkState" -> {
                            result.success(NetShareNodeService.inspectNetwork(appContext))
                        }
                        else -> result.notImplemented()
                    }
                }

            MethodChannel(engine.dartExecutor.binaryMessenger, "io.netshare.node/page_load")
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "loadPage" -> {
                            @Suppress("UNCHECKED_CAST")
                            val args = call.arguments as? Map<String, Any?> ?: emptyMap()
                            PerformancePageLoadRenderer.loadPage(
                                appContext = appContext,
                                activityProvider = { getCurrentActivity() },
                                args = args,
                                result = result
                            )
                        }
                        "getWebViewVersion" -> {
                            result.success(runCatching { androidx.webkit.WebViewCompat.getCurrentWebViewPackage(appContext)?.versionName }.getOrNull())
                        }
                        else -> result.notImplemented()
                    }
                }
            MethodChannel(engine.dartExecutor.binaryMessenger, "io.netshare.node/browser_inspect")
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "inspectPage" -> {
                            val args = call.arguments as? Map<String, Any?> ?: emptyMap()
                            BrowserInspectRenderer.inspectPage(
                                appContext = appContext,
                                activityProvider = { getCurrentActivity() },
                                args = args,
                                result = result
                            )
                        }
                        else -> result.notImplemented()
                    }
                }

            // Register VPN control & telemetry channels at Application engine level so
            // headless background restarts of NetShareNodeService never hit MissingPluginException.
            NetShareVpnService.addListener(vpnStateListener)
            EventChannel(engine.dartExecutor.binaryMessenger, VPN_EVENT_CHANNEL)
                .setStreamHandler(object : EventChannel.StreamHandler {
                    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                        vpnEventSink = events
                        events?.success(
                            mapOf(
                                "state" to NetShareVpnService.currentState.name.lowercase(),
                                "routingScope" to NetShareVpnService.currentRoutingScope
                            )
                        )
                    }

                    override fun onCancel(arguments: Any?) {
                        vpnEventSink = null
                    }
                })

            MethodChannel(engine.dartExecutor.binaryMessenger, VPN_METHOD_CHANNEL)
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "checkPermission" -> {
                            result.success(VpnService.prepare(appContext) == null)
                        }
                        "requestPermission" -> {
                            if (NetShareNodeService.hasActiveExternalVpn(appContext)) {
                                android.util.Log.i(
                                    "NetShareVpnBridge",
                                    "[EXTERNAL_VPN_PRESERVED] Blocked VpnService.prepare() permission prompt while external VPN is active"
                                )
                                result.success(false)
                                return@setMethodCallHandler
                            }
                            val prepareIntent = VpnService.prepare(appContext)
                            if (prepareIntent == null) {
                                result.success(true)
                            } else {
                                val act = getCurrentActivity() as? MainActivity
                                if (act == null) {
                                    result.error("ACTIVITY_UNAVAILABLE", "Open the NetShare app to grant VPN permission", null)
                                } else {
                                    act.launchVpnPermissionPrompt(prepareIntent, result)
                                }
                            }
                        }
                        "startService" -> {
                            if (NetShareNodeService.hasActiveExternalVpn(appContext)) {
                                android.util.Log.w(
                                    "NetShareVpnBridge",
                                    "[EXTERNAL_VPN_PRESERVED] Blocked NetShareVpnService startService while external VPN is active"
                                )
                                result.error(
                                    "EXTERNAL_VPN_ACTIVE",
                                    "External VPN is active; NetShare continues in compatible passthrough mode",
                                    null
                                )
                                return@setMethodCallHandler
                            }
                            if (VpnService.prepare(appContext) != null) {
                                result.error("PERMISSION_REQUIRED", "VPN permission must be granted before starting the service", null)
                                return@setMethodCallHandler
                            }
                            val sessionName = call.argument<String>("sessionName") ?: NetShareVpnService.DEFAULT_SESSION_NAME
                            val virtualIp = call.argument<String>("virtualIp") ?: NetShareVpnService.DEFAULT_VIRTUAL_IP
                            val subnetRoute = call.argument<String>("subnetRoute") ?: NetShareVpnService.DEFAULT_SUBNET_ROUTE
                            val prefixLength = call.argument<Int>("prefixLength") ?: NetShareVpnService.DEFAULT_PREFIX_LENGTH
                            val routingSessionId = call.argument<String>("routingSessionId")
                            val authorizedHost = call.argument<String>("authorizedHost")
                            val authorizedPort = call.argument<Int>("authorizedPort")
                            val authorizedMethod = call.argument<String>("authorizedMethod") ?: "GET"
                            val authorizedIps = call.argument<List<String>>("authorizedIps") ?: emptyList()

                            if (routingSessionId.isNullOrBlank() ||
                                authorizedHost.isNullOrBlank() ||
                                authorizedPort == null ||
                                authorizedMethod !in setOf("GET", "HEAD") ||
                                authorizedIps.isEmpty()
                            ) {
                                result.error("INVALID_AUTHORIZATION", "Task-specific routing authorization is required", null)
                                return@setMethodCallHandler
                            }

                            val intent = Intent(appContext, NetShareVpnService::class.java).apply {
                                action = NetShareVpnService.ACTION_START
                                putExtra(NetShareVpnService.EXTRA_SESSION_NAME, sessionName)
                                putExtra(NetShareVpnService.EXTRA_VIRTUAL_IP, virtualIp)
                                putExtra(NetShareVpnService.EXTRA_SUBNET_ROUTE, subnetRoute)
                                putExtra(NetShareVpnService.EXTRA_PREFIX_LENGTH, prefixLength)
                                putExtra(NetShareVpnService.EXTRA_ROUTING_SESSION_ID, routingSessionId)
                                putExtra(NetShareVpnService.EXTRA_AUTHORIZED_HOST, authorizedHost)
                                putExtra(NetShareVpnService.EXTRA_AUTHORIZED_PORT, authorizedPort)
                                putExtra(NetShareVpnService.EXTRA_AUTHORIZED_METHOD, authorizedMethod)
                                putStringArrayListExtra(NetShareVpnService.EXTRA_AUTHORIZED_IPS, ArrayList(authorizedIps))
                                putExtra("traffic_policy", call.argument<String>("trafficPolicy"))
                            }

                            try {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    appContext.startForegroundService(intent)
                                } else {
                                    appContext.startService(intent)
                                }
                                result.success(
                                    mapOf(
                                        "status" to "connecting",
                                        "virtualIp" to virtualIp,
                                        "routingScope" to "$subnetRoute/$prefixLength"
                                    )
                                )
                            } catch (e: Exception) {
                                result.error("START_FAILED", "Failed to start NetShare VpnService: ${e.message}", null)
                            }
                        }
                        "stopService" -> {
                            val intent = Intent(appContext, NetShareVpnService::class.java).apply {
                                action = NetShareVpnService.ACTION_STOP
                            }
                            try {
                                val tunnelActive = NetShareVpnService.isTunnelRunning() ||
                                    NetShareVpnService.currentState == NetShareVpnService.State.CONNECTING
                                if (tunnelActive) {
                                    appContext.startService(intent)
                                    result.success(mapOf("status" to "stopping"))
                                } else {
                                    val stopped = appContext.stopService(intent)
                                    result.success(mapOf("status" to if (stopped) "stopping" else "disconnected"))
                                }
                            } catch (e: Exception) {
                                result.error("STOP_FAILED", "Failed to stop NetShare VpnService: ${e.message}", null)
                            }
                        }
                        "getStatus" -> {
                            val hasPermission = VpnService.prepare(appContext) == null
                            val state = NetShareVpnService.currentState
                            val isRunning = NetShareVpnService.isTunnelRunning() && hasPermission
                            val reportedState = if (state == NetShareVpnService.State.CONNECTED && !isRunning) {
                                NetShareVpnService.State.DISCONNECTED
                            } else state
                            result.success(
                                mapOf(
                                    "status" to reportedState.name.lowercase(),
                                    "hasPermission" to hasPermission,
                                    "routingScope" to NetShareVpnService.currentRoutingScope,
                                    "routingSessionId" to NetShareVpnService.activeRoutingSessionId(),
                                    "isRunning" to isRunning
                                )
                            )
                        }
                        "isVpnNetworkReady" -> {
                            val connectivity = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                            @Suppress("DEPRECATION")
                            val ready = connectivity.allNetworks.any { network ->
                                connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true &&
                                    connectivity.getNetworkInfo(network)?.isConnected == true &&
                                    connectivity.getLinkProperties(network)?.interfaceName == "tun0"
                            }
                            result.success(ready)
                        }
                        "getTunMetrics" -> result.success(NetShareVpnService.getTunMetrics())
                        "isBatteryOptimizationIgnored" -> result.success(readBatteryStatus(appContext)["dozeExempt"] == true)
                        "getBatteryOptimizationStatus" -> result.success(readBatteryStatus(appContext))
                        "openBatteryOptimizationSettings" -> {
                            val act = getCurrentActivity() as? MainActivity
                            result.success(act?.launchBatterySettingsFromChannel()?.get("launched") == true)
                        }
                        "openBatteryOptimizationSettingsWithDetails" -> {
                            val act = getCurrentActivity() as? MainActivity
                            if (act != null) result.success(act.launchBatterySettingsFromChannel())
                            else result.success(mapOf("supported" to false, "launched" to false, "target" to "none", "fallbackUsed" to true))
                        }
                        "openAppInfoSettingsWithDetails" -> {
                            val act = getCurrentActivity() as? MainActivity
                            if (act != null) result.success(act.launchAppDetailsFromChannel())
                            else result.success(mapOf("supported" to false, "launched" to false, "target" to "app_details"))
                        }
                        else -> result.notImplemented()
                    }
                }
        }

        private fun readBatteryStatus(appContext: Context): Map<String, Any?> {
            val powerManager = appContext.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
            val activityManager = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager
            val dozeExempt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && powerManager != null) {
                try { powerManager.isIgnoringBatteryOptimizations(appContext.packageName) } catch (_: Exception) { false }
            } else true
            val backgroundRestricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && activityManager != null) {
                try { activityManager.isBackgroundRestricted } catch (_: Exception) { false }
            } else false
            return mapOf(
                "verified" to true,
                "dozeExempt" to dozeExempt,
                "backgroundRestricted" to backgroundRestricted,
                "unrestrictedRecommended" to (dozeExempt && !backgroundRestricted),
                "manufacturer" to (Build.MANUFACTURER ?: ""),
                "model" to (Build.MODEL ?: ""),
                "androidRelease" to (Build.VERSION.RELEASE ?: ""),
                "sdkInt" to Build.VERSION.SDK_INT,
                "batteryListIntentSupported" to false,
                "appDetailsIntentSupported" to true,
                "requiresOemManualCheck" to NodeAgentStatePolicy.requiresOemBatteryGuidance(Build.MANUFACTURER ?: "")
            )
        }

        fun emitForegroundEvent(payload: Map<String, Any?>) {
            mainHandler.post {
                eventSink?.success(payload)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (NetShareNodeService.wasDesiredRunning(this)) {
            ensureEngine(this)
        }
    }
}
