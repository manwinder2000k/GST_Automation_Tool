#!/usr/bin/env node
'use strict';

/**
 * GST Automation Tool — Interactive Console Entry Point
 *
 * Flow:
 *  1. Read credentials from .env
 *  2. Auto-login to GST Portal (CAPTCHA solved automatically)
 *  3. Ask user: Single GSTIN / Bulk (comma-list) / From file / Exit
 *  4. Search & display results
 *  5. Ask to search again (loop until Exit)
 */

const readline = require('readline');
const path     = require('path');
const fs       = require('fs');

const config       = require('./config/config');
const logger       = require('./utils/logger');
const { parseGstins, parseFile } = require('./utils/inputParser');
const { printTable, saveResults } = require('./utils/outputFormatter');
const { launchAndLogin }          = require('./auth/login');
const tokenManager                = require('./auth/tokenManager');
const { searchGstin }             = require('./gst/search');
const { bulkSearch }              = require('./gst/bulkSearch');

// ─────────────────────────────────────────────────────────────────────────────

let _browser = null;
let _page    = null;

// ── readline helper ───────────────────────────────────────────────────────────
function createRl() {
  return readline.createInterface({
    input:  process.stdin,
    output: process.stdout,
  });
}

function ask(rl, question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

// ── Banner ────────────────────────────────────────────────────────────────────
function printBanner() {
  const chalk = require('chalk');
  console.log('\n' + chalk.cyan('═'.repeat(60)));
  console.log(chalk.cyan.bold('  🇮🇳  GST Automation Tool  |  v1.0.0'));
  console.log(chalk.cyan('  Powered by Puppeteer + Tesseract.js'));
  console.log(chalk.cyan('═'.repeat(60)) + '\n');
}

// ── Main menu ─────────────────────────────────────────────────────────────────
async function showMenu(rl) {
  const chalk = require('chalk');
  console.log(chalk.yellow('\n  What would you like to do?'));
  console.log(chalk.white('  [1] Search a single GSTIN'));
  console.log(chalk.white('  [2] Search multiple GSTINs (comma-separated)'));
  console.log(chalk.white('  [3] Bulk search from file (CSV / Excel / TXT)'));
  console.log(chalk.white('  [4] Exit'));
  console.log();

  const choice = (await ask(rl, chalk.cyan('  Enter choice (1/2/3/4): '))).trim();
  return choice;
}

// ── Ask output format ─────────────────────────────────────────────────────────
async function askOutputFormat(rl) {
  const chalk = require('chalk');
  const fmt = (await ask(
    rl,
    chalk.cyan('  Save output as? (json / csv / excel / both / no) [default: json]: '),
  )).trim().toLowerCase();
  return fmt || 'json';
}

// ── Search & output flow ──────────────────────────────────────────────────────
async function runSearch(gstins, invalidInputs, rl) {
  if (invalidInputs.length > 0) {
    logger.warn(`${invalidInputs.length} GSTIN(s) skipped (invalid format):`);
    invalidInputs.forEach((x) => logger.warn(`  ${x.gstin} — ${x.reason}`));
  }

  if (gstins.length === 0) {
    logger.error('No valid GSTINs to search.');
    return;
  }

  // Only re-authenticate via API token if there is NO active browser page.
  // When a browser page is stored we use browser-based search which doesn't
  // need the Bearer token — triggering a refresh would open a second browser.
  const hasBrowserPage = !!tokenManager.getPage();
  if (!hasBrowserPage && tokenManager.isExpired()) {
    logger.warn('Session expired — re-authenticating...');
    const refreshed = await tokenManager.refreshToken(_browser);
    _browser = refreshed.browser || refreshed; // handle both {browser,page} and raw browser
    _page    = refreshed.page    || null;
  }

  const token = tokenManager.getToken();
  let results = [];
  const formatErrors = invalidInputs.map((x) => ({
    gstin: x.gstin, status: 'FORMAT_ERROR', error: x.reason,
  }));

  if (gstins.length === 1) {
    logger.info(`\n  Searching: ${gstins[0]}...`);
    const result = await searchGstin(gstins[0], token);
    results = [result, ...formatErrors];
  } else {
    const { results: bulk, browser: nb } = await bulkSearch(gstins, _browser, {
      concurrency: config.search.concurrency,
      delayMs:     config.search.delayMs,
    });
    _browser = nb;
    results = [...bulk, ...formatErrors];
  }

  // Display table
  printTable(results);

  // Ask to save
  const fmt = await askOutputFormat(rl);
  if (fmt !== 'no') {
    const ts  = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dir = config.output.dir;
    const cfg = { ...config.output, format: fmt, jsonFile: `results_${ts}.json`, csvFile: `results_${ts}.csv` };
    saveResults(results, cfg);
  }
}

// ── Entry point ───────────────────────────────────────────────────────────────
(async () => {
  printBanner();

  // Validate credentials
  if (!config.credentials.username || !config.credentials.password) {
    logger.error(
      'GST_USERNAME and/or GST_PASSWORD are not set in the .env file.\n' +
      '  Please open .env and fill in your GST Portal credentials.',
    );
    process.exit(1);
  }

  logger.info(`Credentials loaded for user: ${config.credentials.username}`);

  // ── Auto-login ──────────────────────────────────────────────────────────────
  // launchAndLogin() returns { browser, page } — destructure both so we have
  // the correct Puppeteer Browser instance for cleanup/refresh later.
  try {
    const loginResult = await launchAndLogin();
    _browser = loginResult.browser;
    _page    = loginResult.page;
  } catch (err) {
    logger.error('Login failed.', err);
    process.exit(1);
  }

  // ── Interactive loop ────────────────────────────────────────────────────────
  const chalk = require('chalk');
  logger.spacer();
  logger.success('╔══════════════════════════════════════════════════════════╗');
  logger.success('║  ✓ Browser is on the Search Taxpayer page               ║');
  logger.success('║                                                          ║');
  logger.success('║  Enter a GSTIN below and the tool will type it into     ║');
  logger.success('║  the browser form and fetch the results automatically.  ║');
  logger.success('╚══════════════════════════════════════════════════════════╝');
  logger.spacer();

  const rl = createRl();

  let running = true;
  while (running) {
    const choice = await showMenu(rl);

    switch (choice) {
      case '1': {
        // Single GSTIN
        const input = (await ask(rl, require('chalk').cyan('  Enter GSTIN: '))).trim().toUpperCase();
        const { valid, invalid } = parseGstins(input);
        await runSearch(valid, invalid, rl);
        break;
      }

      case '2': {
        // Multiple GSTINs comma-separated
        const input = (await ask(rl, require('chalk').cyan('  Enter GSTINs (comma-separated): '))).trim();
        const { valid, invalid } = parseGstins(input);
        await runSearch(valid, invalid, rl);
        break;
      }

      case '3': {
        // From file (CSV, Excel, or TXT)
        const filePath = (await ask(
          rl,
          require('chalk').cyan('  Enter file path (CSV/XLSX/TXT) [default: input/gstins.csv]: '),
        )).trim() || 'input/gstins.csv';

        try {
          const { valid, invalid } = parseFile(filePath);
          await runSearch(valid, invalid, rl);
        } catch (err) {
          logger.error(`File error: ${err.message}`);
        }
        break;
      }

      case '4': {
        running = false;
        break;
      }

      default: {
        logger.warn('Invalid choice. Please enter 1, 2, 3, or 4.');
      }
    }
  }

  rl.close();
  logger.success('\nGoodbye! Closing browser...');

  if (_browser) {
    // _browser is a Puppeteer Browser instance; close it gracefully
    try { await _browser.close(); } catch { /* ignore */ }
  }
  process.exit(0);
})();
