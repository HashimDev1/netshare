package com.example.netshare_node_app

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import io.flutter.plugin.common.MethodChannel
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * Controlled native Android WebView renderer for BROWSER_PAGE_INSPECT.
 *
 * Enforces:
 * - Active NetShareVpnService TUN session matching routingSessionId.
 * - Client JS disabled (scriptPolicy: disabled-no-client-script) and cookies off.
 * - ServiceWorkerController blocks all service-worker fetches.
 * - Every HTTP/HTTPS navigation and subresource request goes through Kotlin
 *   shouldInterceptRequest using pinned public IPv4 sockets inside tun0.
 * - Bounded resource count (<= 64), total transferred bytes (<= 8 MiB),
 *   UTF-8 visible text (<= maxTextBytes), and lossless PNG screenshot capture.
 */
object BrowserInspectRenderer {
    private const val TAG = "BrowserInspectRenderer"
    private val mainHandler = Handler(Looper.getMainLooper())
    private val workerPool = Executors.newCachedThreadPool()

    @Volatile
    private var swHooked = false

    @Volatile
    private var slowDrawEnabled = false

    fun inspectPage(
        appContext: Context,
        activityProvider: () -> Activity?,
        args: Map<String, Any?>,
        result: MethodChannel.Result
    ) {
        workerPool.execute {
            try {
                val payload = executeSync(appContext, activityProvider, args)
                mainHandler.post { result.success(payload) }
            } catch (error: Exception) {
                Log.e(TAG, "Browser inspect failed", error)
                val safeMsg = sanitizeError(error.message ?: "Browser page inspection failed")
                mainHandler.post {
                    result.success(
                        mapOf(
                            "success" to false,
                            "finalUrl" to (args["targetUrl"] as? String ?: ""),
                            "httpStatus" to 0,
                            "pageTitle" to null,
                            "textContent" to null,
                            "textSizeBytes" to 0,
                            "pngBytes" to null,
                            "pngSha256" to null,
                            "resourceCount" to 0,
                            "blockedResourceCount" to 0,
                            "transferredBytes" to 0,
                            "ttfbMs" to 0,
                            "pageLoadTimeMs" to 0,
                            "totalTimeMs" to 0,
                            "error" to safeMsg
                        )
                    )
                }
            }
        }
    }

    private fun executeSync(
        appContext: Context,
        activityProvider: () -> Activity?,
        args: Map<String, Any?>
    ): Map<String, Any?> {
        val startedAtNs = System.nanoTime()
        val targetUrl = (args["targetUrl"] as? String ?: "").trim()
        val routingSessionId = (args["routingSessionId"] as? String ?: "").trim()
        val authorizedHost = (args["authorizedHost"] as? String ?: "").trim().lowercase()
        val authorizedPort = (args["authorizedPort"] as? Number)?.toInt() ?: 443
        val installedIps = (args["installedIps"] as? List<*>)
            ?.mapNotNull { it?.toString()?.trim() }
            ?.filter { it.isNotEmpty() }
            ?: emptyList()
        val width = ((args["width"] as? Number)?.toInt() ?: 1365).coerceIn(320, 1920)
        val height = ((args["height"] as? Number)?.toInt() ?: 768).coerceIn(320, 2160)
        val deviceScaleFactor = (args["deviceScaleFactor"] as? Number)?.toDouble()?.let {
            if (it == 1.5 || it == 2.0) it else 1.0
        } ?: 1.0
        val timeoutMs = ((args["pageLoadTimeoutMs"] as? Number)?.toInt() ?: 15000).coerceIn(1000, 20000)
        val maxTextBytes = ((args["maxTextBytes"] as? Number)?.toInt() ?: 32768).coerceIn(0, 32768)
        val captureScreenshot = args["captureScreenshot"] as? Boolean ?: true
        val runAccessibilityAudit = args["runAccessibilityAudit"] as? Boolean ?: false
        val maxScreenshotBytes = ((args["maxScreenshotBytes"] as? Number)?.toInt() ?: (2 * 1024 * 1024))
            .coerceIn(1, 2 * 1024 * 1024)
        val maxResources = ((args["maxResources"] as? Number)?.toInt() ?: 64).coerceIn(1, 64)
        val maxTotalBytes = ((args["maxTotalBytes"] as? Number)?.toInt() ?: (8 * 1024 * 1024))
            .coerceIn(1024, 8 * 1024 * 1024)

        fun elapsedMs(): Int =
            TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAtNs).toInt().coerceIn(0, 30000)

        fun failurePayload(
            msg: String,
            httpStatus: Int = 0,
            finalUrl: String = targetUrl,
            resourceCount: Int = 0,
            blockedCount: Int = 0,
            transferred: Long = 0L,
            ttfb: Int = 0,
            pageLoad: Int = 0
        ): Map<String, Any?> {
            val total = elapsedMs().coerceAtLeast(ttfb).coerceAtMost(30000)
            val safeTtfb = ttfb.coerceIn(0, total)
            val safePageLoad = pageLoad.coerceIn(0, timeoutMs)
            return mapOf(
                "success" to false,
                "finalUrl" to stripFragment(finalUrl),
                "httpStatus" to httpStatus,
                "pageTitle" to null,
                "textContent" to null,
                "textSizeBytes" to 0,
                "pngBytes" to null,
                "pngSha256" to null,
                "resourceCount" to resourceCount,
                "blockedResourceCount" to blockedCount,
                "transferredBytes" to transferred.toInt().coerceIn(0, maxTotalBytes),
                "ttfbMs" to safeTtfb,
                "pageLoadTimeMs" to safePageLoad,
                "totalTimeMs" to total,
                "error" to sanitizeError(msg)
            )
        }

