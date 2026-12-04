export function getAvailableCountries(regions) {
  return (Array.isArray(regions) ? regions : []).filter((country) => country?.available === true);
}

export function pickLiveTargetRegion(regions, currentRegion) {
  const available = getAvailableCountries(regions);
  if (available.length === 0) return "";
  const normalizedCurrent = String(currentRegion || "").trim().toLowerCase();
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
