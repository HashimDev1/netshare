const PENDING_KEY_PREFIX = "netshare_pending_auth_";

export const getAuthorizedHomeRoute = (role) => {
  switch (role) {
    case "admin":
      return "/admin/dashboard";
    case "node_participant":
      return "/node/dashboard";
    case "platform_client":
    case "both":
      return "/client/dashboard";
    default:
      return "/login";
  }
};

export const savePendingVerification = (purpose, data) => {
  try {
    const existing = loadPendingVerification(purpose) || {};
    const cooldownSeconds = typeof data?.cooldownSeconds === "number" ? data.cooldownSeconds : 0;
    const resendAvailableAt = cooldownSeconds > 0
      ? Date.now() + cooldownSeconds * 1000
      : existing.resendAvailableAt || 0;

    const merged = {
      ...existing,
      ...data,
      purpose,
      resendAvailableAt,
      updatedAt: Date.now(),
    };
    delete merged.cooldownSeconds;
    sessionStorage.setItem(`${PENDING_KEY_PREFIX}${purpose}`, JSON.stringify(merged));
    return merged;
  } catch {
    return null;
  }
};

export const loadPendingVerification = (purpose) => {
  try {
    const raw = sessionStorage.getItem(`${PENDING_KEY_PREFIX}${purpose}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    // Expire pending UI state after 30 minutes
    if (parsed.updatedAt && Date.now() - parsed.updatedAt > 30 * 60 * 1000) {
      clearPendingVerification(purpose);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export const getRemainingCooldownSeconds = (pending) => {
  const until = Number(pending?.resendAvailableAt || 0);
  if (!until || until <= Date.now()) return 0;
  return Math.max(1, Math.ceil((until - Date.now()) / 1000));
};

export const clearPendingVerification = (purpose) => {
  try {
    sessionStorage.removeItem(`${PENDING_KEY_PREFIX}${purpose}`);
  } catch {
    // Ignore storage unavailability
  }
};

/** No answer, "too many requests" and server errors say nothing about the session. */
export const isTemporaryFailure = (error) => {
  const status = error?.response?.status;
  return !status || status === 429 || status >= 500;
};

/** The user that the server confirmed last, or null. */
export const readStoredUser = () => {
  try {
    const user = JSON.parse(localStorage.getItem("netshare_user"));
    return user?.isVerified === true ? user : null;
  } catch { return null; }
};
