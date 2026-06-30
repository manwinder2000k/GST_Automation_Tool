'use strict';

const logger = require('../utils/logger');

// ── In-memory token store ────────────────────────────────────────────────────
let _token = null;
let _capturedAt = null;
let _page  = null; // authenticated Puppeteer page

// Tokens typically expire after 30–60 min on the GST Portal.
// We use 50 min as the safe TTL.
const TOKEN_TTL_MS = 50 * 60 * 1000;

/**
 * Store a new Bearer Token in memory.
 * @param {string} token  Raw token string (without "Bearer " prefix)
 */
function setToken(token) {
  if (!token) return;
  _token = token.trim();
  _capturedAt = Date.now();
  logger.debug(`Token stored. Expires in ~${Math.round(TOKEN_TTL_MS / 60000)} min.`);
}

/**
 * Retrieve the currently stored Bearer Token.
 * Returns null if no token has been captured yet.
 * @returns {string|null}
 */
function getToken() {
  return _token;
}

/**
 * Check whether the stored token has exceeded its TTL.
 * Returns true if expired or no token stored.
 * @returns {boolean}
 */
function isExpired() {
  if (!_token || _capturedAt === null) return true;
  return Date.now() - _capturedAt > TOKEN_TTL_MS;
}

/**
 * Clear the stored token (e.g. on explicit logout or after confirmed 401).
 */
function clearToken() {
  _token = null;
  _capturedAt = null;
  logger.debug('Token cleared.');
}

/**
 * Store the authenticated Puppeteer page for browser-based searches.
 * @param {import('puppeteer').Page} page
 */
function setPage(page) {
  _page = page;
}

/**
 * Retrieve the stored authenticated Puppeteer page.
 * @returns {import('puppeteer').Page|null}
 */
function getPage() {
  return _page;
}

/**
 * Return how many minutes remain before the token expires.
 * @returns {number}
 */
function minutesRemaining() {
  if (!_token || _capturedAt === null) return 0;
  const elapsed = Date.now() - _capturedAt;
  return Math.max(0, Math.round((TOKEN_TTL_MS - elapsed) / 60000));
}

/**
 * Re-authenticate by re-running the login flow.
 * Caller must provide the browser instance from the initial login.
 *
 * If the browser was already closed, this opens a new one.
 * @param {import('puppeteer').Browser|null} browser
 * @returns {Promise<{ browser: import('puppeteer').Browser, page: import('puppeteer').Page }>}
 */
async function refreshToken(browser) {
  logger.warn('Token expired or missing — re-authenticating...');
  clearToken();
  _page = null; // clear the stale page reference

  // Re-use the login module to open the browser again
  const { launchAndLogin } = require('../auth/login');

  // Close old browser if still open
  if (browser) {
    try { await browser.close(); } catch { /* ignore */ }
  }

  // launchAndLogin() calls tokenManager.setPage(page) internally,
  // so _page will be updated automatically.
  const result = await launchAndLogin();
  return result; // { browser, page }
}

module.exports = { setToken, getToken, isExpired, clearToken, minutesRemaining, refreshToken, setPage, getPage };
