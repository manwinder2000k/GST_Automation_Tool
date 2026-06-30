'use strict';

const pLimit = require('p-limit');
const cliProgress = require('cli-progress');
const chalk = require('chalk');
const { searchGstin } = require('./search');
const tokenManager = require('../auth/tokenManager');
const config = require('../config/config');
const logger = require('../utils/logger');

/**
 * Search a list of GSTINs with concurrency control and a progress bar.
 *
 * Handles token expiry mid-batch: when a 401 is detected the function pauses
 * all workers, calls tokenManager.refreshToken(), then resumes.
 *
 * @param {string[]} gstins          List of validated GSTINs
 * @param {import('puppeteer').Browser|null} browser  Puppeteer browser (for token refresh)
 * @param {object} [options]
 * @param {number} [options.concurrency]   Override default concurrency
 * @param {number} [options.delayMs]       Delay between each request (ms)
 * @returns {Promise<{ results: object[], browser: import('puppeteer').Browser|null }>}
 */
async function bulkSearch(gstins, browser, options = {}) {
  // When using the authenticated browser page for searches we must use
  // concurrency = 1 because a single Puppeteer page cannot handle parallel
  // navigations. If no browser page is available, fall back to configured value.
  const hasBrowserPage = !!tokenManager.getPage();
  const concurrency = hasBrowserPage
    ? 1
    : (options.concurrency ?? config.search.concurrency);
  const delayMs     = options.delayMs ?? config.search.delayMs;

  logger.banner(`Bulk Search — ${gstins.length} GSTIN(s)`);
  logger.info(`Concurrency: ${concurrency}  |  Delay: ${delayMs}ms`);

  const results = new Array(gstins.length).fill(null);
  let refreshing = false; // guard so only one worker triggers a refresh

  // ── Progress bar ─────────────────────────────────────────────────────────────
  const bar = new cliProgress.SingleBar(
    {
      format:
        chalk.cyan('  Progress') +
        ' |' + chalk.cyan('{bar}') + '| ' +
        chalk.white('{percentage}%') + ' | ' +
        chalk.green('{value}/{total}') + ' | ' +
        chalk.gray('ETA: {eta}s'),
      barCompleteChar: '█',
      barIncompleteChar: '░',
      hideCursor: true,
      clearOnComplete: false,
    },
    cliProgress.Presets.shades_classic,
  );

  bar.start(gstins.length, 0);

  const limit = pLimit(concurrency);

  const tasks = gstins.map((gstin, idx) =>
    limit(async () => {
      // Wait if a token refresh is in progress
      while (refreshing) {
        await sleep(500);
      }

      const token = tokenManager.getToken();

      // Only check token expiry when NOT using browser-based search.
      // Browser search uses the stored authenticated page, not the Bearer token.
      if (!tokenManager.getPage() && tokenManager.isExpired()) {
        if (!refreshing) {
          refreshing = true;
          bar.stop();
          try {
            const refreshed = await tokenManager.refreshToken(browser);
            browser = refreshed.browser || refreshed;
          } finally {
            refreshing = false;
            bar.start(gstins.length, results.filter(Boolean).length);
          }
        }
      }

      try {
        const result = await searchGstin(gstin, tokenManager.getToken());
        results[idx] = result;
      } catch (err) {
        if (err.code === 'TOKEN_EXPIRED' && !refreshing) {
          refreshing = true;
          bar.stop();
          logger.warn('Token expired mid-batch. Re-authenticating...');
          try {
            const refreshed = await tokenManager.refreshToken(browser);
            browser = refreshed.browser || refreshed;
          } finally {
            refreshing = false;
            bar.start(gstins.length, results.filter(Boolean).length);
          }
          // Retry this GSTIN after refresh
          try {
            results[idx] = await searchGstin(gstin, tokenManager.getToken());
          } catch (retryErr) {
            results[idx] = { gstin, status: 'ERROR', error: retryErr.message };
          }
        } else {
          results[idx] = { gstin, status: 'ERROR', error: err.message };
        }
      }

      bar.increment();

      // Rate-limiting delay between requests
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }),
  );

  await Promise.all(tasks);
  bar.stop();

  // Summary
  const valid     = results.filter((r) => r?.status === 'VALID').length;
  const invalid   = results.filter((r) => r?.status === 'INVALID').length;
  const cancelled = results.filter((r) => r?.status === 'CANCELLED').length;
  const errors    = results.filter((r) => r?.status === 'ERROR' || r?.status === 'FORMAT_ERROR').length;

  logger.spacer();
  logger.success(`Search complete: ${gstins.length} total`);
  logger.info(
    `  ✔ Valid: ${valid}  |  ✖ Invalid: ${invalid}  |  ⚠ Cancelled: ${cancelled}  |  ✗ Errors: ${errors}`,
  );

  return { results: results.filter(Boolean), browser };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { bulkSearch };
