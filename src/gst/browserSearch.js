'use strict';

const logger = require('../utils/logger');

const SEARCH_URL = 'https://services.gst.gov.in/services/auth/searchtp';

// Confirmed selectors from live DOM inspection
const SEL = {
  gstinInput:  '#for_gstin',
  searchBtn:   '#lotsearch',
  // Results container — appears after search
  resultArea:  '.taxpayerDetails, .search-result, [ng-show*="taxpayer"], [ng-show*="result"], .result-container',
  // Error message
  errorMsg:    '.error-msg, .alert-danger, [ng-show*="error"], [class*="error"]',
};

/**
 * Navigate to the Search Taxpayer page by clicking through the portal's own
 * menu links (like a real user would). The GST portal blocks direct page.goto()
 * navigation and returns "Access Denied".
 *
 * Strategy (in order):
 *  1. If already on /searchtp → do nothing
 *  2. Click a visible link that points to /searchtp
 *  3. Fallback: use window.location.href via page.evaluate()
 *
 * @param {import('puppeteer').Page} page
 */
async function navigateToSearchPage(page) {
  const currentUrl = page.url();

  // Already there — no navigation needed
  if (currentUrl.includes('/searchtp')) {
    logger.debug('Already on Search Taxpayer page.');
    return;
  }

  logger.info('Navigating to Search Taxpayer page...');

  // ── Strategy 1: Click a portal menu link that points to /searchtp ────────
  const clicked = await page.evaluate(() => {
    // Look for any <a> tag whose href contains "searchtp"
    const links = document.querySelectorAll('a[href*="searchtp"]');
    for (const link of links) {
      if (link.offsetParent !== null) { // visible
        link.click();
        return true;
      }
    }
    // Also look for common menu text like "Search Taxpayer"
    const allLinks = document.querySelectorAll('a');
    for (const a of allLinks) {
      const text = a.textContent.trim().toLowerCase();
      if (text.includes('search taxpayer') || text.includes('search tp')) {
        a.click();
        return true;
      }
    }
    return false;
  });

  if (clicked) {
    logger.debug('Clicked portal menu link → waiting for search page to load...');
    // Wait for navigation to complete
    try {
      await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15000 });
    } catch { /* might already have loaded */ }
    await sleep(2000);

    if (page.url().includes('/searchtp')) {
      logger.success('✓ Search Taxpayer page loaded via menu click.');
      return;
    }
  }

  // ── Strategy 2: Use window.location.href (preserves session/cookies) ─────
  // Unlike page.goto(), this runs inside the browser context and is treated
  // as a normal user navigation by the portal.
  logger.debug('Menu link not found — using window.location.href...');
  await page.evaluate((url) => {
    window.location.href = url;
  }, SEARCH_URL);

  // Wait for the page to load
  try {
    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 });
  } catch { /* might already have loaded */ }
  await sleep(2000);

  // Check if we landed correctly
  const landedUrl = page.url();
  if (landedUrl.includes('accessdenied') || landedUrl.includes('/error')) {
    throw new Error(
      'Portal returned "Access Denied". The session may have expired. ' +
      'Please restart the tool and log in again.',
    );
  }

  logger.success('✓ Search Taxpayer page loaded.');
}

/**
 * Search a single GSTIN using the authenticated GST portal browser page.
 *
 * Flow:
 *  1. Navigate to /auth/searchtp via portal menu clicks (not page.goto)
 *  2. Clear input → type GSTIN → click SEARCH
 *  3. Wait for results to appear
 *  4. Scrape all data fields from the results DOM
 *  5. Return structured result object
 *
 * @param {import('puppeteer').Page} page  Authenticated Puppeteer page
 * @param {string} gstin                   15-character GSTIN
 * @returns {Promise<object>}              Normalized result object
 */
async function browserSearch(page, gstin) {
  // Navigate to the search page (uses clicks, not page.goto)
  await navigateToSearchPage(page);

  // Wait for the GSTIN input to be ready
  await page.waitForSelector(SEL.gstinInput, { visible: true, timeout: 15000 });

  // Clear any previous value and type the new GSTIN
  const input = await page.$(SEL.gstinInput);
  await input.click({ clickCount: 3 });
  await input.press('Backspace');
  await input.type(gstin, { delay: 40 });

  // Click the SEARCH button
  await page.click(SEL.searchBtn);
  logger.debug(`Searching GSTIN: ${gstin}...`);

  // Wait for results to appear (the AngularJS app updates the DOM)
  const result = await waitForResults(page, gstin);
  return result;
}


/**
 * Wait for the search results to appear and scrape all available data.
 * Returns a structured object with all taxpayer details.
 *
 * @param {import('puppeteer').Page} page
 * @param {string} gstin
 * @returns {Promise<object>}
 */