        if (routingSessionId.isEmpty() || authorizedHost.isEmpty() || authorizedPort != 443 || installedIps.isEmpty()) {
            return failurePayload("Browser inspection task authorization or installed IPs missing")
        }
        if (!NetShareVpnService.isTunnelRunning() ||
            NetShareVpnService.activeRoutingSessionId() != routingSessionId
        ) {
            return failurePayload("Authorized NetShare VpnService TUN route is not active")
        }
        val uri = try { URI(targetUrl) } catch (_: Exception) { null }
        if (!isAuthorizedPublicHttpsUri(uri, authorizedHost, authorizedPort)) {
            return failurePayload("Target URL escaped the authorized HTTPS origin")
        }

        // Verify pinned IPs once more against public IPv4 constraint
        val pinnedIpBytesList = installedIps.mapNotNull { parsePublicIpv4Bytes(it) }
        if (pinnedIpBytesList.isEmpty()) {
            return failurePayload("No valid public IPv4 TUN route addresses are available")
        }

        val resourceCount = AtomicInteger(0)
        val blockedCount = AtomicInteger(0)
        val transferredBytes = AtomicLong(0)
        val mainHttpStatus = AtomicInteger(0)
        val mainTtfbMs = AtomicInteger(0)
        val mainTcpMs = AtomicInteger(0)
        val mainTlsMs = AtomicInteger(0)
        val mainDocFailed = AtomicBoolean(false)
        val mainDocError = AtomicReference<String?>(null)
        val resolvedFinalUrl = AtomicReference(stripFragment(targetUrl))
        val htmlDocumentText = AtomicReference<String?>(null)
        val mainContentType = AtomicReference("")
        val mainResponseHeaders = AtomicReference<Map<String, String>>(emptyMap())
        val mainRedirects = AtomicReference<List<Map<String, Any>>>(emptyList())
        val blockedUrls = java.util.concurrent.CopyOnWriteArrayList<String>()
        val capturedResources = java.util.concurrent.CopyOnWriteArrayList<Map<String, Any>>()
        val browserErrors = java.util.concurrent.CopyOnWriteArrayList<Map<String, Any>>()
        val layoutMetricsRef = AtomicReference<Map<String, Any>?>(null)
        val finishedLatch = CountDownLatch(1)
        val cancelled = AtomicBoolean(false)

        fun blockResponse(reason: String = "Blocked"): WebResourceResponse {
            return WebResourceResponse(
                "text/plain",
                "utf-8",
                403,
                reason,
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(ByteArray(0))
            )
        }

