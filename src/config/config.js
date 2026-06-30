'use strict';

require('dotenv').config();

/**
 * Central configuration object.
 * All values are read from environment variables with sensible defaults.
 */
const config = {
  // ── Credentials ─────────────────────────────────────────────────────────────
  credentials: {
    username: process.env.GST_USERNAME || '',
    password: process.env.GST_PASSWORD || '',
  },

  // ── Browser / Puppeteer ─────────────────────────────────────────────────────
  browser: {
    headless: process.env.HEADLESS === 'true', // default false — needed for CAPTCHA
    timeout: parseInt(process.env.BROWSER_TIMEOUT || '60000', 10),
    // Selector that indicates a successful login (dashboard element)
    dashboardSelector: '[class*="dashboard"], [id*="dashboard"], .nav-item, .user-info',
    // URL fragment that indicates a successful login
    successUrlFragment: '/dashboard',
  },

  // ── GST Portal URLs ─────────────────────────────────────────────────────────
  portal: {
    baseUrl: 'https://www.gst.gov.in',
    loginUrl: 'https://services.gst.gov.in/services/login',
    // Public taxpayer search API — no auth required for basic info,
    // but authenticated calls return richer data and avoid throttling
    searchApiUrl: 'https://services.gst.gov.in/services/api/search/taxpayerDetails',
    // Alternative / fallback endpoint (sometimes used by portal internally)
    searchApiUrlAlt: 'https://services.gst.gov.in/services/api/search/tp',
  },

  // ── Request Settings ────────────────────────────────────────────────────────
  search: {
    concurrency: parseInt(process.env.CONCURRENCY || '3', 10),
    delayMs: parseInt(process.env.DELAY_BETWEEN_REQUESTS || '1000', 10),
    maxRetries: parseInt(process.env.MAX_RETRIES || '3', 10),
    timeoutMs: 15000,
  },

  // ── Output ──────────────────────────────────────────────────────────────────
  output: {
    format: (process.env.OUTPUT_FORMAT || 'json').toLowerCase(), // json | csv | both
    dir: process.env.OUTPUT_DIR || './output',
    jsonFile: 'results.json',
    csvFile: 'results.csv',
  },

  // ── GSTIN Validation ────────────────────────────────────────────────────────
  gstinRegex: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
};

module.exports = config;
