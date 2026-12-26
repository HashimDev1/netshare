export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  emailAlerts: true,
  taskCompletionEmails: false,
  taskFailureEmails: false,
  researchProjectEmails: true,
  priceAlertEmails: true,
  uptimeAlertEmails: true,
  contentChangeEmails: true,
  sslAlertEmails: true,
  monitoringSummaryEmails: false,
});

export const NOTIFICATION_PREF_KEYS = Object.freeze(Object.keys(DEFAULT_NOTIFICATION_PREFERENCES));

export const resolveNotificationPreferences = (raw = {}) => ({
  emailAlerts: raw?.emailAlerts !== false,
  taskCompletionEmails: raw?.taskCompletionEmails === true,
  taskFailureEmails: raw?.taskFailureEmails === true,
  researchProjectEmails: raw?.researchProjectEmails !== false,
  priceAlertEmails: raw?.priceAlertEmails !== false,
  uptimeAlertEmails: raw?.uptimeAlertEmails !== false,
  contentChangeEmails: raw?.contentChangeEmails !== false,
  sslAlertEmails: raw?.sslAlertEmails !== false,
  monitoringSummaryEmails: raw?.monitoringSummaryEmails === true,
});

// Central serialization prevents password/OTP material leaking through profile/admin APIs.
export const publicUser = user => {
  if (!user) return null;
  const value = user.toObject ? user.toObject() : { ...user };
  for (const key of [
    'password',
    'signupOtpHash',
    'signupOtpExpires',
    'resetOtpHash',
    'resetOtpExpires',
    'resetAuthorizationJti',
    'resetAuthorizationExpires',
    'pendingEmailOtpHash',
    'pendingEmailOtpExpires',
    'otpAttempts',
    'otpLockedUntil',
    'lastOtpSentAt',
    'lastMorningEmailOn',
    '__v',
  ]) delete value[key];
  value.notificationPreferences = resolveNotificationPreferences(value.notificationPreferences);
  return value;
};
