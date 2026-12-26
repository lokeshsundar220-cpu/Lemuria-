/**
 * Shared environment configuration helpers (never expose secret values in logs or responses).
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.trim()) {
    return secret;
  }
  throw new Error('JWT_SECRET environment variable is required and not configured.');
}

function getOfferTimeoutSeconds() {
  const raw = process.env.TASK_OFFER_TIMEOUT_SECONDS || process.env.TASK_OFFER_TIMEOUT || '60';
  const parsed = parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 60;
}

module.exports = {
  getJwtSecret,
  getOfferTimeoutSeconds
};