async function waitForResults(page, gstin) {
  const timeout  = 20000;
  const start    = Date.now();

  while (Date.now() - start < timeout) {
    // Try to extract data from the page
    const scraped = await page.evaluate((gstinVal) => {
      // Helper: get visible text of an element
      const text = (el) => (el ? el.textContent.trim() : '');

      // ── Try to detect an error first ──────────────────────────────────────
      const errSelectors = [
        '.error-msg', '.alert-danger', '[ng-show*="error"]',
        '.text-danger', '.alert-warning',
      ];
      for (const sel of errSelectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null && el.textContent.trim()) {
          return { _error: el.textContent.trim() };
        }
      }

      // ── Try to find result data ────────────────────────────────────────────
      // Strategy 1: Look for a table with label-value pairs
      const resultRows = [];
      document.querySelectorAll('table tr, .form-group, dl dt, .col-label').forEach((el) => {
        const txt = el.textContent.trim();
        if (txt) resultRows.push(txt);
      });

      // Strategy 2: Find the main content area with details
      const contentArea =
        document.querySelector('.taxpayerDetails')     ||
        document.querySelector('[ng-show*="taxpayer"]') ||
        document.querySelector('.content-pane')         ||
        document.querySelector('.mypage');

      if (!contentArea) return null; // not loaded yet

      const content = contentArea.innerHTML;

      // Check if results are actually visible (not just the empty search form)
      const hasGstin = content.includes(gstinVal) ||
        document.body.innerHTML.includes(gstinVal.substring(0, 10));

      if (!hasGstin) return null; // still loading

      // ── Scrape all label-value pairs from the results ─────────────────────
      const data = { gstin: gstinVal };

      // Build a map of all visible text → next sibling text
      const allElements = document.querySelectorAll('td, th, .col-label, .col-data, label, span, p, div');
      const FIELD_MAP = {
        'gstin/uin':                    'gstin',
        'gstin':                        'gstin',
        'trade name':                   'tradeName',
        'legal name':                   'legalName',
        'legal name of business':       'legalName',
        'constitution of business':     'constitutionOfBusiness',
        'taxpayer type':                'taxpayerType',
        'gstin / uin status':           'gstinStatus',
        'gstin status':                 'gstinStatus',
        'date of registration':         'registrationDate',
        'date of cancellation':         'cancellationDate',
        'last updated date':            'lastUpdated',
        'principal place of business':  'principalAddress',
        'state':                        'state',
        'state jurisdiction':           'stateJurisdiction',
        'central jurisdiction':         'centralJurisdiction',
        'nature of business activity':  'natureOfBusiness',
        'arn':                          'arn',
        'type of registration':         'registrationType',
      };

      allElements.forEach((el) => {
        const label = el.textContent.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[•*:]/g, '').trim();
        const fieldKey = FIELD_MAP[label];
        if (fieldKey) {
          // Try siblings and parent's next child
          const next = el.nextElementSibling || el.parentElement?.nextElementSibling;
          if (next) {
            const val = next.textContent.trim();
            if (val && val !== label && val.length < 300) {
              data[fieldKey] = val;
            }
          }
        }
      });

      // ── Try table-based layout (th/td pairs) ─────────────────────────────
      document.querySelectorAll('table tr').forEach((row) => {
        const cells = row.querySelectorAll('td, th');
        if (cells.length >= 2) {
          const label = cells[0].textContent.trim().toLowerCase().replace(/[•*:]/g, '').trim();
          const value = cells[1].textContent.trim();
          const fieldKey = FIELD_MAP[label];
          if (fieldKey && value) data[fieldKey] = value;
        }
      });

      // Determine status from gstinStatus field
      const sts = (data.gstinStatus || '').toUpperCase();
      data.status =
        sts.includes('ACT') || sts.includes('ACTIVE')       ? 'VALID'     :
        sts.includes('CNL') || sts.includes('CANCEL')        ? 'CANCELLED' :
        sts.includes('SUS') || sts.includes('SUSPEND')       ? 'SUSPENDED' :
        sts.includes('INACT') || sts.includes('INACTIVE')    ? 'INACTIVE'  :
        Object.keys(data).length > 2                         ? 'VALID'     : null;

      return data;

    }, gstin);

    if (scraped === null) {
      // Still loading — wait and retry
      await sleep(600);
      continue;
    }

    if (scraped && scraped._error) {
      return {
        gstin,
        status: 'INVALID',
        error: scraped._error,
      };
    }

    if (scraped && scraped.status) {
      return scraped;
    }

    await sleep(600);
  }

  return {
    gstin,
    status: 'ERROR',
    error: 'Search timed out — results did not appear within 20 seconds.',
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { browserSearch };
