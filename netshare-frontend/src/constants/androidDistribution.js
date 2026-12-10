const DEFAULT_RELEASE_URL =
  "https://github.com/netshare-repo/netshare-android/releases/download/v1.0.0/NetShare.apk";
const rawReleaseUrl = String(import.meta.env.VITE_ANDROID_APK_URL || DEFAULT_RELEASE_URL).trim();

const isValidHttpsApkUrl = (url) => {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.pathname.toLowerCase().endsWith(".apk") ||
        parsed.pathname.toLowerCase().includes("/releases/download/"))
    );
  } catch {
    return false;
  }
};

export const ANDROID_DISTRIBUTION = Object.freeze({
  appName: "NetShare Node",
  fileName: "NetShare.apk",
  version: String(import.meta.env.VITE_ANDROID_APK_VERSION || "1.0.0").trim(),
  fileSizeLabel: String(import.meta.env.VITE_ANDROID_APK_SIZE || "87.1 MB").trim(),
  sha256: String(
    import.meta.env.VITE_ANDROID_APK_SHA256 ||
      "D5878B659D4D8972B20D6AFC822C7E3CB77B7F487B248A3BD3B6654424FDE5DC"
  ).trim(),
  supportedAndroid: "Android 7.0+ (API 24+)",
  releaseRepoUrl: "https://github.com/netshare-repo/netshare-android",
  downloadUrl: isValidHttpsApkUrl(rawReleaseUrl) ? rawReleaseUrl : "",
  isAvailable: isValidHttpsApkUrl(rawReleaseUrl),
  installSteps: [
    "Download NetShare.apk onto your Android phone (Android 7.0 or higher).",
    "When prompted, allow installation from this browser in Android settings (Install unknown apps).",
    "Open the downloaded APK to install NetShare, then launch the app.",
    "Sign in with your verified NetShare node account and complete email OTP if requested.",
    "Tap the central circular power button on the home screen to start participation.",
  ],
});
