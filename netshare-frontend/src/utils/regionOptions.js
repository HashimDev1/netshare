export function getAvailableCountries(regions) {
  return (Array.isArray(regions) ? regions : []).filter((country) => country?.available === true);
}

export function isCloudServiceSupported(capabilitiesPayload, serviceType) {
  if (!capabilitiesPayload) return true;
  const reg = capabilitiesPayload?.serviceRegistry?.[serviceType];
  if (reg) return reg.cloudSupported === true;
  const cloudEnabled = capabilitiesPayload?.executionArchitecture?.cloud?.enabled;
  return cloudEnabled !== false && serviceType !== "BROWSER_PAGE_INSPECT";
}

export function pickLiveTargetRegion(regions, currentRegion, options = {}) {
  const { cloudSupported = false, executionMode = "auto" } = options;
  const normalizedMode = String(executionMode || "auto").toLowerCase();
  if (normalizedMode === "cloud" && cloudSupported) return "Cloud";
  const available = getAvailableCountries(regions);
  const normalizedCurrent = String(currentRegion || "").trim().toLowerCase();
  if (normalizedCurrent === "cloud" && cloudSupported && normalizedMode !== "node") {
    return "Cloud";
  }
  if (available.length === 0) {
    return cloudSupported && normalizedMode !== "node" ? "Cloud" : "";
  }
  const match = normalizedCurrent
    ? available.find((country) => {
        const name = String(country.countryName || country.region || "").toLowerCase();
        const code = String(country.countryCode || "").toLowerCase();
        return name === normalizedCurrent || (code && code !== "unknown" && code === normalizedCurrent);
      })
    : null;
  const chosen = match || available[0];
  return chosen.countryName || chosen.region || "";
}

export function formatRegionOptionLabel(country) {
  const name = country?.countryName || country?.region || "Unknown";
  const code = country?.countryCode;
  const codeTag = code && code !== "UNKNOWN" ? ` (${code})` : "";
  if (country?.available) {
    const nodes = Number(country.eligibleNodes || 0);
    const slots = Number(country.availableSlots || 0);
    return `${name}${codeTag} — ${nodes} node${nodes === 1 ? "" : "s"} available (${slots} slot${slots === 1 ? "" : "s"})`;
  }
  if (Number(country?.onlineNodes || 0) > 0) {
    return `${name}${codeTag} — ${country.onlineNodes} busy`;
  }
  return `${name}${codeTag} — 0 nodes (offline)`;
}
