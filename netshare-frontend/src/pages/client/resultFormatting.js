export const displayMetric = (value, unit = '') => typeof value === 'number' && Number.isFinite(value)
  ? `${Number(value.toFixed(2)).toLocaleString()}${unit ? ` ${unit}` : ''}` : 'Not recorded';
export const displayDate = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString() : 'Not recorded';
export const serviceLabel = value => ({ accessibility_testing: 'Accessibility', performance_testing: 'Performance',
  REGIONAL_UPTIME_MONITOR: 'Regional uptime', CONTENT_CHANGE_MONITOR: 'Content change',
  ECOMMERCE_MONITOR: 'E-commerce monitoring', SSL_CERTIFICATE_MONITOR: 'SSL certificate monitoring',
  SSL_CERTIFICATE_CHECK: 'SSL certificate check',
  localization_testing: 'Localization', ad_verification: 'Legacy verification', PUBLIC_DATA_FETCH: 'Public data fetch',
  INTELLIGENCE_DOCUMENT_FETCH: 'Intelligence document fetch',
  BROWSER_PAGE_INSPECT: 'Browser page inspection' }[value] || value || 'Unknown service');

export function validateResultsPage(data) {
  if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.services) || !Array.isArray(data.regions) ||
      !data.summary || !['total', 'completed', 'failed', 'pending'].every(key => Number.isInteger(data.summary[key]) && data.summary[key] >= 0) ||
      !Number.isInteger(data.total) || !Number.isInteger(data.pages) || !Number.isInteger(data.page) ||
      !data.tasks.every(row => row?.task?._id && row.evidence?.metrics && typeof row.evidence.hasResult === 'boolean')) {
    throw new Error('The API returned incomplete result evidence. Please retry.');
  }
  return data;
}
