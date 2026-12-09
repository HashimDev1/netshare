package com.example.netshare_node_app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log

/**
 * Pure Kotlin state/classification helper for unit tests and service decisions.
 */
object NodeAgentStatePolicy {
    enum class VpnOwnership(val wireName: String) {
        NONE("none"),
        EXTERNAL_VPN("external_vpn"),
        NETSHARE_TUN("netshare_tun")
    }

    enum class ExecutionMode(val wireName: String) {
        DIRECT("direct"),
        EXTERNAL_VPN_PASSTHROUGH("external_vpn_passthrough"),
        NETSHARE_MANAGED_VPN("netshare_managed_vpn"),
        VERIFYING("verifying"),
        UNAVAILABLE("unavailable")
    }

    fun detectVpnOwnership(
        ownTunActive: Boolean,
        vpnNetworkCount: Int,
        activeNetworkHasVpnTransport: Boolean,
        activeLinkIsOwnTun: Boolean
    ): VpnOwnership {
        if (vpnNetworkCount <= 0 && !activeNetworkHasVpnTransport) {
            return if (ownTunActive) VpnOwnership.NETSHARE_TUN else VpnOwnership.NONE
        }
        if (!ownTunActive) {
            return VpnOwnership.EXTERNAL_VPN
        }
        // NetShare TUN routes only 10.254.1.0/24; any extra VPN interface or unknown active VPN belongs to an external VPN.
        if (vpnNetworkCount > 1 || (activeNetworkHasVpnTransport && !activeLinkIsOwnTun)) {
            return VpnOwnership.EXTERNAL_VPN
        }
        return VpnOwnership.NETSHARE_TUN
    }

    fun resolveExecutionMode(
        isConnected: Boolean,
        externalVpnActive: Boolean,
        ownTunActive: Boolean,
        isValidated: Boolean
    ): ExecutionMode {
        if (!isConnected) return ExecutionMode.UNAVAILABLE
        if (externalVpnActive) return ExecutionMode.EXTERNAL_VPN_PASSTHROUGH
        if (ownTunActive) return ExecutionMode.NETSHARE_MANAGED_VPN
        if (!isValidated) return ExecutionMode.VERIFYING
        return ExecutionMode.DIRECT
    }

    fun canAcquireInternalVpn(externalVpnActive: Boolean, isConnected: Boolean): Boolean {
        return !externalVpnActive && isConnected
    }

    fun buildNetworkSignature(
        networkType: String,
        externalVpnActive: Boolean,
        isValidated: Boolean,
        linkFingerprint: String = "",
    ): String {
        val base = "${networkType.lowercase()}|vpn=$externalVpnActive|valid=$isValidated"
        return if (linkFingerprint.isBlank()) base else "$base|link=$linkFingerprint"
    }

    fun shouldNotifyNetworkTransition(previousSignature: String?, nextSignature: String): Boolean {
        if (previousSignature == null) return false
        return previousSignature != nextSignature
    }

    fun shouldStopOrphanedRestart(hasIntent: Boolean, desiredRunning: Boolean): Boolean {
        return !hasIntent && !desiredRunning
    }

    fun requiresOemBatteryGuidance(manufacturer: String): Boolean {
        val clean = manufacturer.trim().lowercase()
        return clean in setOf("oppo", "oneplus", "realme", "xiaomi", "redmi", "poco", "vivo", "iqoo", "huawei", "honor", "samsung")
    }
}

/**
 * Persistent foreground service keeping NetShare node participation alive across
 * Activity lifecycle events (Back press, app switch, recents, screen off/lock) and
 * monitoring active network/VPN transitions cleanly.
 */
class NetShareNodeService : Service() {