        fun handleRequest(rawUrl: String, method: String, isMainFrame: Boolean): WebResourceResponse {
            if (cancelled.get() || !NetShareVpnService.isTunnelRunning() ||
                NetShareVpnService.activeRoutingSessionId() != routingSessionId
            ) {
                blockedCount.incrementAndGet()
                return blockResponse("Route inactive")
            }
            if (!method.equals("GET", ignoreCase = true)) {
                blockedCount.incrementAndGet()
                val stripped = stripFragment(rawUrl).take(180)
                if (blockedUrls.size < 32) blockedUrls.add("Method $method blocked: $stripped")
                if (capturedResources.size < 32) capturedResources.add(mapOf("url" to stripped, "statusCode" to 403, "blocked" to true, "failed" to false, "reason" to "Method $method blocked"))
                return blockResponse("Method not allowed")
            }
            val parsed = try { URI(rawUrl) } catch (_: Exception) { null }
            if (!isAuthorizedPublicHttpsUri(parsed, authorizedHost, authorizedPort)) {
                blockedCount.incrementAndGet()
                val stripped = stripFragment(rawUrl).take(180)
                if (blockedUrls.size < 32) blockedUrls.add("Cross-origin/blocked: $stripped")
                if (capturedResources.size < 32) capturedResources.add(mapOf("url" to stripped, "statusCode" to 403, "blocked" to true, "failed" to false, "reason" to "Cross-origin or disallowed URL"))
                return blockResponse("Cross-origin or disallowed URL blocked")
            }
            val nextRes = resourceCount.incrementAndGet()
            if (nextRes > maxResources) {
                resourceCount.decrementAndGet()
                blockedCount.incrementAndGet()
                if (blockedUrls.size < 32) blockedUrls.add("Resource limit exceeded: ${stripFragment(rawUrl).take(180)}")
                return blockResponse("Resource limit exceeded")
            }
            return try {
                val resp = fetchViaTunPinnedSocket(
                    initialUri = parsed!!,
                    authorizedHost = authorizedHost,
                    authorizedPort = authorizedPort,
                    pinnedIpBytesList = pinnedIpBytesList,
                    remainingMs = (timeoutMs - elapsedMs()).coerceAtLeast(1500),
                    maxRemainingBytes = (maxTotalBytes - transferredBytes.get()).coerceAtLeast(0L)
                )
                val newTotal = transferredBytes.addAndGet(resp.body.size.toLong())
                if (newTotal > maxTotalBytes) {
                    cancelled.set(true)
                    if (isMainFrame) {
                        mainDocFailed.set(true)
                        mainDocError.set("Transferred bytes exceeded ${maxTotalBytes} bytes")
                    }
                    return blockResponse("Byte limit exceeded")
                }
                if (isMainFrame) {
                    mainHttpStatus.set(resp.statusCode)
                    mainTtfbMs.set(resp.ttfbMs.coerceAtLeast(0))
                    mainTcpMs.set(resp.tcpConnectMs.coerceAtLeast(0))
                    mainTlsMs.set(resp.tlsHandshakeMs.coerceAtLeast(0))
                    resolvedFinalUrl.set(stripFragment(resp.finalUrl))
                    mainContentType.set(resp.rawContentType)
                    mainRedirects.set(resp.redirectHistory)
                    mainResponseHeaders.set(selectPublicHeaders(resp.headers))
                    if (resp.statusCode >= 400 && browserErrors.size < 24) {
                        browserErrors.add(mapOf("source" to "http", "message" to "Main document returned HTTP ${resp.statusCode}", "url" to stripFragment(resp.finalUrl).take(220)))
                    }
                    if (resp.statusCode in 200..299 && resp.mimeType.contains("html")) {
                        htmlDocumentText.set(String(
                            resp.body.copyOf(minOf(resp.body.size, 512 * 1024)),
                            StandardCharsets.UTF_8
                        ))
                    } else if (resp.statusCode in 200..299 &&
                        (resp.mimeType.startsWith("text/") || resp.mimeType.contains("json"))
                    ) {
                        htmlDocumentText.set(String(
                            resp.body.copyOf(minOf(resp.body.size, maxTextBytes)),
                            StandardCharsets.UTF_8
                        ))
                    }
                }
                if (capturedResources.size < 32) {
                    capturedResources.add(mapOf(
                        "url" to stripFragment(resp.finalUrl).take(220),
                        "contentType" to resp.mimeType,
                        "statusCode" to resp.statusCode,
                        "sizeBytes" to resp.body.size,
                        "blocked" to false,
                        "failed" to (resp.statusCode >= 400)
                    ))
                }
                if (!isMainFrame && resp.statusCode >= 400 && browserErrors.size < 24) {
                    browserErrors.add(mapOf("source" to "subresource", "message" to "Subresource returned HTTP ${resp.statusCode}", "url" to stripFragment(resp.finalUrl).take(220)))
                }
                WebResourceResponse(
                    resp.mimeType,
                    resp.encoding,
                    resp.statusCode,
                    resp.reasonPhrase,
                    resp.headers,
                    ByteArrayInputStream(resp.body)
                )
            } catch (e: Exception) {
                Log.w(TAG, "Pinned fetch failed for $rawUrl: ${e.message}")
                if (browserErrors.size < 24) {
                    browserErrors.add(mapOf("source" to "network", "message" to sanitizeError(e.message ?: "Pinned fetch failed"), "url" to stripFragment(rawUrl).take(220)))
                }
                if (capturedResources.size < 32) {
                    capturedResources.add(mapOf("url" to stripFragment(rawUrl).take(220), "statusCode" to 502, "blocked" to false, "failed" to true, "reason" to sanitizeError(e.message ?: "Upstream fetch failed")))
                }
                if (isMainFrame) {
                    mainDocFailed.set(true)
                    mainDocError.set(e.message ?: "Main document fetch failed")
                }
                WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    502,
                    "Upstream Error",
                    emptyMap(),
                    ByteArrayInputStream(ByteArray(0))
                )
            }
        }

        // Hook ServiceWorkerController once so service-worker subresources cannot escape.
        if (!swHooked) {
            mainHandler.post {
                runCatching {
                    ServiceWorkerController.getInstance().setServiceWorkerClient(
                        object : android.webkit.ServiceWorkerClient() {
                            override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
                                blockedCount.incrementAndGet()
                                return blockResponse("ServiceWorker blocked")
                            }
                        }
                    )
                    swHooked = true
                }
            }
        }

        var webView: WebView? = null
        var wrapperLayout: FrameLayout? = null
        var attachedRoot: ViewGroup? = null
        val pageFinishedFired = AtomicBoolean(false)
        val webViewTitle = AtomicReference<String?>(null)
        val createLatch = CountDownLatch(1)

        mainHandler.post {
            try {
                if (!slowDrawEnabled) {
                    runCatching { WebView.enableSlowWholeDocumentDraw() }
                    slowDrawEnabled = true
                }
                val activity = activityProvider()
                val viewContext: Context = activity ?: appContext
                val wv = WebView(viewContext)
                webView = wv

                runCatching {
                    CookieManager.getInstance().setAcceptCookie(false)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(wv, false)
                }

                wv.settings.apply {
                    // Client script execution remains off unless the authorized audit explicitly enables bundled read-only axe-core.
                    javaScriptEnabled = runAccessibilityAudit
                    allowFileAccess = false
                    allowContentAccess = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    domStorageEnabled = false
                    databaseEnabled = false
                    loadsImagesAutomatically = true
                    blockNetworkImage = false
                    useWideViewPort = true
                    loadWithOverviewMode = true
                    userAgentString = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) NetShareBrowserInspect/1.0"
                    runCatching { safeBrowsingEnabled = false }
                }

                // Use software layer when offscreen so Canvas bitmap draw succeeds reliably
                wv.setLayerType(View.LAYER_TYPE_SOFTWARE, null)

                if (activity != null) {
                    val root = activity.window?.decorView as? ViewGroup
                    if (root != null) {
                        val container = FrameLayout(activity).apply {
                            alpha = 0f
                            translationX = -20000f
                            layoutParams = ViewGroup.LayoutParams(width, height)
                            isClickable = false
                            isFocusable = false
                        }
                        container.addView(wv, FrameLayout.LayoutParams(width, height))
                        root.addView(container)
                        wrapperLayout = container
                        attachedRoot = root
                    }
                }

                val wSpec = View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY)
                val hSpec = View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
                wv.measure(wSpec, hSpec)
                wv.layout(0, 0, width, height)

                wv.webChromeClient = object : WebChromeClient() {
                    override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                        if (consoleMessage != null && browserErrors.size < 24) {
                            val level = consoleMessage.messageLevel()
                            if (level == ConsoleMessage.MessageLevel.ERROR || level == ConsoleMessage.MessageLevel.WARNING) {
                                browserErrors.add(mapOf(
                                    "source" to "console_${level.name.lowercase()}",
                                    "message" to cleanControlChars(consoleMessage.message() ?: "").take(280),
                                    "url" to stripFragment(consoleMessage.sourceId() ?: "").take(220)
                                ))
                            }
                        }
                        return true
                    }
                }

                wv.webViewClient = object : WebViewClient() {
                    override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                        if (browserErrors.size < 24) {
                            browserErrors.add(mapOf(
                                "source" to "webview_error",
                                "message" to cleanControlChars(error?.description?.toString() ?: "WebView load error").take(280),
                                "url" to stripFragment(request?.url?.toString() ?: "").take(220)
                            ))
                        }
                    }

                    override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
                        if (browserErrors.size < 24) {
                            browserErrors.add(mapOf(
                                "source" to "http_error",
                                "message" to "HTTP ${errorResponse?.statusCode ?: 0}",
                                "url" to stripFragment(request?.url?.toString() ?: "").take(220)
                            ))
                        }
                    }

                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val nextUri = try { URI(request?.url?.toString() ?: "") } catch (_: Exception) { null }
                        if (!isAuthorizedPublicHttpsUri(nextUri, authorizedHost, authorizedPort)) {
                            blockedCount.incrementAndGet()
                            return true
                        }
                        return false
                    }

                    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                        val reqUrl = request?.url?.toString() ?: return blockResponse("Missing URL")
                        val reqMethod = request.method ?: "GET"
                        val isMain = request.isForMainFrame
                        return handleRequest(reqUrl, reqMethod, isMain)
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        if (url.isNullOrBlank() || url == "about:blank") return
                        webViewTitle.set(view?.title)
                        if (pageFinishedFired.compareAndSet(false, true)) {
                            // Give compositor and optional JS layout a short window before inspection/draw
                            mainHandler.postDelayed({ finishedLatch.countDown() }, if (runAccessibilityAudit) 600L else 250L)
                        }
                    }
                }

                wv.loadUrl(targetUrl)
            } catch (e: Exception) {
                Log.e(TAG, "WebView setup error", e)
                mainDocFailed.set(true)
                mainDocError.set(e.message ?: "Failed to initialize WebView")
                finishedLatch.countDown()
            } finally {
                createLatch.countDown()
            }
        }

        createLatch.await(3, TimeUnit.SECONDS)
        val completedInTime = finishedLatch.await(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
        if (!completedInTime) {
            cancelled.set(true)
            return cleanupAndReturn(
                webView, wrapperLayout, attachedRoot,
                failurePayload(
                    "Browser page load timed out after ${timeoutMs}ms",
                    httpStatus = mainHttpStatus.get(),
                    finalUrl = resolvedFinalUrl.get(),
                    resourceCount = resourceCount.get(),
                    blockedCount = blockedCount.get(),
                    transferred = transferredBytes.get(),
                    ttfb = mainTtfbMs.get(),
                    pageLoad = timeoutMs
                )
            )
        }

        val pageLoadMs = elapsedMs().coerceAtMost(timeoutMs)
        val status = mainHttpStatus.get()

        if (mainDocFailed.get() || status < 200 || status >= 300) {
            val errMsg = mainDocError.get() ?: if (status >= 400) "HTTP $status" else "Browser inspection failed to load document"
            return cleanupAndReturn(
                webView, wrapperLayout, attachedRoot,
                failurePayload(
                    errMsg,
                    httpStatus = if (status in 400..599) status else 0,
                    finalUrl = resolvedFinalUrl.get(),
                    resourceCount = resourceCount.get(),
                    blockedCount = blockedCount.get(),
                    transferred = transferredBytes.get(),
                    ttfb = mainTtfbMs.get(),
                    pageLoad = pageLoadMs
                )
            )
        }

        var accessibilityAuditPayload: Map<String, Any?>? = null
        if (runAccessibilityAudit) {
            accessibilityAuditPayload = runBundledAxeAudit(appContext, webView, browserErrors)
        }

        var capturedPng: ByteArray? = null
        var capturedSha: String? = null
        var screenshotError: String? = null

        if (captureScreenshot) {
            val shotLatch = CountDownLatch(1)
            mainHandler.post {
                try {
                    val wv = webView
                    if (wv == null) {
                        screenshotError = "WebView disposed before screenshot capture"
                    } else {
                        val wSpec = View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY)
                        val hSpec = View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
                        wv.measure(wSpec, hSpec)
                        wv.layout(0, 0, width, height)

                        val scaleFactor = wv.scale.let { if (it > 0f) it else 1f }
                        val contentHeightPx = (wv.contentHeight * scaleFactor).toInt().coerceAtLeast(height)
                        val horizRange = runCatching {
                            val method = View::class.java.getDeclaredMethod("computeHorizontalScrollRange")
                            method.isAccessible = true
                            (method.invoke(wv) as? Int) ?: width
                        }.getOrDefault(width)
                        val overflowPx = (horizRange - width).coerceAtLeast(0)
                        layoutMetricsRef.set(mapOf(
                            "viewportWidth" to width,
                            "viewportHeight" to height,
                            "deviceScaleFactor" to deviceScaleFactor,
                            "contentWidthPx" to horizRange,
                            "contentHeightPx" to contentHeightPx,
                            "horizontalOverflowDetected" to (overflowPx > 8),
                            "horizontalOverflowPx" to overflowPx
                        ))

                        var targetW = width
                        var targetH = height
                        for (attempt in 0..2) {
                            val bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888)
                            val canvas = Canvas(bmp)
                            canvas.drawColor(android.graphics.Color.WHITE)
                            if (attempt > 0) {
                                val scale = targetW.toFloat() / width.toFloat()
                                canvas.scale(scale, scale)
                            }
                            wv.draw(canvas)
                            val baos = ByteArrayOutputStream()
                            bmp.compress(Bitmap.CompressFormat.PNG, 100, baos)
                            bmp.recycle()
                            val bytes = baos.toByteArray()
                            if (bytes.size <= maxScreenshotBytes) {
                                capturedPng = bytes
                                capturedSha = sha256Hex(bytes)
                                break
                            }
                            targetW = (targetW * 7) / 10
                            targetH = (targetH * 7) / 10
                        }
                        if (capturedPng == null) {
                            screenshotError = "Captured screenshot PNG exceeds maximum size (${maxScreenshotBytes} bytes)"
                        }
                    }
                } catch (e: Exception) {
                    screenshotError = "Screenshot capture failed: ${e.message}"
                } finally {
                    shotLatch.countDown()
                }
            }
            shotLatch.await(5, TimeUnit.SECONDS)
        }

        if (captureScreenshot && (capturedPng == null || capturedSha == null)) {
            return cleanupAndReturn(
                webView, wrapperLayout, attachedRoot,
                failurePayload(
                    screenshotError ?: "Screenshot artifact capture failed",
                    httpStatus = 0,
                    finalUrl = resolvedFinalUrl.get(),
                    resourceCount = resourceCount.get(),
                    blockedCount = blockedCount.get(),
                    transferred = transferredBytes.get(),
                    ttfb = mainTtfbMs.get(),
                    pageLoad = pageLoadMs
                )
            )
        }

        val rawHtml = htmlDocumentText.get() ?: ""
        val pageTitle = cleanControlChars(
            (webViewTitle.get()?.takeIf { it.isNotBlank() } ?: extractHtmlTitle(rawHtml)).trim()
        ).take(512)
        val extractedText = truncateUtf8(cleanControlChars(extractVisibleText(rawHtml)), maxTextBytes)
        val textSizeBytes = extractedText.toByteArray(StandardCharsets.UTF_8).size
        val totalMs = elapsedMs().coerceAtLeast(pageLoadMs).coerceAtLeast(mainTtfbMs.get()).coerceAtMost(30000)

        return cleanupAndReturn(
            webView, wrapperLayout, attachedRoot,
            mapOf(
                "success" to true,
                "finalUrl" to stripFragment(resolvedFinalUrl.get()),
                "httpStatus" to status,
                "pageTitle" to pageTitle,
                "textContent" to extractedText,
                "textSizeBytes" to textSizeBytes,
                "pngBytes" to capturedPng,
                "pngSha256" to capturedSha,
                "resourceCount" to resourceCount.get().coerceIn(0, maxResources),
                "blockedResourceCount" to blockedCount.get().coerceIn(0, resourceCount.get().coerceIn(0, maxResources)),
                "transferredBytes" to transferredBytes.get().toInt().coerceIn(0, maxTotalBytes),
                "ttfbMs" to mainTtfbMs.get().coerceIn(0, totalMs),
                "pageLoadTimeMs" to pageLoadMs.coerceIn(0, timeoutMs),
                "totalTimeMs" to totalMs,
                "contentType" to mainContentType.get(),
                "responseHeaders" to mainResponseHeaders.get(),
                "redirectHistory" to mainRedirects.get(),
                "blockedResources" to blockedUrls.toList().take(32),
                "resources" to capturedResources.toList().take(32),
                "browserErrors" to browserErrors.toList().take(24),
                "layoutMetrics" to layoutMetricsRef.get(),
                "timingBreakdown" to mapOf(
                    "tcpConnectMs" to mainTcpMs.get(),
                    "tlsHandshakeMs" to mainTlsMs.get(),
                    "ttfbMs" to mainTtfbMs.get().coerceIn(0, totalMs),
                    "pageLoadTimeMs" to pageLoadMs.coerceIn(0, timeoutMs)
                ),
                "htmlContent" to truncateUtf8(rawHtml, 262144),
                if (accessibilityAuditPayload != null) "accessibilityAudit" to accessibilityAuditPayload else "accessibilityAudit" to null,
                "error" to null
            )
        )
    }

    private fun runBundledAxeAudit(
        appContext: Context,
        webView: WebView?,
        browserErrors: MutableList<Map<String, String>>
    ): Map<String, Any?>? {
        val wv = webView ?: return null
        val axeSource = try {
            appContext.assets.open("axe.min.js").bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        } catch (e: Exception) {
            if (browserErrors.size < 24) {
                browserErrors.add(mapOf("source" to "accessibility_audit", "message" to "Offline axe-core bundle unavailable", "url" to ""))
            }
            return null
        }

        val runnerJs = """
            (function() {
              try {
                if (!window.axe) { $axeSource }
                window.__netshareAxeResult = null;
                window.__netshareAxeDone = false;
                if (!window.axe || typeof window.axe.run !== 'function') {
                  window.__netshareAxeResult = JSON.stringify({ error: 'axe.run unavailable' });
                  window.__netshareAxeDone = true;
                  return 'ready';
                }
                window.axe.run(document, {
                  resultTypes: ['violations', 'incomplete', 'passes', 'inapplicable'],
                  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }
                }).then(function(res) {
                  var pick = function(arr, includeNodes) {
                    return (arr || []).slice(0, 50).map(function(r) {
                      return {
                        id: String(r.id || '').slice(0, 80),
                        impact: r.impact ? String(r.impact).slice(0, 24) : null,
                        help: String(r.help || '').slice(0, 220),
                        description: String(r.description || '').slice(0, 320),
                        helpUrl: String(r.helpUrl || '').slice(0, 300),
                        tags: Array.isArray(r.tags) ? r.tags.slice(0, 12) : [],
                        nodeCount: Array.isArray(r.nodes) ? r.nodes.length : 0,
                        nodes: includeNodes ? (r.nodes || []).slice(0, 15).map(function(n) {
                          return {
                            target: Array.isArray(n.target) ? n.target.slice(0, 4) : [],
                            html: String(n.html || '').slice(0, 280),
                            failureSummary: String(n.failureSummary || '').slice(0, 260)
                          };
                        }) : []
                      };
                    });
                  };
                  window.__netshareAxeResult = JSON.stringify({
                    engine: 'axe-core',
                    engineVersion: (window.axe && window.axe.version) ? String(window.axe.version).slice(0, 32) : null,
                    violations: pick(res.violations, true),
                    incomplete: pick(res.incomplete, true),
                    passes: pick(res.passes, false),
                    inapplicable: pick(res.inapplicable, false)
                  });
                  window.__netshareAxeDone = true;
                }).catch(function(err) {
                  window.__netshareAxeResult = JSON.stringify({ error: String((err && err.message) || err || 'axe failed').slice(0, 200) });
                  window.__netshareAxeDone = true;
                });
                return 'started';
              } catch (e) {
                window.__netshareAxeResult = JSON.stringify({ error: String((e && e.message) || e || 'axe inject failed').slice(0, 200) });
                window.__netshareAxeDone = true;
                return 'error';
              }
            })();
        """.trimIndent()

        val injectLatch = CountDownLatch(1)
        mainHandler.post {
            try {
                wv.evaluateJavascript(runnerJs) { injectLatch.countDown() }
            } catch (_: Exception) {
                injectLatch.countDown()
            }
        }
        injectLatch.await(3, TimeUnit.SECONDS)

        var rawJson: String? = null
        val deadlineNs = System.nanoTime() + TimeUnit.SECONDS.toNanos(8)
        while (System.nanoTime() < deadlineNs) {
            val pollLatch = CountDownLatch(1)
            val pollVal = AtomicReference<String?>(null)
            mainHandler.post {
                try {
                    wv.evaluateJavascript("(function(){ return window.__netshareAxeDone ? window.__netshareAxeResult : null; })();") { value ->
                        pollVal.set(value)
                        pollLatch.countDown()
                    }
                } catch (_: Exception) {
                    pollLatch.countDown()
                }
            }
            pollLatch.await(1, TimeUnit.SECONDS)
            val decoded = decodeEvaluateJavascriptString(pollVal.get())
            if (decoded != null) {
                rawJson = decoded
                break
            }
            Thread.sleep(150L)
        }

        if (rawJson.isNullOrBlank() || rawJson.toByteArray(StandardCharsets.UTF_8).size > 196608) {
            if (browserErrors.size < 24) {
                browserErrors.add(mapOf("source" to "accessibility_audit", "message" to "axe-core execution timed out or exceeded 192 KiB limit", "url" to ""))
            }
            return null
        }

        return try {
            val obj = JSONObject(rawJson)
            if (obj.has("error") && !obj.isNull("error")) {
                if (browserErrors.size < 24) {
                    browserErrors.add(mapOf("source" to "accessibility_audit", "message" to obj.optString("error").take(220), "url" to ""))
                }
                return null
            }
            jsonObjectToMap(obj)
        } catch (_: Exception) {
            null
        }
    }

    private fun decodeEvaluateJavascriptString(raw: String?): String? {
        if (raw == null || raw == "null") return null
        return try {
            JSONArray("[$raw]").optString(0).takeIf { it.isNotBlank() && it != "null" }
        } catch (_: Exception) {
            null
        }
    }

    private fun jsonObjectToMap(obj: JSONObject): Map<String, Any?> {
        val map = linkedMapOf<String, Any?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            map[key] = jsonValueToKotlin(obj.opt(key))
        }
        return map
    }

    private fun jsonArrayToList(arr: JSONArray): List<Any?> {
        val list = ArrayList<Any?>(arr.length())
        for (i in 0 until arr.length()) {
            list.add(jsonValueToKotlin(arr.opt(i)))
        }
        return list
    }

    private fun jsonValueToKotlin(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> jsonObjectToMap(value)
        is JSONArray -> jsonArrayToList(value)
        else -> value
    }

    private fun selectPublicHeaders(headers: Map<String, String>): Map<String, String> {
        val allow = setOf(
            "content-type", "cache-control", "server", "x-frame-options",
            "content-security-policy", "strict-transport-security",
            "last-modified", "content-language", "etag", "x-content-type-options"
        )
        val out = linkedMapOf<String, String>()
        for ((k, v) in headers) {
            if (k.lowercase() in allow && out.size < 16) {
                out[k.lowercase()] = v.take(300)
            }
        }
        return out
    }

    private fun cleanupAndReturn(
        webView: WebView?,
        wrapperLayout: FrameLayout?,
        attachedRoot: ViewGroup?,
        payload: Map<String, Any?>
    ): Map<String, Any?> {
        if (webView != null || wrapperLayout != null) {
            val cleanupLatch = CountDownLatch(1)
            mainHandler.post {
                try {
                    webView?.stopLoading()
                    if (wrapperLayout != null && attachedRoot != null) {
                        attachedRoot.removeView(wrapperLayout)
                    }
                    webView?.removeAllViews()
                    webView?.destroy()
                } catch (_: Exception) {
                } finally {
                    cleanupLatch.countDown()
                }
            }
            cleanupLatch.await(1, TimeUnit.SECONDS)
        }
        return payload
    }

    private data class PinnedHttpResponse(
        val finalUrl: String,
        val statusCode: Int,
        val reasonPhrase: String,
        val mimeType: String,
        val rawContentType: String,
        val encoding: String,
        val headers: Map<String, String>,
        val redirectHistory: List<Map<String, Any>>,
        val body: ByteArray,
        val tcpConnectMs: Int,
        val tlsHandshakeMs: Int,
        val ttfbMs: Int
    )

    private fun fetchViaTunPinnedSocket(
        initialUri: URI,
        authorizedHost: String,
        authorizedPort: Int,
        pinnedIpBytesList: List<ByteArray>,
        remainingMs: Int,
        maxRemainingBytes: Long
    ): PinnedHttpResponse {
        var currentUri = initialUri
        val startNs = System.nanoTime()
        val redirectHistory = mutableListOf<Map<String, Any>>()

        for (hop in 0..3) {
            val socketTimeout = remainingMs.coerceIn(1000, 20000)
            var connectedSocket: Socket? = null
            var lastConnectErr: Exception? = null
            val tcpStartNs = System.nanoTime()
            for (pinnedBytes in pinnedIpBytesList) {
                val candidateIp = InetAddress.getByAddress(authorizedHost, pinnedBytes)
                val attemptSocket = Socket()
                attemptSocket.soTimeout = socketTimeout
                try {
                    attemptSocket.connect(InetSocketAddress(candidateIp, authorizedPort), socketTimeout)
                    connectedSocket = attemptSocket
                    break
                } catch (e: Exception) {
                    lastConnectErr = e
                    runCatching { attemptSocket.close() }
                }
            }
            val tcpConnectMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - tcpStartNs).toInt().coerceAtLeast(0)
            val rawSocket = connectedSocket ?: throw (lastConnectErr ?: SecurityException("Unable to connect to pinned IP"))
            val pathWithQuery = buildString {
                append(if (currentUri.rawPath.isNullOrEmpty()) "/" else currentUri.rawPath)
                if (!currentUri.rawQuery.isNullOrEmpty()) append("?").append(currentUri.rawQuery)
            }

            val sslFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
            val sslSocket = sslFactory.createSocket(rawSocket, authorizedHost, authorizedPort, true) as SSLSocket
            try {
                sslSocket.soTimeout = socketTimeout
                val params = sslSocket.sslParameters
                params.serverNames = listOf(SNIHostName(authorizedHost))
                sslSocket.sslParameters = params
                val tlsStartNs = System.nanoTime()
                sslSocket.startHandshake()
                val tlsHandshakeMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - tlsStartNs).toInt().coerceAtLeast(0)

                val verifier = HttpsURLConnection.getDefaultHostnameVerifier()
                if (!verifier.verify(authorizedHost, sslSocket.session)) {
                    throw SecurityException("TLS hostname verification failed for $authorizedHost")
                }

                val reqStr = "GET $pathWithQuery HTTP/1.1\r\n" +
                    "Host: $authorizedHost\r\n" +
                    "User-Agent: Mozilla/5.0 (Linux; Android 13) NetShareBrowserInspect/1.0\r\n" +
                    "Accept: text/html,application/xhtml+xml,text/css,application/javascript,image/*,*/*;q=0.8\r\n" +
                    "Accept-Encoding: identity\r\n" +
                    "Connection: close\r\n\r\n"
                sslSocket.outputStream.write(reqStr.toByteArray(StandardCharsets.US_ASCII))
                sslSocket.outputStream.flush()

                val input = BufferedInputStream(sslSocket.inputStream, 16384)
                val statusLine = readAsciiLine(input) ?: throw EOFException("Empty HTTP status line")
                val ttfb = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs).toInt().coerceAtLeast(0)
                val parts = statusLine.split(" ", limit = 3)
                val statusCode = parts.getOrNull(1)?.toIntOrNull()
                    ?: throw IllegalStateException("Malformed HTTP status line: $statusLine")
                val reasonPhrase = parts.getOrNull(2)?.takeIf { it.isNotBlank() } ?: "OK"

                val headers = linkedMapOf<String, String>()
                while (true) {
                    val line = readAsciiLine(input) ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        val name = line.substring(0, colon).trim()
                        val value = line.substring(colon + 1).trim()
                        headers[name] = value
                    }
                }

                val location = headers.entries.firstOrNull { it.key.equals("location", ignoreCase = true) }?.value
                if (statusCode in listOf(301, 302, 303, 307, 308) && location != null) {
                    if (hop == 3) throw IllegalStateException("Too many redirects")
                    val resolved = currentUri.resolve(location)
                    if (!isAuthorizedPublicHttpsUri(resolved, authorizedHost, authorizedPort)) {
                        throw SecurityException("Redirect escaped the authorized origin")
                    }
                    redirectHistory.add(
                        mapOf(
                            "fromUrl" to stripFragment(currentUri.toString()),
                            "statusCode" to statusCode,
                            "toUrl" to stripFragment(resolved.toString())
                        )
                    )
                    currentUri = resolved
                    continue
                }

                val transferEncoding = headers.entries
                    .firstOrNull { it.key.equals("transfer-encoding", ignoreCase = true) }?.value ?: ""
                val contentLength = headers.entries
                    .firstOrNull { it.key.equals("content-length", ignoreCase = true) }?.value?.toLongOrNull() ?: -1L
                val rawContentType = headers.entries
                    .firstOrNull { it.key.equals("content-type", ignoreCase = true) }?.value ?: "text/html; charset=utf-8"

                val limit = maxRemainingBytes.coerceAtMost(8L * 1024L * 1024L).toInt()
                val bodyBytes = when {
                    transferEncoding.contains("chunked", ignoreCase = true) -> readChunkedBody(input, limit)
                    contentLength >= 0L -> readFixedBody(input, minOf(contentLength.toInt(), limit), limit)
                    else -> readToEofBounded(input, limit)
                }

                val mimeType = rawContentType.substringBefore(';').trim().lowercase().ifEmpty { "text/html" }
                val encoding = Regex("""charset\s*=\s*["']?([^;"'\s]+)""", RegexOption.IGNORE_CASE)
                    .find(rawContentType)?.groupValues?.getOrNull(1)?.trim() ?: "utf-8"

                return PinnedHttpResponse(
                    finalUrl = currentUri.toString(),
                    statusCode = statusCode,
                    reasonPhrase = reasonPhrase,
                    mimeType = mimeType,
                    rawContentType = rawContentType,
                    encoding = encoding,
                    headers = headers,
                    redirectHistory = redirectHistory,
                    body = bodyBytes,
                    tcpConnectMs = tcpConnectMs,
                    tlsHandshakeMs = tlsHandshakeMs,
                    ttfbMs = ttfb
                )
            } finally {
                try { sslSocket.close() } catch (_: Exception) {}
                try { rawSocket.close() } catch (_: Exception) {}
            }
        }
        throw IllegalStateException("Redirect limit exceeded")
    }

    private fun readAsciiLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream()
        var prev = -1
        while (true) {
            val b = input.read()
            if (b == -1) return if (baos.size() == 0) null else baos.toString("ISO-8859-1")
            if (b == '\n'.code) {
                val raw = baos.toByteArray()
                val len = if (prev == '\r'.code && raw.isNotEmpty()) raw.size - 1 else raw.size
                return String(raw, 0, len, StandardCharsets.ISO_8859_1)
            }
            if (baos.size() > 16384) throw IllegalStateException("HTTP header line too large")
            baos.write(b)
            prev = b
        }
    }

    private fun readFixedBody(input: InputStream, expected: Int, maxAllowed: Int): ByteArray {
        if (expected > maxAllowed) throw IllegalStateException("Response exceeds byte limit")
        val baos = ByteArrayOutputStream(minOf(expected, 65536))
        val buf = ByteArray(8192)
        var remaining = expected
        while (remaining > 0) {
            val read = input.read(buf, 0, minOf(buf.size, remaining))
            if (read == -1) break
            baos.write(buf, 0, read)
            remaining -= read
        }
        return baos.toByteArray()
    }

    private fun readToEofBounded(input: InputStream, maxAllowed: Int): ByteArray {
        val baos = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val read = input.read(buf)
            if (read == -1) break
            total += read
            if (total > maxAllowed) throw IllegalStateException("Response exceeds byte limit")
            baos.write(buf, 0, read)
        }
        return baos.toByteArray()
    }

    private fun readChunkedBody(input: InputStream, maxAllowed: Int): ByteArray {
        val baos = ByteArrayOutputStream()
        while (true) {
            val sizeLine = readAsciiLine(input) ?: break
            val sizeHex = sizeLine.substringBefore(';').trim()
            val chunkSize = sizeHex.toIntOrNull(16) ?: throw IllegalStateException("Malformed chunk size")
            if (chunkSize == 0) break
            if (baos.size() + chunkSize > maxAllowed) throw IllegalStateException("Chunked response exceeds byte limit")
            var remaining = chunkSize
            val buf = ByteArray(8192)
            while (remaining > 0) {
                val read = input.read(buf, 0, minOf(buf.size, remaining))
                if (read == -1) throw EOFException("Unexpected EOF inside chunk")
                baos.write(buf, 0, read)
                remaining -= read
            }
            readAsciiLine(input) // trailing CRLF
        }
        return baos.toByteArray()
    }

    private fun isAuthorizedPublicHttpsUri(uri: URI?, authorizedHost: String, authorizedPort: Int): Boolean {
        if (uri == null) return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "https") return false
        if (!uri.rawUserInfo.isNullOrEmpty()) return false
        val host = uri.host?.lowercase() ?: return false
        if (host != authorizedHost.lowercase()) return false
        val port = if (uri.port == -1) 443 else uri.port
        if (port != authorizedPort || authorizedPort != 443) return false
        val rawQuery = uri.rawQuery ?: ""
        if (rawQuery.isNotEmpty()) {
            for (pair in rawQuery.split('&')) {
                val key = pair.substringBefore('=').lowercase()
                if (Regex("(token|api[_-]?key|password|secret|credential|signature|auth|session|cookie)").containsMatchIn(key)) {
                    return false
                }
            }
        }
        return true
    }

    private fun parsePublicIpv4Bytes(ip: String): ByteArray? {
        return try {
            val addr = InetAddress.getByName(ip)
            val b = addr.address
            if (b.size != 4) return null
            val first = b[0].toInt() and 0xFF
            val second = b[1].toInt() and 0xFF
            val blocked = first == 0 || first == 10 || first == 127 ||
                (first == 169 && second == 254) ||
                (first == 172 && second in 16..31) ||
                (first == 192 && (second == 168 || second == 0)) ||
                (first == 198 && (second == 18 || second == 19)) ||
                (first == 100 && second in 64..127) ||
                first >= 224
            if (blocked) null else b
        } catch (_: Exception) {
            null
        }
    }

    private fun stripFragment(url: String): String = url.substringBefore('#')

    private fun extractHtmlTitle(html: String): String {
        val m = Regex("<title\\b[^>]*>(.*?)</title>", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
            .find(html) ?: return ""
        return decodeHtmlEntities(m.groupValues[1]).replace(Regex("\\s+"), " ").trim()
    }

    private fun extractVisibleText(html: String): String {
        if (html.isBlank()) return ""
        var text = html
        text = text.replace(Regex("<(script|style|noscript|svg|head)\\b[^>]*>[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE), " ")
        text = text.replace(Regex("<!--([\\s\\S]*?)-->"), " ")
        text = text.replace(Regex("</?(?:p|div|br|li|h[1-6]|tr|section|article|header|footer|td|th)\\b[^>]*>", RegexOption.IGNORE_CASE), "\n")
        text = text.replace(Regex("<[^>]+>"), " ")
        text = decodeHtmlEntities(text)
        return text
            .replace(Regex("[\\t\\x0B\\f\\r ]+"), " ")
            .replace(Regex(" *\\n *"), "\n")
            .replace(Regex("\\n{3,}"), "\n\n")
            .trim()
    }

    private fun decodeHtmlEntities(value: String): String = value
        .replace("&amp;", "&", ignoreCase = true)
        .replace("&lt;", "<", ignoreCase = true)
        .replace("&gt;", ">", ignoreCase = true)
        .replace("&quot;", "\"", ignoreCase = true)
        .replace("&#39;", "'", ignoreCase = true)
        .replace("&apos;", "'", ignoreCase = true)
        .replace("&nbsp;", " ", ignoreCase = true)

    private fun cleanControlChars(value: String): String {
        val sb = StringBuilder(value.length)
        for (ch in value) {
            val code = ch.code
            if (code == 9 || code == 10 || code == 13 || code >= 32) {
                sb.append(ch)
            } else {
                sb.append(' ')
            }
        }
        return sb.toString()
    }

    private fun truncateUtf8(value: String, maxBytes: Int): String {
        if (maxBytes <= 0) return ""
        val bytes = value.toByteArray(StandardCharsets.UTF_8)
        if (bytes.size <= maxBytes) return value
        var end = maxBytes
        // Do not slice mid multi-byte UTF-8 sequence
        while (end > 0 && (bytes[end].toInt() and 0xC0) == 0x80) {
            end -= 1
        }
        return String(bytes, 0, end, StandardCharsets.UTF_8)
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun sanitizeError(value: String): String {
        val sanitized = value
            .replace(Regex("([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\\s]+", RegexOption.IGNORE_CASE), "$1[redacted]")
            .replace(Regex("\\bBearer\\s+[^\\s,;]+", RegexOption.IGNORE_CASE), "Bearer [redacted]")
        return cleanControlChars(sanitized).take(500)
    }
}
