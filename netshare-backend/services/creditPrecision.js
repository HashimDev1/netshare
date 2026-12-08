export const CREDITS_SUBUNIT_SCALE = 100;

/**
 * Converts a finite credit value into exact integer centicredit subunits
 * (1 credit = 100 subunits) without floating-point drift.
 */
export const toSubunits = (credits) => {
  const num = Number(credits);
  if (!Number.isFinite(num)) {
    throw new Error('Credit amount must be a finite number');
  }
  return Math.round(num * CREDITS_SUBUNIT_SCALE);
};

/**
 * Converts an integer subunit count back to normalized credit precision (2 decimals max).
 */
export const fromSubunits = (subunits) => {
  const safe = Math.round(Number(subunits || 0));
  return safe / CREDITS_SUBUNIT_SCALE;
};

/**
 * Normalizes any credit value through integer subunit rounding (2 decimal places max).
 */
export const normalizeCredits = (credits) => fromSubunits(toSubunits(credits));

/**
 * Formats credit amounts cleanly without noisy trailing zeros (e.g. 12 -> "12", 8.4 -> "8.4").
 */
export const formatCredits = (credits) => {
  const num = Number(credits);
  if (!Number.isFinite(num)) return '0';
  const normalized = fromSubunits(toSubunits(num));
  return Number.isInteger(normalized) ? String(normalized) : normalized.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};

/**
 * Deterministically splits an eligible execution charge between the contributing
 * node participant and platform allocation using integer subunits.
 * Guarantee: nodeRewardSubunits + platformAllocationSubunits === eligibleChargeSubunits.
 */
export const splitRevenueSubunits = (eligibleChargeCredits, nodeSharePercent = 70) => {
  const share = Number(nodeSharePercent);
  if (!Number.isFinite(share) || share < 0 || share > 100) {
    throw new Error('Node revenue share percent must be between 0 and 100');
  }
  const eligibleChargeSubunits = toSubunits(eligibleChargeCredits);
  if (eligibleChargeSubunits < 0) {
    throw new Error('Eligible execution charge cannot be negative');
  }
  const nodeRewardSubunits = Math.round((eligibleChargeSubunits * share) / 100);
  const platformAllocationSubunits = eligibleChargeSubunits - nodeRewardSubunits;

  return {
    eligibleChargeSubunits,
    eligibleChargeCredits: fromSubunits(eligibleChargeSubunits),
    nodeRewardSubunits,
    nodeRewardCredits: fromSubunits(nodeRewardSubunits),
    platformAllocationSubunits,
    platformAllocationCredits: fromSubunits(platformAllocationSubunits),
    nodeRevenueSharePercent: share,
    platformRevenueSharePercent: Number((100 - share).toFixed(2)),
  };
};

export default {
  CREDITS_SUBUNIT_SCALE,
  toSubunits,
  fromSubunits,
  normalizeCredits,
  formatCredits,
  splitRevenueSubunits,
};
