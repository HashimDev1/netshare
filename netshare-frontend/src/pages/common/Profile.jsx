import { useState, useEffect, useRef } from "react";
import {
  User,
  Lock,
  Shield,
  Mail,
  Upload,
  X,
  Eye,
  EyeOff,
  AlertTriangle,
} from "lucide-react";
import {
  getProfile,
  updateProfile,
  changePassword,
  updateNotificationPreferences,
} from "../../api/userApi";
import { useAuth } from "../../context/authState";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import AdminLayout from "../../layouts/AdminLayout";
import "./Profile.css";

const TABS = [
  { id: "profile", label: "Profile", Icon: User },
  { id: "notifications", label: "Email Notifications", Icon: Mail },
  { id: "security", label: "Security", Icon: Lock },
  { id: "role", label: "Account Role", Icon: Shield },
];

const DEFAULT_NOTIFICATION_PREFS = {
  emailAlerts: true,
  taskCompletionEmails: false,
  taskFailureEmails: false,
  researchProjectEmails: true,
  priceAlertEmails: true,
  uptimeAlertEmails: true,
  contentChangeEmails: true,
  sslAlertEmails: true,
  monitoringSummaryEmails: false,
};

const OPTIONAL_EMAIL_ITEMS = [
  {
    key: "taskCompletionEmails",
    title: "Task completion emails",
    description: "Receive an email whenever an individual task finishes. In-app notifications remain active either way.",
  },
  {
    key: "taskFailureEmails",
    title: "Task failure emails",
    description: "Receive an email when a single submitted task fails or times out. Failed refunds still appear in-app.",
  },
  {
    key: "researchProjectEmails",
    title: "Research project completions & exports",
    description: "Email updates when multi-page research projects finish collecting and synthesizing findings.",
  },
  {
    key: "priceAlertEmails",
    title: "E-commerce price & stock alerts",
    description: "Email alerts for tracked price drops, target thresholds, and restock/out-of-stock events.",
  },
  {
    key: "uptimeAlertEmails",
    title: "Website outage & uptime alerts",
    description: "Email alerts when monitored endpoints experience regional downtime or recovery.",
  },
  {
    key: "contentChangeEmails",
    title: "Content change alerts",
    description: "Email alerts when tracked public webpage sections, policies, or announcements change.",
  },
  {
    key: "sslAlertEmails",
    title: "SSL certificate expiration & trust alerts",
    description: "Email warnings when monitored domains approach expiration or fail trust validation.",
  },
  {
    key: "monitoringSummaryEmails",
    title: "One morning email for page changes",
    description: "At 8 AM you get the page changes that matter in one email, instead of one email for each change.",
  },
];

const ROLE_OPTIONS = [
  {
    value: "platform_client",
    title: "Platform Client",
    description:
      "Submit tasks, run uptime, content, e-commerce, and SSL monitors, access AI Agent and Intelligence workspaces, and manage billing and orders.",
  },
  {
    value: "node_participant",
    title: "Node Participant",
    description:
      "Register a node device, manage participation windows, contribute bandwidth to verified tasks, earn withdrawable credits, and redeem marketplace items.",
  },
  {
    value: "both",
    title: "Both (Dual Client & Node)",
    description:
      "Full access to both Platform Client workspaces and Node Participant earning sessions under a single NetShare account.",
  },
];

