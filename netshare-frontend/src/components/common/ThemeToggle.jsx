import { useTheme } from "../../context/themeState.js";

function SunIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export default function ThemeToggle({ compact = false, showLabel = true, className = "" }) {
  const { theme, toggleTheme } = useTheme();
  const isLight = theme === "light";
  const nextLabel = isLight ? "Dark" : "Light";
  const ariaLabel = isLight ? "Switch to dark theme" : "Switch to light theme";

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={`ns-theme-toggle ${compact ? "ns-theme-toggle--compact" : ""} ${className}`.trim()}
      aria-label={ariaLabel}
      aria-pressed={isLight}
      title={ariaLabel}
      data-theme-toggle={theme}
    >
      <span className="ns-theme-toggle-icon">
        {isLight ? <MoonIcon /> : <SunIcon />}
      </span>
      {showLabel ? <span className="ns-theme-toggle-label">{nextLabel}</span> : null}
    </button>
  );
}
