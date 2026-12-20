import { useState, useEffect, useRef, useCallback } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { Sun, ArrowUpRight, CheckCircle2, RotateCw } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import { useAuth } from "../../context/authState";
import OtpCodeInput, { OTP_LENGTH } from "../../components/auth/OtpCodeInput";
import {
  clearPendingVerification,
  getAuthorizedHomeRoute,
  getRemainingCooldownSeconds,
  loadPendingVerification,
  savePendingVerification,
} from "../../context/authSessionHelpers";
import ThemeToggle from "../../components/common/ThemeToggle";
import "./Register.css";

const RESEND_COOLDOWN_SECONDS = 60;

function VerifySignupOtp() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();

  const initialPending = loadPendingVerification("signup");
  const email = location.state?.email || initialPending?.email || "";
  const [verificationToken] = useState(
    () => location.state?.verificationToken || initialPending?.verificationToken || null
  );

  const [otp, setOtp] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState(() => initialPending?.deliveryError || "");
  const [successMessage, setSuccessMessage] = useState(
    () => initialPending?.deliveryError ? "" : (initialPending?.deliveryMessage || "")
  );
  const [isVerified, setIsVerified] = useState(false);
  const [cooldown, setCooldown] = useState(() => getRemainingCooldownSeconds(initialPending));
  const submittingRef = useRef(false);

  // Persist navigation state into sessionStorage so browser refresh preserves verification context
  useEffect(() => {
    if (location.state?.email) {
      savePendingVerification("signup", {
        email: location.state.email,
        verificationToken: location.state.verificationToken || null,
      });
    }
  }, [location.state]);

  // Guard: if no email context exists at all, redirect to register
  useEffect(() => {
    if (!email) {
      navigate("/register", { replace: true });
    }
  }, [email, navigate]);

  // Authoritative verification status sync on mount / refresh if verificationToken exists
  useEffect(() => {
    if (!verificationToken || isVerified) return;
    let active = true;
    axiosInstance
      .post("/auth/verification-status", { verificationToken })
      .then((res) => {
        if (!active) return;
        const remaining = Number(res.data?.resendCooldownRemaining || 0);
        if (remaining > 0) {
          setCooldown(remaining);
          savePendingVerification("signup", { cooldownSeconds: remaining });
        }
        if (res.data?.isVerified) {
          clearPendingVerification("signup");
          setSuccessMessage("This email is already verified. Please sign in to continue.");
          setTimeout(() => navigate("/login", { replace: true }), 1200);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [verificationToken, isVerified, navigate]);

  // Cooldown countdown
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const submitVerification = useCallback(
    async (codeToVerify) => {
      const otpCode = String(codeToVerify || otp).replace(/\D/g, "");
      if (otpCode.length < OTP_LENGTH || submittingRef.current || isVerified) {
        if (otpCode.length < OTP_LENGTH) {
          setError("Please enter the complete 6-digit verification code.");
        }
        return;
      }

      submittingRef.current = true;
      setError("");
      setSuccessMessage("");
      setLoading(true);

      try {
        const res = await axiosInstance.post("/auth/verify-signup-otp", {
          email,
          otp: otpCode,
          ...(verificationToken ? { verificationToken } : {}),
        });

        clearPendingVerification("signup");
        setIsVerified(true);
        setSuccessMessage("Email verified successfully! Signing you in...");

        if (res.data?.token && res.data?.user && login(res.data.token, res.data.user)) {
          setTimeout(() => {
            navigate(getAuthorizedHomeRoute(res.data.user.role), { replace: true });
          }, 700);
        } else {
          setTimeout(() => {
            navigate("/login", { replace: true });
          }, 900);
        }
      } catch (err) {
        const data = err.response?.data;
        setError(data?.message || "Invalid or expired verification code.");
      } finally {
        submittingRef.current = false;
        setLoading(false);
      }
    },
    [email, otp, verificationToken, isVerified, login, navigate]
  );

  const handleSubmit = (e) => {
    e.preventDefault();
    void submitVerification();
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending || loading || isVerified) return;
    setError("");
    setSuccessMessage("");
    setResending(true);

    try {
      const res = await axiosInstance.post("/auth/resend-signup-otp", {
        email,
        ...(verificationToken ? { verificationToken } : {}),
      });
      const nextCooldown = Number(res.data?.resendCooldownSeconds || RESEND_COOLDOWN_SECONDS);
      setCooldown(nextCooldown);
      savePendingVerification("signup", {
        email,
        verificationToken,
        cooldownSeconds: nextCooldown,
        deliveryError: "",
        deliveryMessage: res.data?.message || "Check your email for your verification code, including your Spam folder.",
      });
      setSuccessMessage(
        res.data?.message || "Check your email for your verification code, including your Spam folder."
      );
    } catch (err) {
      const data = err.response?.data;
      const retrySec = Number(data?.retryAfterSeconds || data?.error?.retryAfterSeconds || 0);
      if (retrySec > 0) {
        setCooldown(retrySec);
        savePendingVerification("signup", { email, verificationToken, cooldownSeconds: retrySec });
      }
      setError(data?.message || "We couldn't send your verification code. Please try again.");
    } finally {
      setResending(false);
    }
  };

  const handleChangeEmail = () => {
    clearPendingVerification("signup");
    navigate("/register");
  };

  const handleBackToLogin = () => {
    clearPendingVerification("signup");
    navigate("/login");
  };

  return (
    <div className="ps-auth-page">
      <header className="ps-header">
        <div className="ps-header-inner">
          <Link to="/" className="ps-brand">
            <span className="ps-brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 2L21.5 7.5V16.5L12 22L2.5 16.5V7.5L12 2Z"
                  stroke="url(#brandGradOtp)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="12" r="3.2" fill="#28c3d4" />
                <path
                  d="M12 8.8V4M12 15.2V20M8.8 13.8L5 16M15.2 10.2L19 8"
                  stroke="#28c3d4"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <defs>
                  <linearGradient id="brandGradOtp" x1="2.5" y1="2" x2="21.5" y2="22" gradientUnits="userSpaceOnUse">
                    <stop stopColor="#28c3d4" />
                    <stop offset="1" stopColor="#818cf8" />
                  </linearGradient>
                </defs>
              </svg>
            </span>
            <span className="ps-brand-name">NetShare</span>
          </Link>

          <div className="ps-header-actions">
            <ThemeToggle compact />
            <button type="button" onClick={handleBackToLogin} className="ps-nav-link">
              <Sun size={14} className="ps-nav-sun" />
              <span>Back to Login</span>
              <ArrowUpRight size={13} className="ps-nav-arrow" />
            </button>
          </div>
        </div>
      </header>

      <main className="ps-main-container">
        <div className="ps-otp-wrapper">
          <div className="ps-card ps-otp-card">
            <div className="ps-eyebrow">
              <span className="ps-eyebrow-dot" />
              <span>EMAIL VERIFICATION</span>
            </div>

            <h1 className="ps-card-title">Verify your email.</h1>
            <p className="ps-card-subtitle">
              Enter the 6-digit verification code sent to{" "}
              <strong className="ps-target-email">{email}</strong>
            </p>

            {error && (
              <div className="ps-alert-error" role="alert">
                {error}
              </div>
            )}

            {successMessage && (
              <div className="ps-alert-success" role="status">
                <CheckCircle2 size={16} />
                <span>{successMessage}</span>
              </div>
            )}

            <form className="ps-form" onSubmit={handleSubmit}>
              <OtpCodeInput
                value={otp}
                onChange={(nextOtp) => {
                  setOtp(nextOtp);
                  if (error) setError("");
                }}
                disabled={loading || isVerified}
              />

              <button
                className="ps-submit-btn"
                type="submit"
                disabled={loading || otp.length < OTP_LENGTH || isVerified}
              >
                {loading ? "Verifying..." : isVerified ? "Verified!" : "Verify Email"}
              </button>

              <div className="ps-otp-resend-row">
                <span className="ps-link-muted">Didn&apos;t receive the code?</span>
                <button
                  type="button"
                  className="ps-resend-btn"
                  onClick={handleResend}
                  disabled={cooldown > 0 || resending || loading || isVerified}
                >
                  {resending ? (
                    <>
                      <RotateCw size={13} className="ps-spin" />
                      <span>Sending...</span>
                    </>
                  ) : cooldown > 0 ? (
                    <span>Resend in {cooldown}s</span>
                  ) : (
                    <span>Resend Code</span>
                  )}
                </button>
              </div>

              <div className="ps-card-footer-links">
                <p className="ps-link-line">
                  <button
                    type="button"
                    onClick={handleChangeEmail}
                    className="ps-resend-btn"
                  >
                    Change email
                  </button>
                </p>
                <p className="ps-link-line">
                  <button
                    type="button"
                    onClick={handleBackToLogin}
                    className="ps-resend-btn"
                  >
                    Back to Login &raquo;
                  </button>
                </p>
              </div>
            </form>
          </div>
        </div>
      </main>

      <footer className="ps-footer">
        <div className="ps-footer-inner">
          <span className="ps-footer-copy">© 2026 NetShare Inc.</span>
          <nav className="ps-footer-nav" aria-label="Footer links">
            <a href="#privacy">Privacy</a>
            <a href="#terms">Terms</a>
            <a href="#contact">Contact</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default VerifySignupOtp;
