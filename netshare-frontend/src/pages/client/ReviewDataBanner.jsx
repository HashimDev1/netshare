export default function ReviewDataBanner() {
  if (!import.meta.env.DEV || import.meta.env.VITE_RESULTS_REVIEW_DATA !== 'true') return null;
  return <div className="ev-demo-banner ev-review-source">DEMO DATA / isolated browser acceptance database<small>These are persisted test fixtures retrieved through authenticated APIs. They are not production or physical execution records.</small></div>;
}
