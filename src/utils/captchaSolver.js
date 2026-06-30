'use strict';

/**
 * GST Portal CAPTCHA Solver — v2
 *
 * Key improvements over v1:
 *  - Downloads the CAPTCHA image via HTTP fetch (NO element.screenshot() which
 *    triggers page interactions and causes portal to refresh the CAPTCHA)
 *  - Pre-warmed Tesseract worker: created once at startup and reused across all
 *    attempts (avoids 2–4 second per-attempt initialization overhead)
 *  - Improved preprocessing tuned for the GST CAPTCHA:
 *      dark bg + grid noise + red diagonal line + ~6 alphanumeric chars
 */

const Jimp   = require('jimp');
const { createWorker } = require('tesseract.js');
const axios  = require('axios');
const path   = require('path');
const fs     = require('fs');
const logger = require('./logger');

const DEBUG_DIR = path.resolve('./output/captcha_debug');

// ── Pre-warmed Tesseract worker (singleton) ────────────────────────────────────
let _worker = null;

/**
 * Initialize the Tesseract worker once. Subsequent calls reuse the same worker.
 * Call this once at startup for fastest first-attempt OCR.
 */
async function initWorker() {
  if (_worker) return _worker;
  logger.info('  Initializing OCR engine (one-time)...');
  _worker = await createWorker('eng', 1, { logger: () => {} });
  await _worker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    tessedit_pageseg_mode:   '7',  // single text line
    load_system_dawg:        '0',  // no dictionary — CAPTCHA is not a word
    load_freq_dawg:          '0',
  });
  logger.success('  ✓ OCR engine ready.');
  return _worker;
}

/**
 * Terminate the Tesseract worker (call on app exit).
 */
async function destroyWorker() {
  if (_worker) {
    try { await _worker.terminate(); } catch { /* ignore */ }
    _worker = null;
  }
}

// ── Image preprocessing ────────────────────────────────────────────────────────

/**
 * Pre-process a CAPTCHA image buffer for maximum OCR accuracy.
 * Tuned for the GST portal's specific CAPTCHA style:
 *   - Dark / black background
 *   - Grid/mesh noise overlay
 *   - Red diagonal noise line through the text
 *   - ~6 alphanumeric characters
 *
 * Works with both Jimp v0.x (Jimp.read) and v1.x (Jimp.fromBuffer).
 *
 * @param {Buffer} imgBuffer  Raw PNG/JPEG image buffer
 * @returns {Promise<Buffer>}  Processed PNG buffer ready for Tesseract
 */
async function preprocessImage(imgBuffer) {
  // ── Jimp version-safe image loading ────────────────────────────────────────
  let image;
  try {
    // Jimp v0.x API
    image = await Jimp.read(imgBuffer);
  } catch (e) {
    try {
      // Jimp v1.x API
      image = await Jimp.fromBuffer(imgBuffer);
    } catch (e2) {
      throw new Error(`Jimp could not read CAPTCHA image: ${e2.message}`);
    }
  }

  // Step 1: Scale up 3× — Tesseract works best on larger images (≥50px tall)
  image.scale(3);

  // Step 2: Suppress the red diagonal noise line
  //         Scan every pixel — zero out red-dominant pixels → black
  image.scan(0, 0, image.bitmap.width, image.bitmap.height, function (x, y, idx) {
    const r = this.bitmap.data[idx];
    const g = this.bitmap.data[idx + 1];
    const b = this.bitmap.data[idx + 2];
    if (r > 100 && r > g * 1.4 && r > b * 1.4) {
      this.bitmap.data[idx]     = 0;
      this.bitmap.data[idx + 1] = 0;
      this.bitmap.data[idx + 2] = 0;
    }
  });

  image
    .greyscale()            // Step 3: convert to greyscale
    .invert()               // Step 4: dark bg → white; white text → dark
    .contrast(1)            // Step 5: maximum contrast
    .normalize()            // Step 6: normalize brightness
    .threshold({ max: 150 }) // Step 7: binarize
    .convolute([            // Step 8: sharpen character edges
      [-1, -1, -1],
      [-1,  9, -1],
      [-1, -1, -1],
    ]);

  // ── Jimp version-safe buffer export ────────────────────────────────────────
  try {
    // Jimp v0.x
    return await image.getBufferAsync(Jimp.MIME_PNG);
  } catch {
    // Jimp v1.x
    return await image.getBuffer('image/png');
  }
}

// ── Main solver ───────────────────────────────────────────────────────────────

/**
 * Solve the CAPTCHA on the current page WITHOUT touching the DOM.
 *
 * Instead of element.screenshot() (which causes page interactions that
 * trigger a portal-side CAPTCHA refresh), this function:
 *  1. Reads the CAPTCHA <img> src URL from the DOM via page.evaluate()
 *  2. Downloads the image via HTTP (using the page's session cookies)
 *  3. Pre-processes and OCRs the downloaded image
 *
 * @param {import('puppeteer').Page} page
 * @param {string} selector  CSS selector for the CAPTCHA <img> element
 * @param {boolean} [debug=false]  Save debug images to output/captcha_debug/
 * @returns {Promise<{ text: string, captchaUrl: string }>}
 */
async function solveCaptcha(page, selector, debug = false) {
  // 1. Get the CAPTCHA image URL from the DOM (read-only, no visual interaction)
  const captchaUrl = await page.evaluate((sel) => {
    const img = document.querySelector(sel);
    return img ? img.src : null;
  }, selector);

  if (!captchaUrl) throw new Error(`CAPTCHA img element not found: ${selector}`);
  logger.debug(`  CAPTCHA URL: ${captchaUrl}`);

  // 2. Download the CAPTCHA image via HTTP using the browser's session cookies
  //    This is completely invisible to the portal — no DOM interaction at all
  const cookies = await page.cookies();
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');

  let imgBuffer;
  try {
    const resp = await axios.get(captchaUrl, {
      responseType: 'arraybuffer',
      timeout: 8000,
      headers: {
        'Cookie':   cookieHeader,
        'Referer':  'https://services.gst.gov.in/services/login',
        'Accept':   'image/png,image/*,*/*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    imgBuffer = Buffer.from(resp.data);
  } catch (err) {
    throw new Error(`Failed to download CAPTCHA image: ${err.message}`);
  }

  if (debug) {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const ts = Date.now();
    fs.writeFileSync(path.join(DEBUG_DIR, `captcha_raw_${ts}.png`), imgBuffer);
  }

  // 3. Pre-process the image
  logger.info('  Pre-processing CAPTCHA image...');
  const processedBuffer = await preprocessImage(imgBuffer);

  if (debug) {
    const ts = Date.now();
    fs.writeFileSync(path.join(DEBUG_DIR, `captcha_processed_${ts}.png`), processedBuffer);
  }

  // 4. OCR using pre-warmed worker (fast — no re-initialization)
  logger.info('  Running OCR...');
  const worker = await initWorker();
  const { data: { text } } = await worker.recognize(processedBuffer);

  // 5. Clean result: keep only alphanumeric chars
  const cleaned = text.replace(/[^a-zA-Z0-9]/g, '').trim();
  logger.info(`  OCR raw: "${text.trim()}"  →  cleaned: "${cleaned}"`);

  return { text: cleaned, captchaUrl };
}

module.exports = { solveCaptcha, preprocessImage, initWorker, destroyWorker };
