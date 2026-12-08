import '../config/backend_config.dart';

class ApiConstants {
  static String get baseUrl => BackendConfig.apiBaseUrl;

  // Auth
  static const String register = "/auth/register";
  static const String verifySignupOtp = "/auth/verify-signup-otp";
  static const String resendSignupOtp = "/auth/resend-signup-otp";
  static const String verificationStatus = "/auth/verification-status";
  static const String login = "/auth/login";
  static const String logout = "/auth/logout";
  static const String me = "/auth/me";
  static const String forgotPassword = "/auth/forgot-password";
  static const String verifyResetOtp = "/auth/verify-reset-otp";
  static const String resetPassword = "/auth/reset-password";

  // Users
  static const String profile = "/users/profile";
  static const String changePassword = "/users/change-password";

  // Nodes
  static const String nodeDashboard = "/nodes/dashboard";
  static const String registerNode = "/nodes/register";
  static const String myNode = "/nodes/my-node";
  static const String nodeSettings = "/nodes/settings";
  static const String startNode = "/nodes/start";
  static const String stopNode = "/nodes/stop";
  static const String assignedTask = "/nodes/assigned-task";
  static const String nodeEvidence = "/nodes/evidence";
  static const String egressEcho = "/nodes/egress-echo";
  static const String verifyEgress = "/nodes/verify-egress";
  static const String networkState = "/nodes/network-state";

  // Tasks
  static const String tasks = "/tasks";

  // Wallet
  static const String wallet = "/wallet";
  static const String transactions = "/wallet/transactions";
  static const String topUpConfig = "/wallet/top-up-config";
  static const String topUps = "/wallet/top-ups";
  static const String topUpQuote = "/wallet/top-ups/quote";
  static const String topUpSafepay = "/wallet/top-ups/safepay";

  // Marketplace
  static const String marketplaceProducts = "/marketplace/products";
  static const String marketplaceCart = "/marketplace/cart";
  static const String marketplaceCartItems = "/marketplace/cart/items";
  static const String marketplaceCheckoutSafepay = "/marketplace/checkout";
  static const String marketplaceCheckoutCredits = "/marketplace/checkout-credits";
  static const String marketplaceOrders = "/marketplace/orders";
  static const String marketplaceMyOrders = "/marketplace/my-orders";
}
