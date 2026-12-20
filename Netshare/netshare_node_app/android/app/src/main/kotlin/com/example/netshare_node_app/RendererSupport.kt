package com.example.netshare_node_app

import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.net.InetAddress
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pure helpers shared by BrowserInspectRenderer and PerformancePageLoadRenderer.
 * Moved verbatim from BrowserInspectRenderer so both renderers apply the same
 * public-address, parsing and sanitising rules.
 */
object RendererSupport {
    private val serviceWorkersBlocked = AtomicBoolean(false)

    /** Blocks every service-worker fetch process-wide (idempotent; must run on the main thread). */
    fun ensureServiceWorkersBlocked() {
        if (serviceWorkersBlocked.get()) return
        runCatching {
            ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse =
                    WebResourceResponse("text/plain", "utf-8", 403, "ServiceWorker blocked",
                        mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
            })
            serviceWorkersBlocked.set(true)
        }
    }

    /** Public IPv4 bytes, or null for private/reserved/loopback/multicast/IPv6 or unparsable input. */
    fun parsePublicIpv4Bytes(ip: String): ByteArray? {
        return try {
            publicIpv4Bytes(InetAddress.getByName(ip))
        } catch (_: Exception) {
            null
        }
    }

    fun publicIpv4Bytes(addr: InetAddress): ByteArray? {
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
        return if (blocked) null else b
    }

    fun stripFragment(url: String): String = url.substringBefore('#')

    /** Keeps query keys but drops their values: https://a/b?x=1&y=2 -> https://a/b?x=&y= */
    fun stripQueryValues(url: String): String {
        val noFragment = stripFragment(url)
        val q = noFragment.indexOf('?')
        if (q < 0) return noFragment
        val keys = noFragment.substring(q + 1).split('&').filter { it.isNotEmpty() }
            .joinToString("&") { it.substringBefore('=') + "=" }
        return noFragment.substring(0, q) + "?" + keys
    }

    fun cleanControlChars(value: String): String {
        val sb = StringBuilder(value.length)
        for (ch in value) {
            val code = ch.code
            if (code == 9 || code == 10 || code == 13 || code >= 32) sb.append(ch) else sb.append(' ')
        }
        return sb.toString()
    }

    fun truncateUtf8(value: String, maxBytes: Int): String {
        if (maxBytes <= 0) return ""
        val bytes = value.toByteArray(StandardCharsets.UTF_8)
        if (bytes.size <= maxBytes) return value
        var end = maxBytes
        while (end > 0 && (bytes[end].toInt() and 0xC0) == 0x80) end -= 1
        return String(bytes, 0, end, StandardCharsets.UTF_8)
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    fun sanitizeError(value: String): String {
        val sanitized = value
            .replace(Regex("([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\\s]+", RegexOption.IGNORE_CASE), "$1[redacted]")
            .replace(Regex("\\bBearer\\s+[^\\s,;]+", RegexOption.IGNORE_CASE), "Bearer [redacted]")
        return cleanControlChars(sanitized).take(500)
    }

    /** True when any query key looks like a credential (token, api_key, password, ...). */
    fun hasCredentialLikeQuery(rawQuery: String?): Boolean {
        if (rawQuery.isNullOrEmpty()) return false
        return rawQuery.split('&').any { pair ->
            Regex("(token|api[_-]?key|password|secret|credential|signature|auth|session|cookie)")
                .containsMatchIn(pair.substringBefore('=').lowercase())
        }
    }

    fun readAsciiLine(input: InputStream): String? {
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

    fun readFixedBody(input: InputStream, expected: Int, maxAllowed: Int): ByteArray {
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

    fun readToEofBounded(input: InputStream, maxAllowed: Int): ByteArray {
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

    fun readChunkedBody(input: InputStream, maxAllowed: Int): ByteArray {
        val baos = ByteArrayOutputStream()
        while (true) {
            val sizeLine = readAsciiLine(input) ?: break
            val chunkSize = sizeLine.substringBefore(';').trim().toIntOrNull(16)
                ?: throw IllegalStateException("Malformed chunk size")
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

    fun decodeEvaluateJavascriptString(raw: String?): String? {
        if (raw == null || raw == "null") return null
        return try {
            JSONArray("[$raw]").optString(0).takeIf { it.isNotBlank() && it != "null" }
        } catch (_: Exception) {
            null
        }
    }

    fun jsonObjectToMap(obj: JSONObject): Map<String, Any?> {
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
        for (i in 0 until arr.length()) list.add(jsonValueToKotlin(arr.opt(i)))
        return list
    }

    private fun jsonValueToKotlin(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> jsonObjectToMap(value)
        is JSONArray -> jsonArrayToList(value)
        else -> value
    }
}