const ROLE_LABELS = {
  platform_client: "Platform Client",
  node_participant: "Node Participant",
  both: "Dual Client & Node",
  admin: "Administrator",
};

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = ["image/png", "image/jpeg"];

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Profile() {
  const { user } = useAuth();
  const Layout =
    user?.role === "admin"
      ? AdminLayout
      : user?.role === "node_participant"
      ? NodeLayout
      : ClientLayout;

  const [activeTab, setActiveTab] = useState("profile");
  const tabRefs = useRef({});
  const fileInputRef = useRef(null);

  const [profileLoading, setProfileLoading] = useState(true);
  const [profileData, setProfileData] = useState({
    name: "",
    phone: "",
    profileImage: "",
  });
  const [profileMeta, setProfileMeta] = useState({
    email: "",
    role: "",
    status: "",
    verificationMethod: "",
    isVerified: null,
  });

  const [photo, setPhoto] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [passData, setPassData] = useState({
    oldPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [showPassword, setShowPassword] = useState({
    old: false,
    next: false,
    confirm: false,
    role: false,
  });
  const [passLoading, setPassLoading] = useState(false);
  const [passMessage, setPassMessage] = useState("");
  const [passError, setPassError] = useState("");

  const [selectedRole, setSelectedRole] = useState(null);
  const [rolePassword, setRolePassword] = useState("");
  const [roleLoading, setRoleLoading] = useState(false);
  const [roleError, setRoleError] = useState("");

  const [notificationPrefs, setNotificationPrefs] = useState(DEFAULT_NOTIFICATION_PREFS);
  const [notifSaving, setNotifSaving] = useState(false);
  const [notifMessage, setNotifMessage] = useState("");
  const [notifError, setNotifError] = useState("");

  useEffect(() => {
    let mounted = true;
    async function loadProfile() {
      try {
        const res = await getProfile();
        if (!mounted || !res?.user) return;
        setProfileData({
          name: res.user.name || "",
          phone: res.user.phone || "",
          profileImage: res.user.profileImage || "",
        });
        setProfileMeta({
          email: res.user.email || "",
          role: res.user.role || "",
          status: res.user.status || "",
          verificationMethod: res.user.verificationMethod || "",
          isVerified:
            typeof res.user.isVerified === "boolean"
              ? res.user.isVerified
              : null,
        });
        if (res.user.notificationPreferences) {
          setNotificationPrefs({
            ...DEFAULT_NOTIFICATION_PREFS,
            ...res.user.notificationPreferences,
          });
        }
      } catch (err) {
        console.error(err);
        if (mounted) {
          setError(err.response?.data?.message || "Failed to load profile");
        }
      } finally {
        if (mounted) setProfileLoading(false);
      }
    }
    void loadProfile();
    return () => {
      mounted = false;
    };
  }, []);

  const currentRole = profileMeta.role || user?.role || "";
  const isAdmin = currentRole === "admin";
  const targetRole =
    selectedRole ??
    (currentRole && currentRole !== "admin" ? currentRole : "both");

  const handleTabKeyDown = (event, index) => {
    let nextIndex = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = TABS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex];
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  const pickPhoto = (event) => {
    const file = event.target.files?.[0];
    setPhoto(null);
    setSelectedFile(null);
    if (!file) return;

    if (!ALLOWED_AVATAR_TYPES.includes(file.type) || file.size > MAX_AVATAR_BYTES) {
      setError("Choose a PNG/JPEG image of at most 2 MB.");
      event.target.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      setError("Could not read image.");
      setSelectedFile(null);
    };
    reader.onload = () => {
      setPhoto({
        mimeType: file.type,
        base64: String(reader.result).split(",")[1],
      });
      setSelectedFile({
        name: file.name,
        size: file.size,
      });
      setError("");
    };
    reader.readAsDataURL(file);
  };

  const clearSelectedPhoto = () => {
    setPhoto(null);
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleProfileUpdate = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const res = await updateProfile({
        name: profileData.name,
        phone: profileData.phone,
        ...(photo ? { photo } : {}),
      });
      setMessage(res.message);
      setProfileData((prev) => ({
        ...prev,
        name: res.user?.name ?? prev.name,
        phone: res.user?.phone ?? prev.phone,
        profileImage: res.user?.profileImage ?? prev.profileImage,
      }));
      clearSelectedPhoto();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to update profile");
    } finally {
      setLoading(false);
    }
  };

  const handleSaveNotificationPrefs = async (e) => {
    e.preventDefault();
    setNotifSaving(true);
    setNotifError("");
    setNotifMessage("");
    try {
      const res = await updateNotificationPreferences({ ...notificationPrefs, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (res?.notificationPreferences) {
        setNotificationPrefs({
          ...DEFAULT_NOTIFICATION_PREFS,
          ...res.notificationPreferences,
        });
      }
      setNotifMessage(res?.message || "Email notification preferences updated.");
    } catch (err) {
      setNotifError(err.response?.data?.message || "Failed to save email notification preferences");
    } finally {
      setNotifSaving(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPassLoading(true);
    setPassError("");
    setPassMessage("");

    if (passData.newPassword !== passData.confirmPassword) {
      setPassError("New passwords do not match");
      setPassLoading(false);
      return;
    }

    try {
      const res = await changePassword({
        oldPassword: passData.oldPassword,
        newPassword: passData.newPassword,
      });
      setPassMessage(res.message);
      setPassData({
        oldPassword: "",
        newPassword: "",
        confirmPassword: "",
      });
    } catch (err) {
      setPassError(err.response?.data?.message || "Failed to change password");
    } finally {
      setPassLoading(false);
    }
  };

  const changeRole = async (event) => {
    event.preventDefault();
    if (isAdmin || !targetRole || targetRole === currentRole) return;
    if (
      !window.confirm(
        `Change your account role to ${ROLE_LABELS[targetRole] || targetRole}? Stop participation and finish tasks first.`
      )
    ) {
      return;
    }

    setRoleLoading(true);
    setRoleError("");
    try {
      await axiosInstance.put("/users/role", {
        role: targetRole,
        password: rolePassword,
        confirm: true,
      });
      window.location.assign("/login");
    } catch (err) {
      setRoleError(err.response?.data?.message || "Role change failed");
    } finally {
      setRoleLoading(false);
      setRolePassword("");
    }
  };

  const avatarSrc = photo
    ? `data:${photo.mimeType};base64,${photo.base64}`
    : profileData.profileImage?.startsWith("data:image/")
    ? profileData.profileImage
    : "";
  const avatarInitial =
    (profileData.name || user?.name || "U").trim().charAt(0).toUpperCase() || "U";
  const smsPhoneLocked =
    profileMeta.verificationMethod === "sms" && Boolean(profileData.phone);

  const hasTypedNewPassword = passData.newPassword.length > 0;
  const passwordRules = [
    {
      label: "8–128 characters",
      met:
        passData.newPassword.length >= 8 && passData.newPassword.length <= 128,
    },
    {
      label: "At least one uppercase letter",
      met: /[A-Z]/.test(passData.newPassword),
    },
    {
      label: "At least one lowercase letter",
      met: /[a-z]/.test(passData.newPassword),
    },
    {
      label: "At least one number",
      met: /\d/.test(passData.newPassword),
    },
  ];

  return (
    <Layout pageTitle="Settings" pageSubtitle="">
      <div className="ps-settings-page">
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Account Settings</h1>
            <p className="ps-page-subtitle">
              Manage your personal identity, password security, and workspace role.
            </p>
          </div>
        </div>

        <div className="ps-settings-shell">
          <div
            className="ps-settings-tabs"
            role="tablist"
            aria-label="Account settings sections"
          >
            {TABS.map((tab, index) => {
              const Icon = tab.Icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`ps-settings-tab-${tab.id}`}
                  aria-selected={isSelected}
                  aria-controls={`ps-settings-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  className={`ps-settings-tab ${isSelected ? "active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, index)}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === "profile" && (
            <section
              id="ps-settings-panel-profile"
              role="tabpanel"
              aria-labelledby="ps-settings-tab-profile"
              className="ps-card ps-settings-panel"
            >
              <div className="ps-settings-panel-header">
                <div className="ps-settings-panel-title-group">
                  <h2 className="ps-settings-panel-title">Profile Information</h2>
                  <p className="ps-settings-panel-desc">
                    Update your display name, contact phone number, and profile avatar.
                  </p>
                </div>
                {profileMeta.status && (
                  <span className={`ps-badge ${profileMeta.status}`}>
                    {profileMeta.status}
                  </span>
                )}
              </div>

              {error && (
                <div className="ps-alert error" role="alert">
                  {error}
                </div>
              )}
              {message && (
                <div className="ps-alert success" role="status">
                  {message}
                </div>
              )}

              {profileLoading ? (
                <div className="ps-loading-state ps-settings-loading">
                  Loading account profile...
                </div>
              ) : (
                <form onSubmit={handleProfileUpdate} className="ps-settings-form">
                  <div className="ps-settings-avatar-section">
                    <div className="ps-settings-avatar-frame">
                      {avatarSrc ? (
                        <img
                          src={avatarSrc}
                          alt={`${profileData.name || "User"} avatar`}
                          className="ps-settings-avatar-img"
                        />
                      ) : (
                        <span aria-hidden="true">{avatarInitial}</span>
                      )}
                    </div>

                    <div className="ps-settings-avatar-meta">
                      <div className="ps-settings-avatar-actions">
                        <input
                          ref={fileInputRef}
                          id="ps-settings-avatar-input"
                          type="file"
                          accept="image/png,image/jpeg"
                          onChange={pickPhoto}
                          disabled={loading}
                          className="ps-settings-sr-only"
                        />
                        <button
                          type="button"
                          className="ps-btn-dark"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={loading}
                        >
                          <Upload size={15} aria-hidden="true" />
                          <span>{avatarSrc ? "Change Avatar" : "Upload Avatar"}</span>
                        </button>

                        {selectedFile && (
                          <div className="ps-settings-file-chip">
                            <span
                              className="ps-settings-file-name"
                              title={selectedFile.name}
                            >
                              {selectedFile.name}
                              {selectedFile.size
                                ? ` (${formatFileSize(selectedFile.size)})`
                                : ""}
                            </span>
                            <button
                              type="button"
                              className="ps-settings-file-clear"
                              onClick={clearSelectedPhoto}
                              aria-label="Discard selected avatar"
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>

                      <p className="ps-settings-avatar-hint">
                        PNG or JPEG image, maximum size 2 MB.
                      </p>
                    </div>
                  </div>

                  <div className="ps-settings-field-grid">
                    <div className="ps-form-group">
                      <label htmlFor="ps-settings-name">Full Name</label>
                      <input
                        id="ps-settings-name"
                        type="text"
                        value={profileData.name}
                        onChange={(e) =>
                          setProfileData({ ...profileData, name: e.target.value })
                        }
                        maxLength={120}
                        className="ps-input"
                        required
                      />
                    </div>

                    <div className="ps-form-group">
                      <label htmlFor="ps-settings-phone">
                        Phone Number (Optional)
                      </label>
                      <input
                        id="ps-settings-phone"
                        type="text"
                        placeholder="+1 (555) 000-0000"
                        value={profileData.phone}
                        onChange={(e) =>
                          setProfileData({ ...profileData, phone: e.target.value })
                        }
                        readOnly={smsPhoneLocked}
                        className="ps-input"
                      />
                      {smsPhoneLocked && (
                        <small className="ps-settings-field-hint">
                          Verified mobile identity cannot be changed through profile editing.
                        </small>
                      )}
                    </div>

                    {profileMeta.email && (
                      <div className="ps-form-group ps-settings-field-full">
                        <label>Email Address</label>
                        <div className="ps-settings-readonly-value">
                          <span>{profileMeta.email}</span>
                          {profileMeta.isVerified !== null && (
                            <span
                              className={`ps-badge ${
                                profileMeta.isVerified ? "completed" : "pending"
                              }`}
                            >
                              {profileMeta.isVerified ? "Verified" : "Unverified"}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="ps-settings-actions">
                    <button
                      type="submit"
                      disabled={loading}
                      className="ps-btn-white"
                    >
                      {loading ? "Saving..." : "Save Changes"}
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}

          {activeTab === "security" && (
            <section
              id="ps-settings-panel-security"
              role="tabpanel"
              aria-labelledby="ps-settings-tab-security"
              className="ps-card ps-settings-panel"
            >
              <div className="ps-settings-panel-header">
                <div className="ps-settings-panel-title-group">
                  <h2 className="ps-settings-panel-title">Security &amp; Password</h2>
                  <p className="ps-settings-panel-desc">
                    Update your password to keep your NetShare account protected.
                  </p>
                </div>
              </div>

              {passError && (
                <div className="ps-alert error" role="alert">
                  {passError}
                </div>
              )}
              {passMessage && (
                <div className="ps-alert success" role="status">
                  {passMessage}
                </div>
              )}

              <form onSubmit={handleChangePassword} className="ps-settings-form">
                <div className="ps-settings-field-grid">
                  <div className="ps-form-group ps-settings-field-full">
                    <label htmlFor="ps-settings-old-password">
                      Current Password
                    </label>
                    <div className="ps-settings-password-wrap">
                      <input
                        id="ps-settings-old-password"
                        type={showPassword.old ? "text" : "password"}
                        value={passData.oldPassword}
                        onChange={(e) =>
                          setPassData({
                            ...passData,
                            oldPassword: e.target.value,
                          })
                        }
                        autoComplete="current-password"
                        className="ps-input ps-settings-password-input"
                        required
                      />
                      <button
                        type="button"
                        className="ps-settings-eye-btn"
                        onClick={() =>
                          setShowPassword((prev) => ({ ...prev, old: !prev.old }))
                        }
                        aria-label={
                          showPassword.old
                            ? "Hide current password"
                            : "Show current password"
                        }
                        aria-pressed={showPassword.old}
                      >
                        {showPassword.old ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="ps-form-group">
                    <label htmlFor="ps-settings-new-password">New Password</label>
                    <div className="ps-settings-password-wrap">
                      <input
                        id="ps-settings-new-password"
                        type={showPassword.next ? "text" : "password"}
                        value={passData.newPassword}
                        onChange={(e) =>
                          setPassData({
                            ...passData,
                            newPassword: e.target.value,
                          })
                        }
                        autoComplete="new-password"
                        className="ps-input ps-settings-password-input"
                        required
                      />
                      <button
                        type="button"
                        className="ps-settings-eye-btn"
                        onClick={() =>
                          setShowPassword((prev) => ({ ...prev, next: !prev.next }))
                        }
                        aria-label={
                          showPassword.next
                            ? "Hide new password"
                            : "Show new password"
                        }
                        aria-pressed={showPassword.next}
                      >
                        {showPassword.next ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="ps-form-group">
                    <label htmlFor="ps-settings-confirm-password">
                      Confirm New Password
                    </label>
                    <div className="ps-settings-password-wrap">
                      <input
                        id="ps-settings-confirm-password"
                        type={showPassword.confirm ? "text" : "password"}
                        value={passData.confirmPassword}
                        onChange={(e) =>
                          setPassData({
                            ...passData,
                            confirmPassword: e.target.value,
                          })
                        }
                        autoComplete="new-password"
                        className="ps-input ps-settings-password-input"
                        required
                      />
                      <button
                        type="button"
                        className="ps-settings-eye-btn"
                        onClick={() =>
                          setShowPassword((prev) => ({
                            ...prev,
                            confirm: !prev.confirm,
                          }))
                        }
                        aria-label={
                          showPassword.confirm
                            ? "Hide confirm password"
                            : "Show confirm password"
                        }
                        aria-pressed={showPassword.confirm}
                      >
                        {showPassword.confirm ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="ps-settings-requirements">
                  <p className="ps-settings-requirements-title">
                    Password Requirements
                  </p>
                  <ul className="ps-settings-requirements-list">
                    {passwordRules.map((rule) => (
                      <li
                        key={rule.label}
                        className={`ps-settings-requirement-item ${
                          hasTypedNewPassword && rule.met ? "met" : ""
                        }`}
                      >
                        <span
                          className="ps-settings-requirement-dot"
                          aria-hidden="true"
                        />
                        <span>{rule.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="ps-settings-actions">
                  <button
                    type="submit"
                    disabled={passLoading}
                    className="ps-btn-white"
                  >
                    {passLoading ? "Updating..." : "Change Password"}
                  </button>
                </div>
              </form>
            </section>
          )}

          {activeTab === "notifications" && (
            <section
              id="ps-settings-panel-notifications"
              role="tabpanel"
              aria-labelledby="ps-settings-tab-notifications"
              className="ps-card ps-settings-panel"
            >
              <div className="ps-settings-panel-header">
                <div className="ps-settings-panel-title-group">
                  <h2 className="ps-settings-panel-title">Email Notifications</h2>
                  <p className="ps-settings-panel-desc">
                    Control which optional event emails NetShare sends. Routine individual task events stay in your in-app notifications unless enabled below.
                  </p>
                </div>
                <span className={`ps-badge ${notificationPrefs.emailAlerts ? "completed" : ""}`}>
                  {notificationPrefs.emailAlerts ? "Optional Emails Active" : "Optional Emails Paused"}
                </span>
              </div>

              {notifError && (
                <div className="ps-alert error" role="alert">
                  {notifError}
                </div>
              )}
              {notifMessage && (
                <div className="ps-alert success" role="status">
                  {notifMessage}
                </div>
              )}

              <div className="ps-settings-role-notice" role="note">
                <Shield size={16} aria-hidden="true" />
                <span>
                  Mandatory transactional emails (registration OTP, password recovery, email verification, security alerts, wallet top-ups, marketplace orders, and withdrawals) are always enabled to protect your account and financial records.
                </span>
              </div>

              <form onSubmit={handleSaveNotificationPrefs} className="ps-settings-form">
                <label className="ps-settings-notif-row ps-settings-notif-master">
                  <div className="ps-settings-notif-copy">
                    <span className="ps-settings-notif-title">Enable optional alert emails</span>
                    <span className="ps-settings-notif-desc">
                      Master switch for task, research, and monitoring emails below. Disabling this keeps notifications in-app only.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    className="ps-settings-notif-checkbox"
                    checked={Boolean(notificationPrefs.emailAlerts)}
                    onChange={(e) =>
                      setNotificationPrefs((prev) => ({
                        ...prev,
                        emailAlerts: e.target.checked,
                      }))
                    }
                  />
                </label>

                <div className="ps-settings-notif-list">
                  {OPTIONAL_EMAIL_ITEMS.map((item) => {
                    const disabled = !notificationPrefs.emailAlerts;
                    return (
                      <label
                        key={item.key}
                        className={`ps-settings-notif-row ${disabled ? "disabled" : ""}`}
                      >
                        <div className="ps-settings-notif-copy">
                          <span className="ps-settings-notif-title">{item.title}</span>
                          <span className="ps-settings-notif-desc">{item.description}</span>
                        </div>
                        <input
                          type="checkbox"
                          className="ps-settings-notif-checkbox"
                          disabled={disabled}
                          checked={Boolean(notificationPrefs[item.key])}
                          onChange={(e) =>
                            setNotificationPrefs((prev) => ({
                              ...prev,
                              [item.key]: e.target.checked,
                            }))
                          }
                        />
                      </label>
                    );
                  })}
                </div>

                <div className="ps-settings-actions">
                  <button
                    type="submit"
                    disabled={notifSaving || profileLoading}
                    className="ps-btn-white"
                  >
                    {notifSaving ? "Saving Preferences..." : "Save Email Preferences"}
                  </button>
                </div>
              </form>
            </section>
          )}

          {activeTab === "role" && (
            <section
              id="ps-settings-panel-role"
              role="tabpanel"
              aria-labelledby="ps-settings-tab-role"
              className="ps-card ps-settings-panel"
            >
              <div className="ps-settings-panel-header">
                <div className="ps-settings-panel-title-group">
                  <h2 className="ps-settings-panel-title">
                    Account Role &amp; Permissions
                  </h2>
                  <p className="ps-settings-panel-desc">
                    Review your assigned permissions and manage how you use NetShare.
                  </p>
                </div>
                {currentRole && (
                  <span className="ps-badge active">
                    {ROLE_LABELS[currentRole] || currentRole}
                  </span>
                )}
              </div>

              <div className="ps-settings-form">
                <div className="ps-settings-role-current">
                  <div className="ps-settings-role-current-info">
                    <span className="ps-settings-role-current-label">
                      Current Role
                    </span>
                    <span className="ps-settings-role-current-name">
                      {ROLE_LABELS[currentRole] || currentRole || "Loading..."}
                    </span>
                  </div>
                  {currentRole && (
                    <span className="ps-badge completed">Active</span>
                  )}
                </div>

                {isAdmin ? (
                  <p className="ps-settings-panel-desc">
                    Administrator accounts have platform-wide governance permissions
                    across users, nodes, tasks, monitors, intelligence pipelines,
                    payments, and disputes. Role switching is disabled for
                    administrator accounts.
                  </p>
                ) : (
                  <>
                    <div className="ps-settings-role-notice" role="note">
                      <AlertTriangle size={16} aria-hidden="true" />
                      <span>
                        Ensure all active tasks (pending, assigned, or running) are
                        finished and active node participation sessions are stopped
                        before changing roles. You will be redirected to sign in
                        again after confirming.
                      </span>
                    </div>

                    {roleError && (
                      <div className="ps-alert error" role="alert">
                        {roleError}
                      </div>
                    )}

                    <form onSubmit={changeRole} className="ps-settings-form">
                      <div
                        className="ps-settings-role-list"
                        role="radiogroup"
                        aria-label="Select account role"
                      >
                        {ROLE_OPTIONS.map((option) => {
                          const isSelected = targetRole === option.value;
                          const isCurrent = currentRole === option.value;
                          return (
                            <label
                              key={option.value}
                              className={`ps-settings-role-option ${
                                isSelected ? "selected" : ""
                              }`}
                            >
                              <input
                                type="radio"
                                name="accountRole"
                                value={option.value}
                                checked={isSelected}
                                onChange={() => {
                                  setSelectedRole(option.value);
                                  setRoleError("");
                                }}
                                className="ps-settings-sr-only"
                              />
                              <span
                                className="ps-settings-role-radio-indicator"
                                aria-hidden="true"
                              >
                                {isSelected && (
                                  <span className="ps-settings-role-radio-dot" />
                                )}
                              </span>
                              <span className="ps-settings-role-body">
                                <span className="ps-settings-role-head">
                                  <span className="ps-settings-role-title">
                                    {option.title}
                                  </span>
                                  {isCurrent && (
                                    <span className="ps-badge completed">
                                      Current
                                    </span>
                                  )}
                                </span>
                                <p className="ps-settings-role-desc">
                                  {option.description}
                                </p>
                              </span>
                            </label>
                          );
                        })}
                      </div>

                      <div className="ps-settings-role-confirm-row">
                        <div className="ps-form-group">
                          <label htmlFor="ps-settings-role-password">
                            Confirm Current Password
                          </label>
                          <div className="ps-settings-password-wrap">
                            <input
                              id="ps-settings-role-password"
                              type={showPassword.role ? "text" : "password"}
                              required
                              placeholder="Enter password to confirm role change"
                              value={rolePassword}
                              onChange={(e) => setRolePassword(e.target.value)}
                              autoComplete="current-password"
                              className="ps-input ps-settings-password-input"
                            />
                            <button
                              type="button"
                              className="ps-settings-eye-btn"
                              onClick={() =>
                                setShowPassword((prev) => ({
                                  ...prev,
                                  role: !prev.role,
                                }))
                              }
                              aria-label={
                                showPassword.role
                                  ? "Hide password"
                                  : "Show password"
                              }
                              aria-pressed={showPassword.role}
                            >
                              {showPassword.role ? (
                                <EyeOff size={16} aria-hidden="true" />
                              ) : (
                                <Eye size={16} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={
                            roleLoading ||
                            !targetRole ||
                            targetRole === currentRole
                          }
                          className="ps-btn-dark"
                        >
                          {roleLoading ? "Updating..." : "Confirm Role Change"}
                        </button>
                      </div>
                    </form>
                  </>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </Layout>
  );
}

export default Profile;
