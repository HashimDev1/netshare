package com.example.netshare_node_app

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.plugin.common.MethodChannel
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.GZIPInputStream
import java.util.zip.InflaterInputStream
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import org.json.JSONObject

/**
 * Real-device page load renderer for performance_testing (performanceProfile = "pageload").
 *
 * Separate from BrowserInspectRenderer, which is unchanged. Differences, all scoped
 * to this renderer:
 * - JavaScript is enabled (no addJavascriptInterface); a metrics script is injected at
 *   document start (WebViewCompat) or, if unsupported, at onPageStarted.
 * - Cross-origin GET/HEAD subresources are allowed over HTTPS. The page's own host is
 *   fetched through tun0 via the backend-authorized pinned IPs; other hosts are resolved
 *   on the device, every address must be public IPv4, and they are fetched over the
 *   phone's real connection outside the tunnel, charged to the same daily TrafficPolicy.
 * - Cold load: a fresh WebView per task with cache, cookies and web storage cleared
 *   before and after; third-party cookies, popups, permissions, geolocation, downloads
 *   and service workers are blocked; Safe Browsing is on.
 * - Hard caps: 30 s, <= 300 requests, <= 15 MiB encoded bytes (lowered by the envelope).
 */
object PerformancePageLoadRenderer {
    private const val TAG = "PageLoadRenderer"
    private const val HARD_TIMEOUT_MS = 30_000
    private const val HARD_MAX_REQUESTS = 300
    private const val HARD_MAX_BYTES = 15L * 1024L * 1024L
    private const val QUIET_WINDOW_MS = 2_000L
    private const val FRAME_INTERVAL_MS = 500L
    private const val MAX_FRAMES = 10
    private const val FRAME_WIDTH_PX = 360
    private const val MAX_FINAL_PNG_BYTES = 2 * 1024 * 1024
    private const val MAX_REDIRECTS = 5

    private val mainHandler = Handler(Looper.getMainLooper())
    private val workerPool = Executors.newCachedThreadPool()

    @Volatile private var slowDrawEnabled = false

    /** Runs in every page before its own scripts. Unsupported entry types report null, never 0. */
    private val METRICS_JS = """
        (function(){
          if (window.__nsPerf) return;
          var s = { fcp: null, lcp: null, lcpEl: null, cls: 0, cur: 0, curStart: 0, curLast: 0, longtasks: [], supported: {} };
          var types = (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes) || [];
          function obs(type, cb) {
            try {
              if (types.indexOf(type) < 0) { s.supported[type] = false; return; }
              s.supported[type] = true;
              new PerformanceObserver(function (list) { list.getEntries().forEach(cb); }).observe({ type: type, buffered: true });
            } catch (e) { s.supported[type] = false; }
          }
          obs('paint', function (e) { if (e.name === 'first-contentful-paint') s.fcp = e.startTime; });
          obs('largest-contentful-paint', function (e) {
            s.lcp = e.renderTime || e.loadTime || e.startTime;
            var el = e.element;
            s.lcpEl = el ? {
              tag: el.tagName ? String(el.tagName).toLowerCase().slice(0, 32) : null,
              id: el.id ? String(el.id).slice(0, 80) : null,
              className: (typeof el.className === 'string' && el.className) ? el.className.slice(0, 120) : null
            } : null;
          });
          // CLS with session windows (gap < 1 s, window < 5 s), ignoring shifts after input.
          obs('layout-shift', function (e) {
            if (e.hadRecentInput) return;
            var t = e.startTime;
            if (s.cur > 0 && (t - s.curLast) < 1000 && (t - s.curStart) < 5000) { s.cur += e.value; s.curLast = t; }
            else { s.cur = e.value; s.curStart = t; s.curLast = t; }
            if (s.cur > s.cls) s.cls = s.cur;
          });
          obs('longtask', function (e) { if (s.longtasks.length < 2000) s.longtasks.push([e.startTime, e.duration]); });
          window.__nsPerf = {
            snapshot: function () {
              var nav = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]) || null;
              var end = performance.now();
              var tbt = null;
              if (s.supported.longtask && s.fcp !== null) {
                tbt = 0;
                s.longtasks.forEach(function (t) { if (t[0] >= s.fcp && t[0] <= end) tbt += Math.max(0, t[1] - 50); });
              }
              return JSON.stringify({
                fcpMs: s.supported.paint ? s.fcp : null,
                lcpMs: s.supported['largest-contentful-paint'] ? s.lcp : null,
                lcpElement: s.lcpEl,
                cls: s.supported['layout-shift'] ? s.cls : null,
                tbtApproxMs: tbt,
                domContentLoadedMs: (nav && nav.domContentLoadedEventEnd > 0) ? nav.domContentLoadedEventEnd : null,
                loadMs: (nav && nav.loadEventEnd > 0) ? nav.loadEventEnd : null,
                domElements: document.getElementsByTagName('*').length,
                supported: s.supported,
                measuredAtMs: end
              });
            }
          };
        })();
    """.trimIndent()

