/**
 * Resolves the canonical server-verified country label for a node so Admin dashboards
 * stay aligned with Client regional availability and ignore stale/legacy `node.region` values.
 */
export const formatVerifiedNodeRegion = (node) => {
  if (!node) return "Unverified / Unknown";
  if (node.effectiveCountryName && node.effectiveCountryName !== "Unknown") {
    return node.effectiveCountryName;
  }
  if (node.egressFresh === false || node.egressVerified === false) {
    return "Unverified / Unknown";
  }
  if (
    node.egressVerified === true &&
    node.egressCountryName &&
    node.egressCountryName !== "Unknown" &&
    node.egressCountryCode &&
    node.egressCountryCode !== "UNKNOWN"
  ) {
    return node.egressCountryName;
  }
  return "Unverified / Unknown";
};