    companion object {
        private const val TAG = "NetShareNodeService"
        private const val PREFS_NAME = "netshare_node_agent_prefs"
        private const val PREF_DESIRED_RUNNING = "desired_running"
        const val ACTION_START = "com.example.netshare_node_app.START_NODE_AGENT"
        const val ACTION_UPDATE = "com.example.netshare_node_app.UPDATE_NODE_AGENT"
        const val ACTION_STOP = "com.example.netshare_node_app.STOP_NODE_AGENT"
        const val ACTION_STOP_FROM_NOTIFICATION = "com.example.netshare_node_app.STOP_NODE_FROM_NOTIFICATION"
        const val EXTRA_TITLE = "notification_title"
        const val EXTRA_DETAIL = "notification_detail"
        private const val CHANNEL_ID = "netshare_node_agent"
        private const val CHANNEL_NAME = "NetShare Node Participation"
        private const val NOTIFICATION_ID = 2027

        @Volatile
        var isServiceRunning: Boolean = false
            private set

        @Volatile
        private var currentTitle: String = "NetShare Node Active"

        @Volatile
        private var currentDetail: String = "Connected and monitoring in background"

        fun wasDesiredRunning(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(PREF_DESIRED_RUNNING, false)
        }

        private fun setDesiredRunning(context: Context, desired: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(PREF_DESIRED_RUNNING, desired)
                .apply()
        }

        fun startAgent(context: Context, title: String, detail: String) {
            setDesiredRunning(context, true)
            val intent = Intent(context, NetShareNodeService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun updateNotificationText(context: Context, title: String, detail: String) {
            currentTitle = title
            currentDetail = detail
            if (!isServiceRunning) return
            val intent = Intent(context, NetShareNodeService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
            }
            try {
                context.startService(intent)
            } catch (e: Exception) {
                Log.w(TAG, "Unable to update foreground notification: ${e.message}")
            }
        }

        fun stopAgent(context: Context) {
            setDesiredRunning(context, false)
            val intent = Intent(context, NetShareNodeService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
                context.stopService(intent)
            }
        }

        fun hasActiveExternalVpn(context: Context): Boolean {
            return inspectNetwork(context)["externalVpnActive"] == true
        }

        fun inspectNetwork(context: Context): Map<String, Any?> {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return mapOf(
                    "networkType" to "unknown",
                    "externalVpnActive" to false,
                    "vpnRouted" to false,
                    "ownTunActive" to NetShareVpnService.isTunnelRunning(),
                    "vpnOwnership" to if (NetShareVpnService.isTunnelRunning()) {
                        NodeAgentStatePolicy.VpnOwnership.NETSHARE_TUN.wireName
                    } else {
                        NodeAgentStatePolicy.VpnOwnership.NONE.wireName
                    },
                    "executionMode" to NodeAgentStatePolicy.ExecutionMode.UNAVAILABLE.wireName,
                    "isConnected" to false,
                    "isValidated" to false,
                    "linkFingerprint" to ""
                )

            val ownTunActive = NetShareVpnService.isTunnelRunning()
            var hasWifi = false
            var hasCellular = false
            var hasEthernet = false
            var hasExternalVpn = false
            var vpnNetworkCount = 0
            var isConnected = false
            var isValidated = false

            val activeNetwork = cm.activeNetwork
            val activeCaps = activeNetwork?.let { cm.getNetworkCapabilities(it) }
            val activeLinkIf = activeNetwork?.let { cm.getLinkProperties(it)?.interfaceName }
            val activeNetworkHasVpn = activeCaps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
            val activeIsOwnTun = ownTunActive && activeLinkIf == "tun0"
            val vpnRouted = !activeIsOwnTun && activeNetworkHasVpn

            val fpParts = ArrayList<String>()
            if (activeNetwork != null && !activeIsOwnTun) {
                val activeLp = cm.getLinkProperties(activeNetwork)
                val activeIpv4s = activeLp?.linkAddresses
                    ?.mapNotNull { it.address }
                    ?.filterIsInstance<java.net.Inet4Address>()
                    ?.mapNotNull { it.hostAddress }
                    ?.sorted()
                    ?.joinToString(",") ?: ""
                fpParts.add("act=${activeLinkIf ?: ""}:$activeIpv4s")
            }
            if (activeNetwork != null) {
                if (activeCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true || activeNetworkHasVpn) {
                    isConnected = true
                }
                if (activeCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true) {
                    isValidated = true
                }
            }

            @Suppress("DEPRECATION")
            for (network in cm.allNetworks) {
                val caps = cm.getNetworkCapabilities(network) ?: continue
                val info = cm.getNetworkInfo(network)
                val lp = cm.getLinkProperties(network)
                val linkIfName = lp?.interfaceName
                val isVpnTransport = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                if (isVpnTransport) {
                    vpnNetworkCount += 1
                    val isOwnTun = ownTunActive && linkIfName == "tun0"
                    if (!isOwnTun) {
                        hasExternalVpn = true
                        isConnected = true
                        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                            isValidated = true
                        }
                        val vpnAddrs = lp?.linkAddresses
                            ?.mapNotNull { it.address }
                            ?.filterIsInstance<java.net.Inet4Address>()
                            ?.mapNotNull { it.hostAddress }
                            ?.sorted()
                            ?.joinToString(",") ?: ""
                        fpParts.add("vpn=${linkIfName ?: ""}:$vpnAddrs")
                    }
                    continue
                }
                if (info?.isConnected != true && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                    continue
                }
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) hasWifi = true
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) hasCellular = true
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) hasEthernet = true
                isConnected = true
                if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                    isValidated = true
                }
            }

            val ownership = NodeAgentStatePolicy.detectVpnOwnership(
                ownTunActive = ownTunActive,
                vpnNetworkCount = vpnNetworkCount,
                activeNetworkHasVpnTransport = activeNetworkHasVpn,
                activeLinkIsOwnTun = activeIsOwnTun
            )
            if (ownership == NodeAgentStatePolicy.VpnOwnership.EXTERNAL_VPN) {
                hasExternalVpn = true
            }
            val executionMode = NodeAgentStatePolicy.resolveExecutionMode(
                isConnected = isConnected,
                externalVpnActive = hasExternalVpn,
                ownTunActive = ownTunActive && !hasExternalVpn,
                isValidated = isValidated
            )

            val baseType = when {
                hasWifi -> "wifi"
                hasCellular -> "cellular"
                hasEthernet -> "ethernet"
                hasExternalVpn -> "vpn"
                else -> "none"
            }

            val linkFingerprint = fpParts.sorted().joinToString(";").hashCode().toString()
            return mapOf(
                "networkType" to baseType,
                "externalVpnActive" to hasExternalVpn,
                "vpnRouted" to (vpnRouted || (hasExternalVpn && baseType == "vpn")),
                "ownTunActive" to ownTunActive,
                "vpnOwnership" to ownership.wireName,
                "executionMode" to executionMode.wireName,
                "isConnected" to isConnected,
                "isValidated" to isValidated,
                "linkFingerprint" to linkFingerprint
            )
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetworkSignature: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (NodeAgentStatePolicy.shouldStopOrphanedRestart(intent != null, wasDesiredRunning(this))) {
            Log.i(TAG, "Ignoring orphaned OS restart because participation is not desired")
            shutdownService(reason = "not_desired")
            return START_NOT_STICKY
        }

        val action = intent?.action

        if (action == ACTION_STOP_FROM_NOTIFICATION) {
            Log.i(TAG, "Stop Participation requested from persistent notification")
            setDesiredRunning(this, false)
            NetShareNodeApplication.emitForegroundEvent(
                mapOf(
                    "event" to "stop_requested",
                    "source" to "notification"
                )
            )
            shutdownService()
            return START_NOT_STICKY
        }

        if (action == ACTION_STOP) {
            Log.i(TAG, "Stopping persistent foreground node service")
            setDesiredRunning(this, false)
            shutdownService()
            return START_NOT_STICKY
        }

        val title = intent?.getStringExtra(EXTRA_TITLE) ?: currentTitle
        val detail = intent?.getStringExtra(EXTRA_DETAIL) ?: currentDetail
        currentTitle = title
        currentDetail = detail

        // Promote to foreground immediately on start (including START_STICKY OS restarts)
        try {
            promoteForeground(buildNotification(title, detail))
        } catch (e: Exception) {
            Log.e(TAG, "Foreground node service promotion failed: ${e.message}", e)
            isServiceRunning = false
            releaseWakeLock()
            unregisterNetworkWatcher()
            NetShareNodeApplication.emitForegroundEvent(
                mapOf(
                    "event" to "service_stopped",
                    "isRunning" to false,
                    "reason" to "foreground_start_denied"
                )
            )
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        isServiceRunning = true

        if (action != ACTION_UPDATE) {
            acquireWakeLock()
            registerNetworkWatcher()
            // Ensure background cached FlutterEngine is ready if system restarted the service
            NetShareNodeApplication.ensureEngine(applicationContext)
            NetShareNodeApplication.emitForegroundEvent(
                mapOf(
                    "event" to "service_started",
                    "isRunning" to true,
                    "network" to inspectNetwork(this)
                )
            )
        }

        return START_STICKY
    }

    private fun promoteForeground(notification: Notification) {
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun shutdownService(reason: String = "stopped") {
        isServiceRunning = false
        unregisterNetworkWatcher()
        releaseWakeLock()
        NetShareNodeApplication.emitForegroundEvent(
            mapOf(
                "event" to "service_stopped",
                "isRunning" to false,
                "reason" to reason
            )
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NetShare::NodeParticipationWakeLock").apply {
                setReferenceCounted(false)
                acquire(6 * 60 * 60 * 1000L)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to acquire WakeLock: ${e.message}")
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        } finally {
            wakeLock = null
        }
    }

    private val networkDebounceHandler = Handler(Looper.getMainLooper())
    private var pendingNetworkRunnable: Runnable? = null

    private fun registerNetworkWatcher() {
        if (networkCallback != null) return
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val baseline = inspectNetwork(this)
        lastNetworkSignature = NodeAgentStatePolicy.buildNetworkSignature(
            baseline["networkType"] as String,
            baseline["externalVpnActive"] as Boolean,
            baseline["isValidated"] as Boolean,
            baseline["linkFingerprint"]?.toString() ?: ""
        )

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = notifyIfNetworkChanged("available")
            override fun onLost(network: Network) = notifyIfNetworkChanged("lost")
            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) =
                notifyIfNetworkChanged("capabilities_changed")
            override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) =
                notifyIfNetworkChanged("link_properties_changed")
        }
        networkCallback = callback
        try {
            val request = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            cm.registerNetworkCallback(request, callback)
        } catch (e: Exception) {
            Log.w(TAG, "registerNetworkCallback failed: ${e.message}")
        }
    }

    private fun unregisterNetworkWatcher() {
        pendingNetworkRunnable?.let { networkDebounceHandler.removeCallbacks(it) }
        pendingNetworkRunnable = null
        val cb = networkCallback ?: return
        networkCallback = null
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            cm?.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
    }

    private fun notifyIfNetworkChanged(reason: String) {
        pendingNetworkRunnable?.let { networkDebounceHandler.removeCallbacks(it) }
        val runnable = Runnable {
            val snapshot = inspectNetwork(this)
            val nextSig = NodeAgentStatePolicy.buildNetworkSignature(
                snapshot["networkType"] as String,
                snapshot["externalVpnActive"] as Boolean,
                snapshot["isValidated"] as Boolean,
                snapshot["linkFingerprint"]?.toString() ?: ""
            )
            if (NodeAgentStatePolicy.shouldNotifyNetworkTransition(lastNetworkSignature, nextSig)) {
                Log.i(
                    TAG,
                    "[VPN_OWNERSHIP_CHANGE] Network transition ($reason): type=${snapshot["networkType"]}, " +
                        "ownership=${snapshot["vpnOwnership"]}, mode=${snapshot["executionMode"]}, " +
                        "externalVpn=${snapshot["externalVpnActive"]}, ownTun=${snapshot["ownTunActive"]}"
                )
                lastNetworkSignature = nextSig
                NetShareNodeApplication.emitForegroundEvent(
                    mapOf(
                        "event" to "network_changed",
                        "reason" to reason,
                        "network" to snapshot
                    )
                )
            } else {
                lastNetworkSignature = nextSig
            }
        }
        pendingNetworkRunnable = runnable
        networkDebounceHandler.postDelayed(runnable, 350L)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Persistent status notification while NetShare Node Agent is participating"
                setShowBadge(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(title: String, content: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, NetShareNodeService::class.java).apply {
            action = ACTION_STOP_FROM_NOTIFICATION
        }
        val stopPending = PendingIntent.getService(
            this, 1, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle(title)
            .setContentText(content)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openPending)
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_menu_close_clear_cancel,
                    "Stop Participation",
                    stopPending
                ).build()
            )
            .build()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "Foreground service timeout triggered by system (startId=$startId, fgsType=$fgsType)")
        setDesiredRunning(this, false)
        shutdownService(reason = "fgs_timeout")
    }

    override fun onDestroy() {
        isServiceRunning = false
        unregisterNetworkWatcher()
        releaseWakeLock()
        super.onDestroy()
    }
}
