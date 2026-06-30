'use strict';

const puppeteer    = require('puppeteer');
const config       = require('../config/config');
const logger       = require('../utils/logger');
const tokenManager = require('./tokenManager');

// ── Exact selectors confirmed from live GST Portal DOM ────────────────────────
const SEL = {
  username:   '#username',
  password:   '#user_pass',
  captchaImg: '#imgCaptcha',
  postLogin:  '.user-menu, .nav-user, a[href*="logout"], .welcome-user',
};

/**
 * Launch Chrome, navigate to the GST login page, auto-fill username & password,
 * then pause and wait for the USER to type the CAPTCHA and click LOGIN.
 *
 * After successful login:
 *  - Bearer Token is captured automatically via CDP network interception
 *  - Returns { browser, page } — the authenticated page is reused for searches
 *
 * @returns {Promise<{ browser: import('puppeteer').Browser, page: import('puppeteer').Page }>}
 */
async function launchAndLogin() {
  logger.banner('GST Portal Login');

  logger.info('Launching browser...');
  const browser = await puppeteer.launch({
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
      '--disable-infobars',
    ],
    defaultViewport: null,
  });

  const page = await browser.newPage();

  // Hide Puppeteer automation flag from the portal
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    window.chrome = { runtime: {}, loadTimes: () => {}, csi: () => {}, app: {} };
  });

  // ── CDP: capture Bearer Token from any outgoing authenticated request ──────
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');

  cdp.on('Network.requestWillBeSent', ({ request }) => {
    const auth = request.headers['Authorization'] || request.headers['authorization'];
    if (auth && auth.startsWith('Bearer ')) {
      const token = auth.slice(7).trim();
      if (token && token !== tokenManager.getToken()) {
        tokenManager.setToken(token);
        logger.success('✓ Session token captured.');
      }
    }
  });

  // ── Open login page ───────────────────────────────────────────────────────
  logger.info(`Opening: ${config.portal.loginUrl}`);
  await page.goto(config.portal.loginUrl, {
    waitUntil: 'networkidle0',
    timeout: config.browser.timeout,
  });

  // Wait for AngularJS to render the login form
  logger.info('Waiting for login form...');
  await page.waitForSelector(SEL.username, { visible: true, timeout: 30000 });
  await sleep(1000);

  // ── Auto-fill username ────────────────────────────────────────────────────
  if (config.credentials.username) {
    logger.info(`Filling username: ${config.credentials.username}`);
    await clearAndType(page, SEL.username, config.credentials.username);
  } else {
    logger.warn('GST_USERNAME not set in .env — please type it manually in the browser.');
  }

  // ── Auto-fill password ────────────────────────────────────────────────────
  if (config.credentials.password) {
    logger.info('Filling password: ••••••••');
    await clearAndType(page, SEL.password, config.credentials.password);
  } else {
    logger.warn('GST_PASSWORD not set in .env — please type it manually in the browser.');
  }

  // ── Prompt user ───────────────────────────────────────────────────────────
  logger.spacer();
  logger.warn('╔══════════════════════════════════════════════════════════╗');
  logger.warn('║  ACTION REQUIRED — Look at the browser window           ║');
  logger.warn('║                                                          ║');
  logger.warn('║  1. Type the CAPTCHA characters shown in the image      ║');
  logger.warn('║  2. Click the  LOGIN  button                            ║');
  logger.warn('║                                                          ║');
  logger.warn('║  The tool will continue automatically after login.      ║');
  logger.warn('╚══════════════════════════════════════════════════════════╝');
  logger.spacer();

  // ── Wait for successful login ─────────────────────────────────────────────
  await waitForLogin(page);

  // Wait a moment for authenticated API calls to fire → captures Bearer Token
  await sleep(2500);

  // Fallback: try browser storage if CDP missed the token
  if (!tokenManager.getToken()) {
    await extractTokenFromStorage(page);
  }

  if (tokenManager.getToken()) {
    logger.success(`✓ Logged in! Session valid for ~${tokenManager.minutesRemaining()} min.`);
  } else {
    logger.warn('Session token not captured yet — will retry on first search.');
  }

  // Store the authenticated page for browser-based GSTIN searches.
  // We do NOT navigate away from the dashboard here — the GST portal blocks
  // programmatic page.goto() navigation and returns "Access Denied".
  // browserSearch.js will click through the portal's own menu links instead.
  tokenManager.setPage(page);
  logger.success('✓ Ready to search. The browser will navigate to the search page when you enter a GSTIN.');

  return { browser, page };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Poll until the browser navigates away from the login page
 * (URL change to /auth/welcome or dashboard element appears).
 * Times out after BROWSER_TIMEOUT × 3 to give the user plenty of time.
 */
async function waitForLogin(page) {
  const timeout = config.browser.timeout * 3; // generous time for CAPTCHA
  const start   = Date.now();
  logger.info('Waiting for you to complete login...');

  while (Date.now() - start < timeout) {
    const url = page.url();

    // Redirected away from login page
    if (url.includes('/auth/welcome') || url.includes('/dashboard')) {
      logger.success(`✓ Login detected — redirected to: ${url}`);
      return;
    }
    if (!url.includes('/login')) {
      logger.success(`✓ Login detected — page: ${url}`);
      return;
    }

    // Dashboard element appeared (some flows stay on same URL)
    try {
      const found = await page.evaluate((sel) =>
        sel.split(',').some((s) => document.querySelector(s.trim()) !== null)
      , SEL.postLogin);
      if (found) {
        logger.success('✓ Login detected — dashboard element found.');
        return;
      }
    } catch { /* page navigating */ }

    await sleep(1000);
  }

  throw new Error(
    `Login timed out after ${Math.round(timeout / 60000)} minutes.\n` +
    '  Increase BROWSER_TIMEOUT in .env if you need more time.',
  );
}

/**
 * Clear a field and type a value with natural keystroke timing.
 */
async function clearAndType(page, selector, value) {
  try {
    const el = await page.$(selector);
    if (!el) { logger.warn(`  Field not found: ${selector}`); return; }
    await el.click({ clickCount: 3 });
    await el.press('Backspace');
    await el.type(value, { delay: 40 });
  } catch (err) {
    logger.warn(`  Could not fill ${selector}: ${err.message}`);
  }
}

/**
 * Try to pull the Bearer Token out of browser localStorage / sessionStorage.
 */
async function extractTokenFromStorage(page) {
  try {
    const token = await page.evaluate(() => {
      const keys = ['id_token', 'access_token', 'authToken', 'token', 'bearer_token', 'gstnToken'];
      for (const k of keys) {
        const v = localStorage.getItem(k) || sessionStorage.getItem(k);
        if (v && v.length > 20) return v;
      }
      return null;
    });
    if (token) {
      const clean = token.startsWith('Bearer ') ? token.slice(7) : token;
      tokenManager.setToken(clean);
      logger.success('✓ Token extracted from browser storage.');
    }
  } catch { /* ignore */ }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { launchAndLogin };
