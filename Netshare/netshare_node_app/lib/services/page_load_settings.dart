import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Node-owner consent for real-device page-load tests (performanceProfile "pageload").
///
/// Default: off. When on, Wi-Fi only by default. Reported to the backend in the
/// heartbeat as `pageLoadCapability` so only opted-in nodes are assigned this mode;
/// the executor re-checks both settings before running (defence in depth).
class PageLoadSettings {
  static const String _allowedKey = 'pageLoadTestsAllowed';
  static const String _wifiOnlyKey = 'pageLoadWifiOnly';
  static const MethodChannel _channel = MethodChannel('io.netshare.node/page_load');

  static Future<bool> isAllowed() async =>
      (await SharedPreferences.getInstance()).getBool(_allowedKey) ?? false;

  static Future<bool> isWifiOnly() async =>
      (await SharedPreferences.getInstance()).getBool(_wifiOnlyKey) ?? true;

  static Future<void> setAllowed(bool value) async =>
      (await SharedPreferences.getInstance()).setBool(_allowedKey, value);

  static Future<void> setWifiOnly(bool value) async =>
      (await SharedPreferences.getInstance()).setBool(_wifiOnlyKey, value);

  /// Installed Android System WebView version, or null when it cannot be read.
  static Future<String?> webViewVersion() async {
    try {
      return await _channel.invokeMethod<String>('getWebViewVersion');
    } catch (_) {
      return null;
    }
  }

  static Future<Map<String, dynamic>> capability() async => {
        'optedIn': await isAllowed(),
        'wifiOnly': await isWifiOnly(),
        'webViewVersion': await webViewVersion(),
      };
}