    fun loadPage(
        appContext: Context,
        activityProvider: () -> Activity?,
        args: Map<String, Any?>,
        result: MethodChannel.Result
    ) {
        workerPool.execute {
            val payload = try {
                executeSync(appContext, activityProvider, args)
            } catch (error: Exception) {
                Log.e(TAG, "Page load failed", error)
                failure(args["targetUrl"] as? String ?: "", RendererSupport.sanitizeError(error.message ?: "Page load failed"))
            }
            mainHandler.post { result.success(payload) }
        }
    }

    private fun failure(targetUrl: String, message: String, extra: Map<String, Any?> = emptyMap()): Map<String, Any?> =
        mapOf("success" to false, "finalUrl" to RendererSupport.stripFragment(targetUrl), "httpStatus" to 0, "error" to message) + extra

    private class Fetched(
        val finalUrl: String,
        val statusCode: Int,
        val reasonPhrase: String,
        val mimeType: String,
        val charset: String,
        val headers: Map<String, String>,
        val decodedBody: ByteArray,
        val encodedBytes: Long,
        val ttfbAtNs: Long,
        val hops: List<Map<String, Any?>>
    )

    private fun executeSync(
        appContext: Context,
        activityProvider: () -> Activity?,
        args: Map<String, Any?>
    ): Map<String, Any?> {
        val targetUrl = (args["targetUrl"] as? String ?: "").trim()
        val routingSessionId = (args["routingSessionId"] as? String ?: "").trim()
        val authorizedHost = (args["authorizedHost"] as? String ?: "").trim().lowercase()
        val installedIps = (args["installedIps"] as? List<*>)?.mapNotNull { it?.toString()?.trim() }?.filter { it.isNotEmpty() } ?: emptyList()
        val timeoutMs = ((args["timeoutMs"] as? Number)?.toInt() ?: HARD_TIMEOUT_MS).coerceIn(5_000, HARD_TIMEOUT_MS)
        val maxRequests = ((args["maxRequests"] as? Number)?.toInt() ?: HARD_MAX_REQUESTS).coerceIn(1, HARD_MAX_REQUESTS)
        val maxBytes = ((args["maxBytes"] as? Number)?.toLong() ?: HARD_MAX_BYTES).coerceIn(64L * 1024L, HARD_MAX_BYTES)
        val captureFilmstrip = args["captureFilmstrip"] as? Boolean ?: true

        if (routingSessionId.isEmpty() || authorizedHost.isEmpty() || installedIps.isEmpty()) {
            return failure(targetUrl, "Page load authorization or installed IPs missing")
        }
        if (!NetShareVpnService.isTunnelRunning() || NetShareVpnService.activeRoutingSessionId() != routingSessionId) {
            return failure(targetUrl, "Authorized NetShare VpnService TUN route is not active")
        }
        val targetUri = try { URI(targetUrl) } catch (_: Exception) { null }
        if (targetUri == null || targetUri.scheme?.lowercase() != "https" || targetUri.host?.lowercase() != authorizedHost ||
            !targetUri.rawUserInfo.isNullOrEmpty() || (targetUri.port != -1 && targetUri.port != 443)) {
            return failure(targetUrl, "Target URL escaped the authorized HTTPS origin")
        }
        val pinnedIps = installedIps.mapNotNull { RendererSupport.parsePublicIpv4Bytes(it) }
        if (pinnedIps.isEmpty()) return failure(targetUrl, "No valid public IPv4 TUN route addresses are available")

        val navStartNs = AtomicLong(0L)
        fun sinceNavMs(ns: Long = System.nanoTime()): Long =
            if (navStartNs.get() == 0L) 0L else TimeUnit.NANOSECONDS.toMillis(ns - navStartNs.get()).coerceAtLeast(0L)

        val requests = CopyOnWriteArrayList<Map<String, Any?>>()
        val limitsHit = ConcurrentHashMap.newKeySet<String>()
        val requestCount = AtomicInteger(0)
        val encodedTotal = AtomicLong(0L)
        val inflight = AtomicInteger(0)
        val lastNetworkActivityNs = AtomicLong(System.nanoTime())
        val cancelled = AtomicBoolean(false)
        val mainStatus = AtomicInteger(0)
        val mainTtfbMs = AtomicLong(-1L)
        val mainError = AtomicReference<String?>(null)
        val finalUrlRef = AtomicReference(RendererSupport.stripFragment(targetUrl))
        val hostIpCache = ConcurrentHashMap<String, List<ByteArray>>()
        val hostRejections = ConcurrentHashMap<String, String>()

        fun record(url: String, method: String, extra: Map<String, Any?>) {
            if (requests.size >= HARD_MAX_REQUESTS + 50) return
            requests.add(mapOf("url" to RendererSupport.stripQueryValues(url).take(300), "method" to method, "fromCache" to false) + extra)
        }

        fun blocked(url: String, method: String, reason: String, status: Int = 403): WebResourceResponse {
            record(url, method, mapOf("blocked" to true, "reason" to reason, "startMs" to sinceNavMs()))
            return WebResourceResponse("text/plain", "utf-8", status, "Blocked", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
        }

        /** Public IPv4 addresses for a host; same-origin uses the backend-pinned list. */
        fun addressesFor(host: String): List<ByteArray>? {
            if (host == authorizedHost) return pinnedIps
            hostIpCache[host]?.let { return it }
            if (hostRejections.containsKey(host)) return null
            val all = try { InetAddress.getAllByName(host).toList() } catch (_: Exception) { emptyList() }
            val v4 = all.filter { it.address.size == 4 }
            if (v4.isEmpty()) { hostRejections[host] = "no IPv4 address"; return null }
            // Fail closed if ANY address is private/reserved (DNS rebinding style answers).
            val publicOnes = v4.mapNotNull { RendererSupport.publicIpv4Bytes(it) }
            if (publicOnes.size != v4.size) { hostRejections[host] = "private or reserved address"; return null }
            hostIpCache[host] = publicOnes
            return publicOnes
        }

        fun fetch(initial: URI, method: String, deadlineNs: Long, remainingBytes: Long): Fetched {
            var current = initial
            val hops = mutableListOf<Map<String, Any?>>()
            for (hop in 0..MAX_REDIRECTS) {
                val host = current.host?.lowercase() ?: throw SecurityException("Missing host")
                if (current.scheme?.lowercase() != "https") throw SecurityException("Only HTTPS is allowed")
                if (!current.rawUserInfo.isNullOrEmpty()) throw SecurityException("Credentials in URL are not allowed")
                val port = if (current.port == -1) 443 else current.port
                if (port != 443) throw SecurityException("Only port 443 is allowed")
                val ips = addressesFor(host) ?: throw SecurityException("Host rejected: ${hostRejections[host] ?: "not allowed"}")
                val viaTunnel = host == authorizedHost
                val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNs - System.nanoTime()).toInt()
                if (remainingMs < 500) throw IllegalStateException("Page load time budget exhausted")
                val timeout = remainingMs.coerceIn(500, 20_000)

                var raw: Socket? = null
                var lastErr: Exception? = null
                for (ip in ips) {
                    val s = Socket()
                    try {
                        // Cross-origin sockets leave via the physical network, never the tunnel.
                        if (!viaTunnel && !NetShareVpnService.protectSocket(s)) throw SecurityException("Could not bind direct socket")
                        s.soTimeout = timeout
                        s.connect(InetSocketAddress(InetAddress.getByAddress(host, ip), 443), timeout)
                        raw = s
                        break
                    } catch (e: Exception) {
                        lastErr = e
                        runCatching { s.close() }
                    }
                }
                val socket = raw ?: throw (lastErr ?: IllegalStateException("Connect failed"))
                val ssl = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(socket, host, 443, true) as SSLSocket
                try {
                    ssl.soTimeout = timeout
                    ssl.sslParameters = ssl.sslParameters.apply { serverNames = listOf(SNIHostName(host)) }
                    ssl.startHandshake()
                    if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.session)) {
                        throw SecurityException("TLS hostname verification failed for $host")
                    }
                    val path = (current.rawPath?.ifEmpty { "/" } ?: "/") + (current.rawQuery?.let { "?$it" } ?: "")
                    val req = "$method $path HTTP/1.1\r\nHost: $host\r\n" +
                        "User-Agent: Mozilla/5.0 (Linux; Android ${Build.VERSION.RELEASE}) AppleWebKit/537.36 (KHTML, like Gecko) Mobile NetSharePageLoad/1.0\r\n" +
                        "Accept: */*\r\nAccept-Encoding: gzip, deflate\r\nConnection: close\r\n\r\n"
                    val reqBytes = req.toByteArray(StandardCharsets.US_ASCII)
                    if (!viaTunnel) NetShareVpnService.chargeDirectTraffic(reqBytes.size, true)
                    ssl.outputStream.write(reqBytes)
                    ssl.outputStream.flush()
                    val input = BufferedInputStream(ssl.inputStream, 16384)
                    val statusLine = RendererSupport.readAsciiLine(input) ?: throw EOFException("Empty HTTP status line")
                    val ttfbAtNs = System.nanoTime()
                    val parts = statusLine.split(" ", limit = 3)
                    val status = parts.getOrNull(1)?.toIntOrNull() ?: throw IllegalStateException("Malformed status line")
                    val headers = linkedMapOf<String, String>()
                    var headerBytes = statusLine.length + 2
                    while (true) {
                        val line = RendererSupport.readAsciiLine(input) ?: break
                        headerBytes += line.length + 2
                        if (line.isEmpty()) break
                        val colon = line.indexOf(':')
                        if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                    }
                    val location = headers["location"]
                    if (status in setOf(301, 302, 303, 307, 308) && location != null) {
                        if (!viaTunnel) NetShareVpnService.chargeDirectTraffic(headerBytes, false)
                        hops.add(mapOf("url" to RendererSupport.stripQueryValues(current.toString()).take(300), "statusCode" to status))
                        if (hop == MAX_REDIRECTS) throw IllegalStateException("Too many redirects")
                        current = current.resolve(location)
                        continue
                    }
                    val limit = remainingBytes.coerceAtMost(HARD_MAX_BYTES).toInt().coerceAtLeast(0)
                    val body = when {
                        method == "HEAD" || status == 204 || status == 304 -> ByteArray(0)
                        headers["transfer-encoding"]?.contains("chunked", true) == true -> RendererSupport.readChunkedBody(input, limit)
                        headers["content-length"]?.toLongOrNull() != null -> RendererSupport.readFixedBody(input, headers["content-length"]!!.toLong().coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), limit)
                        else -> RendererSupport.readToEofBounded(input, limit)
                    }
                    if (!viaTunnel) NetShareVpnService.chargeDirectTraffic(headerBytes + body.size, false)
                    val encoding = headers["content-encoding"]?.lowercase()?.trim() ?: ""
                    val decoded = when (encoding) {
                        "gzip" -> GZIPInputStream(ByteArrayInputStream(body)).use { it.readBytes() }
                        "deflate" -> InflaterInputStream(ByteArrayInputStream(body)).use { it.readBytes() }
                        else -> body
                    }
                    val rawType = headers["content-type"] ?: ""
                    return Fetched(
                        finalUrl = current.toString(),
                        statusCode = status,
                        reasonPhrase = parts.getOrNull(2)?.takeIf { it.isNotBlank() } ?: "OK",
                        mimeType = rawType.substringBefore(';').trim().lowercase(),
                        charset = Regex("""charset\s*=\s*["']?([^;"'\s]+)""", RegexOption.IGNORE_CASE).find(rawType)?.groupValues?.getOrNull(1) ?: "utf-8",
                        headers = headers,
                        decodedBody = decoded,
                        encodedBytes = body.size.toLong(),
                        ttfbAtNs = ttfbAtNs,
                        hops = hops
                    )
                } finally {
                    runCatching { ssl.close() }
                    runCatching { socket.close() }
                }
            }
            throw IllegalStateException("Redirect limit exceeded")
        }

        fun handleRequest(rawUrl: String, method: String, isMainFrame: Boolean): WebResourceResponse {
            val upper = method.uppercase()
            if (cancelled.get() || !NetShareVpnService.isTunnelRunning() || NetShareVpnService.activeRoutingSessionId() != routingSessionId) {
                return blocked(rawUrl, upper, "route inactive or load cancelled")
            }
            if (upper != "GET" && upper != "HEAD") return blocked(rawUrl, upper, "method $upper not allowed", 405)
            val uri = try { URI(rawUrl) } catch (_: Exception) { null } ?: return blocked(rawUrl, upper, "malformed URL")
            if (uri.scheme?.lowercase() != "https") return blocked(rawUrl, upper, "non-HTTPS scheme")
            if (RendererSupport.hasCredentialLikeQuery(uri.rawQuery)) return blocked(rawUrl, upper, "credential-like query parameter")
            if (requestCount.incrementAndGet() > maxRequests) {
                limitsHit.add("maxRequests")
                return blocked(rawUrl, upper, "request limit ($maxRequests) reached")
            }
            if (encodedTotal.get() >= maxBytes) {
                limitsHit.add("maxBytes")
                return blocked(rawUrl, upper, "byte limit reached")
            }
            inflight.incrementAndGet()
            lastNetworkActivityNs.set(System.nanoTime())
            val startNs = System.nanoTime()
            try {
                val deadlineNs = navStartNs.get().let { if (it == 0L) System.nanoTime() else it } + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
                val res = fetch(uri, upper, deadlineNs, maxBytes - encodedTotal.get())
                val total = encodedTotal.addAndGet(res.encodedBytes)
                if (total > maxBytes) {
                    limitsHit.add("maxBytes")
                    cancelled.set(true)
                }
                val endNs = System.nanoTime()
                for (h in res.hops) record(h["url"] as String, upper, mapOf("statusCode" to h["statusCode"], "resourceType" to "redirect", "blocked" to false, "startMs" to sinceNavMs(startNs), "viaTunnel" to (uri.host?.lowercase() == authorizedHost)))
                record(res.finalUrl, upper, mapOf(
                    "statusCode" to res.statusCode,
                    "resourceType" to resourceTypeOf(res.mimeType, res.finalUrl, isMainFrame),
                    "mimeType" to res.mimeType.take(100),
                    "startMs" to sinceNavMs(startNs),
                    "ttfbMs" to sinceNavMs(res.ttfbAtNs),
                    "endMs" to sinceNavMs(endNs),
                    "encodedBytes" to res.encodedBytes,
                    "contentEncoding" to (res.headers["content-encoding"]?.take(40)),
                    "cacheControl" to (res.headers["cache-control"]?.take(200)),
                    "blocked" to false,
                    "viaTunnel" to (URI(res.finalUrl).host?.lowercase() == authorizedHost)
                ))
                if (isMainFrame) {
                    mainStatus.set(res.statusCode)
                    mainTtfbMs.set(TimeUnit.NANOSECONDS.toMillis(res.ttfbAtNs - startNs))
                    finalUrlRef.set(RendererSupport.stripFragment(res.finalUrl))
                }
                val headers = res.headers.filterKeys { it !in setOf("content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie") }
                val status = if (res.statusCode in 100..599) res.statusCode else 502
                return WebResourceResponse(res.mimeType.ifEmpty { "application/octet-stream" }, res.charset, status, res.reasonPhrase, headers, ByteArrayInputStream(res.decodedBody))
            } catch (e: Exception) {
                val msg = RendererSupport.sanitizeError(e.message ?: "fetch failed")
                if (msg.contains("allowance", true) || msg.contains("Traffic policy", true)) limitsHit.add("trafficBudget")
                if (isMainFrame) mainError.set(msg)
                record(rawUrl, upper, mapOf("blocked" to (e is SecurityException), "reason" to msg.take(200), "statusCode" to 0, "startMs" to sinceNavMs(startNs), "endMs" to sinceNavMs()))
                return WebResourceResponse("text/plain", "utf-8", 502, "Upstream Error", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            } finally {
                inflight.decrementAndGet()
                lastNetworkActivityNs.set(System.nanoTime())
            }
        }

        // ── WebView lifecycle (main thread) ─────────────────────────────────────
        var webView: WebView? = null
        var wrapper: FrameLayout? = null
        var root: ViewGroup? = null
        val injectionMethod = AtomicReference("none")
        val pageFinishedAtMs = AtomicLong(-1L)
        val frames = CopyOnWriteArrayList<Map<String, Any?>>()
        val viewportRef = AtomicReference<Map<String, Any?>>(emptyMap())
        val setupLatch = CountDownLatch(1)

        fun captureFrame() {
            val wv = webView ?: return
            if (frames.size >= MAX_FRAMES || pageFinishedAtMs.get() >= 0 || cancelled.get()) return
            runCatching {
                val w = wv.width.coerceAtLeast(1)
                val h = wv.height.coerceAtLeast(1)
                val scale = FRAME_WIDTH_PX.toFloat() / w.toFloat()
                val bmp = Bitmap.createBitmap(FRAME_WIDTH_PX, (h * scale).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                val canvas = Canvas(bmp)
                canvas.drawColor(android.graphics.Color.WHITE)
                canvas.scale(scale, scale)
                wv.draw(canvas)
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 70, out)
                bmp.recycle()
                val bytes = out.toByteArray()
                frames.add(mapOf("bytes" to bytes, "sha256" to RendererSupport.sha256Hex(bytes), "contentType" to "image/jpeg", "timingMs" to sinceNavMs()))
            }
            if (frames.size < MAX_FRAMES && pageFinishedAtMs.get() < 0) mainHandler.postDelayed({ captureFrame() }, FRAME_INTERVAL_MS)
        }

        mainHandler.post {
            try {
                if (!slowDrawEnabled) { runCatching { WebView.enableSlowWholeDocumentDraw() }; slowDrawEnabled = true }
                RendererSupport.ensureServiceWorkersBlocked()
                val activity = activityProvider()
                val ctx: Context = activity ?: appContext
                val metrics = ctx.resources.displayMetrics
                val widthPx = metrics.widthPixels.coerceIn(320, 1440)
                val heightPx = metrics.heightPixels.coerceIn(480, 3200)
                viewportRef.set(mapOf(
                    "widthCssPx" to (widthPx / metrics.density).toInt(),
                    "heightCssPx" to (heightPx / metrics.density).toInt(),
                    "devicePixelRatio" to metrics.density.toDouble()
                ))

                // Cold load: clear any state left by previous runs.
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().flush()
                WebStorage.getInstance().deleteAllData()

                val wv = WebView(ctx)
                webView = wv
                wv.clearCache(true)
                CookieManager.getInstance().setAcceptCookie(true)
                CookieManager.getInstance().setAcceptThirdPartyCookies(wv, false)
                wv.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    allowFileAccess = false
                    allowContentAccess = false
                    disableLegacyFileUrlAccess(this)
                    setGeolocationEnabled(false)
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    mediaPlaybackRequiresUserGesture = true
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    loadsImagesAutomatically = true
                    useWideViewPort = true
                    loadWithOverviewMode = true
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) safeBrowsingEnabled = true
                }
                wv.setDownloadListener { _, _, _, _, _ -> }
                wv.setLayerType(View.LAYER_TYPE_SOFTWARE, null)

                if (activity != null) {
                    val decor = activity.window?.decorView as? ViewGroup
                    if (decor != null) {
                        val container = FrameLayout(activity).apply {
                            alpha = 0f
                            translationX = -20000f
                            layoutParams = ViewGroup.LayoutParams(widthPx, heightPx)
                            isClickable = false
                            isFocusable = false
                        }
                        container.addView(wv, FrameLayout.LayoutParams(widthPx, heightPx))
                        decor.addView(container)
                        wrapper = container
                        root = decor
                    }
                }
                wv.measure(View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY))
                wv.layout(0, 0, widthPx, heightPx)

                if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                    WebViewCompat.addDocumentStartJavaScript(wv, METRICS_JS, setOf("*"))
                    injectionMethod.set("document_start")
                }

                wv.webChromeClient = object : WebChromeClient() {
                    override fun onPermissionRequest(request: PermissionRequest?) { request?.deny() }
                    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) { callback?.invoke(origin, false, false) }
                    override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
                    override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean { result?.cancel(); return true }
                    override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean { result?.cancel(); return true }
                    override fun onJsPrompt(view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult?): Boolean { result?.cancel(); return true }
                }
                wv.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean =
                        // Only the initial navigation is allowed; anything else (links, JS redirects) is blocked.
                        request?.isForMainFrame == true && pageFinishedAtMs.get() >= 0

                    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                        val url = request?.url?.toString() ?: return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                        return handleRequest(url, request.method ?: "GET", request.isForMainFrame)
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                        if (injectionMethod.get() == "none" && view != null) {
                            view.evaluateJavascript(METRICS_JS, null)
                            injectionMethod.set("page_started")
                        }
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        if (url.isNullOrBlank() || url == "about:blank") return
                        pageFinishedAtMs.compareAndSet(-1L, sinceNavMs())
                    }
                }

                navStartNs.set(System.nanoTime())
                wv.loadUrl(targetUrl)
                if (captureFilmstrip) mainHandler.postDelayed({ captureFrame() }, FRAME_INTERVAL_MS)
            } catch (e: Exception) {
                Log.e(TAG, "WebView setup error", e)
                mainError.set(RendererSupport.sanitizeError(e.message ?: "WebView setup failed"))
                cancelled.set(true)
            } finally {
                setupLatch.countDown()
            }
        }

        setupLatch.await(5, TimeUnit.SECONDS)

        // Wait for onPageFinished + 2 s of network quiet, bounded by the hard timeout.
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
        var timedOut = true
        while (System.nanoTime() < deadline && !cancelled.get()) {
            val quietMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - lastNetworkActivityNs.get())
            if (pageFinishedAtMs.get() >= 0 && inflight.get() == 0 && quietMs >= QUIET_WINDOW_MS) { timedOut = false; break }
            Thread.sleep(100)
        }
        if (timedOut && !cancelled.get()) limitsHit.add("timeout")
        cancelled.set(true) // stop accepting new requests while we read results

        // Metrics snapshot from the page.
        val metricsJson = AtomicReference<String?>(null)
        val readLatch = CountDownLatch(1)
        mainHandler.post {
            val wv = webView
            if (wv == null) { readLatch.countDown(); return@post }
            runCatching {
                wv.evaluateJavascript("(function(){ try { return window.__nsPerf ? window.__nsPerf.snapshot() : null; } catch (e) { return null; } })();") { v ->
                    metricsJson.set(RendererSupport.decodeEvaluateJavascriptString(v))
                    readLatch.countDown()
                }
            }.onFailure { readLatch.countDown() }
        }
        readLatch.await(3, TimeUnit.SECONDS)

        // Final viewport PNG.
        var finalPng: ByteArray? = null
        val shotLatch = CountDownLatch(1)
        mainHandler.post {
            try {
                val wv = webView
                if (wv != null) {
                    var w = wv.width.coerceAtLeast(1)
                    var h = wv.height.coerceAtLeast(1)
                    for (attempt in 0..2) {
                        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                        val canvas = Canvas(bmp)
                        canvas.drawColor(android.graphics.Color.WHITE)
                        if (attempt > 0) canvas.scale(w.toFloat() / wv.width, w.toFloat() / wv.width)
                        wv.draw(canvas)
                        val out = ByteArrayOutputStream()
                        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
                        bmp.recycle()
                        val bytes = out.toByteArray()
                        if (bytes.size <= MAX_FINAL_PNG_BYTES) { finalPng = bytes; break }
                        w = w * 7 / 10; h = h * 7 / 10
                    }
                }
            } catch (_: Exception) {
            } finally {
                shotLatch.countDown()
            }
        }
        shotLatch.await(5, TimeUnit.SECONDS)

        val device = deviceContext(appContext, viewportRef.get())
        cleanup(webView, wrapper, root)

        val status = mainStatus.get()
        val metrics: Map<String, Any?> = metricsJson.get()?.let {
            runCatching { RendererSupport.jsonObjectToMap(JSONObject(it)) }.getOrNull()
        } ?: emptyMap()
        val base = mapOf(
            "finalUrl" to finalUrlRef.get(),
            "httpStatus" to status,
            "injectionMethod" to injectionMethod.get(),
            "metrics" to (metrics + mapOf("ttfbMs" to mainTtfbMs.get().takeIf { it >= 0 })),
            "requests" to requests.toList().take(HARD_MAX_REQUESTS),
            "totalRequests" to requestCount.get().coerceAtMost(maxRequests),
            "totalBytes" to encodedTotal.get(),
            "limitsHit" to limitsHit.toList().sorted(),
            "pageFinishedMs" to pageFinishedAtMs.get().takeIf { it >= 0 },
            "device" to device,
            "finalPng" to finalPng,
            "finalPngSha256" to finalPng?.let { RendererSupport.sha256Hex(it) },
            "frames" to frames.toList()
        )
        val ok = mainError.get() == null && status in 200..399 && metricsJson.get() != null
        return base + mapOf(
            "success" to ok,
            "error" to when {
                mainError.get() != null -> mainError.get()
                status !in 200..399 -> "Main document returned HTTP $status"
                metricsJson.get() == null -> "Performance metrics could not be read from the page"
                else -> null
            }
        )
    }

    @Suppress("DEPRECATION")
    private fun disableLegacyFileUrlAccess(settings: WebSettings) {
        settings.allowFileAccessFromFileURLs = false
        settings.allowUniversalAccessFromFileURLs = false
    }

    private fun resourceTypeOf(mime: String, url: String, isMainFrame: Boolean): String {
        if (isMainFrame) return "document"
        val m = mime.lowercase()
        when {
            m.contains("javascript") || m.contains("ecmascript") -> return "script"
            m == "text/css" -> return "stylesheet"
            m.startsWith("image/") -> return "image"
            m.startsWith("font/") || m.contains("font") -> return "font"
            m.startsWith("video/") || m.startsWith("audio/") -> return "media"
            m == "text/html" -> return "document"
            m.contains("json") || m.contains("xml") -> return "xhr"
        }
        val path = url.substringBefore('?').substringBefore('#').lowercase()
        return when {
            path.endsWith(".js") || path.endsWith(".mjs") -> "script"
            path.endsWith(".css") -> "stylesheet"
            Regex("\\.(png|jpe?g|gif|webp|avif|svg|ico)$").containsMatchIn(path) -> "image"
            Regex("\\.(woff2?|ttf|otf|eot)$").containsMatchIn(path) -> "font"
            Regex("\\.(mp4|webm|mp3|m4a|ogg)$").containsMatchIn(path) -> "media"
            else -> "other"
        }
    }

    private fun deviceContext(ctx: Context, viewport: Map<String, Any?>): Map<String, Any?> {
        val totalRam = runCatching {
            val info = ActivityManager.MemoryInfo()
            (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
            info.totalMem
        }.getOrNull()
        val gb = totalRam?.let { it / (1024.0 * 1024.0 * 1024.0) }
        val ramClass = when {
            gb == null -> null
            gb <= 2.5 -> "<=2GB"
            gb <= 4.5 -> "2-4GB"
            gb <= 8.5 -> "4-8GB"
            else -> ">8GB"
        }
        val networkType = runCatching {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            @Suppress("DEPRECATION")
            val physical = cm.allNetworks.mapNotNull { cm.getNetworkCapabilities(it) }
                .filter { !it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }
            when {
                physical.any { it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) } -> "wifi"
                physical.any { it.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) } -> "cellular"
                physical.any { it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) } -> "ethernet"
                else -> null
            }
        }.getOrNull()
        return mapOf(
            "model" to "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(80),
            "androidVersion" to Build.VERSION.RELEASE,
            "sdkInt" to Build.VERSION.SDK_INT,
            "webViewVersion" to runCatching { WebViewCompat.getCurrentWebViewPackage(ctx)?.versionName }.getOrNull(),
            "cpuCores" to Runtime.getRuntime().availableProcessors(),
            "ramClass" to ramClass,
            "networkType" to networkType
        ) + viewport
    }

    private fun cleanup(webView: WebView?, wrapper: FrameLayout?, root: ViewGroup?) {
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                webView?.stopLoading()
                webView?.clearCache(true)
                if (wrapper != null && root != null) root.removeView(wrapper)
                webView?.removeAllViews()
                webView?.destroy()
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().setAcceptCookie(false)
                CookieManager.getInstance().flush()
                WebStorage.getInstance().deleteAllData()
            } catch (_: Exception) {
            } finally {
                latch.countDown()
            }
        }
        latch.await(2, TimeUnit.SECONDS)
    }
}
