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

module.exports = {
  getJwtSecret
};
