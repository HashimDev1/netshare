import { useEffect, useRef } from "react";

export const OTP_LENGTH = 6;

/**
 * Reusable 6-digit OTP input grid using NetShare auth card styling.
 * Supports digit auto-advance, backspace navigation, arrow navigation,
 * 6-digit clipboard paste, numeric mobile keyboard, and one-time-code autofill.
 */
function OtpCodeInput({
  value = "",
  onChange,
  disabled = false,
  autoFocus = true,
}) {
  const inputRefs = useRef([]);
  const digits = Array.from({ length: OTP_LENGTH }, (_, idx) => value[idx] || "");

  useEffect(() => {
    if (autoFocus && !disabled) {
      inputRefs.current[0]?.focus();
    }
  }, [autoFocus, disabled]);

  const emitDigits = (nextDigits) => {
    onChange(nextDigits.join("").replace(/\D/g, "").slice(0, OTP_LENGTH));
  };

  const handleDigitChange = (index, rawValue) => {
    const cleaned = String(rawValue || "").replace(/\D/g, "");
    if (cleaned.length > 1) {
      const pasted = cleaned.slice(0, OTP_LENGTH).split("");
      const next = Array.from({ length: OTP_LENGTH }, (_, i) => pasted[i] || "");
      emitDigits(next);
      inputRefs.current[Math.min(pasted.length, OTP_LENGTH - 1)]?.focus();
      return;
    }

    const next = [...digits];
    next[index] = cleaned.slice(-1);
    emitDigits(next);

    if (next[index] && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index, e) => {
    if (e.key === "Backspace") {
      if (digits[index]) {
        const next = [...digits];
        next[index] = "";
        emitDigits(next);
      } else if (index > 0) {
        const next = [...digits];
        next[index - 1] = "";
        emitDigits(next);
        inputRefs.current[index - 1]?.focus();
      }
      e.preventDefault();
    } else if (e.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handlePaste = (e) => {
    e.preventDefault();
    const pastedText = e.clipboardData
      .getData("text")
      .replace(/\D/g, "")
      .slice(0, OTP_LENGTH);
    if (!pastedText) return;

    const next = Array.from({ length: OTP_LENGTH }, (_, idx) => pastedText[idx] || "");
    emitDigits(next);

    const nextIndex = Math.min(pastedText.length, OTP_LENGTH - 1);
    inputRefs.current[nextIndex]?.focus();
  };

  return (
    <div className="ps-otp-inputs" onPaste={handlePaste}>
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            inputRefs.current[index] = el;
          }}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          maxLength={index === 0 ? OTP_LENGTH : 1}
          value={digit}
          onChange={(e) => handleDigitChange(index, e.target.value)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          className={`ps-otp-digit ${digit ? "has-value" : ""}`}
          aria-label={`Verification digit ${index + 1}`}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

export default OtpCodeInput;
