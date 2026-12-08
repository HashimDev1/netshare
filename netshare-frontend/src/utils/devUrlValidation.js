/**
 * Permits exact loopback targets (localhost / 127.0.0.1 / ::1) ONLY during local
 * Vite development builds (`import.meta.env.DEV === true`), so production
 * builds and Node unit test suites continue enforcing strict public HTTPS SSRF rules.
 */
export function isAllowedDevLocalhostUrl(parsedUrl) {
  if (!parsedUrl || typeof import.meta === "undefined" || !import.meta.env?.DEV) {
    return false;
  }
  const host = String(parsedUrl.hostname || "").toLowerCase();
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    return false;
  }
  return ["http:", "https:"].includes(parsedUrl.protocol) && !parsedUrl.username && !parsedUrl.password && !parsedUrl.hash;
}
