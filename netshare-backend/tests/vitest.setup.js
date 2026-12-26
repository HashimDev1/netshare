/**
 * Vitest global setup for isolated backend tests.
 * Ensures developer-local `.env` settings and gated execution feature flags
 * do not contaminate test execution.
 */
process.env.NODE_ENV = 'test';
process.env.CREDIT_DEDUCTION_ENABLED = 'true';

if (!process.env.PORT) {
  process.env.PORT = '18299';
}
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'vitest_isolated_jwt_secret_over_32_characters_long';
}
if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/netshare_audit_test_db?replicaSet=netshareLocalRs';
}

const DEFAULT_DISABLED_FLAGS = [
  'PUBLIC_DATA_FETCH_ENABLED',
  'BROWSER_PAGE_INSPECT_ENABLED',
  'REGIONAL_UPTIME_MONITOR_ENABLED',
  'CONTENT_CHANGE_MONITOR_ENABLED',
  'ECOMMERCE_MONITOR_ENABLED',
  'ENABLE_ML_ALLOCATION',
  'ENABLE_ML_SHADOW_EVALUATION',
  'DEV_SKIP_OTP_VERIFICATION',
  'ALLOW_UNVERIFIED_DEV_REGISTRATION',
  'SMTP_ENABLED',
];

for (const flag of DEFAULT_DISABLED_FLAGS) {
  process.env[flag] = 'false';
}
