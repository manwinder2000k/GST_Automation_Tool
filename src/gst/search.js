'use strict';

const axios = require('axios');
const config = require('../config/config');
const logger = require('../utils/logger');
const tokenManager = require('../auth/tokenManager');
const { browserSearch } = require('./browserSearch');

// ── Axios instance with shared defaults ──────────────────────────────────────
const http = axios.create({
  timeout: config.search.timeoutMs,
  headers: {
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/125.0.0.0 Safari/537.36',
    'Origin': 'https://www.gst.gov.in',
    'Referer': 'https://www.gst.gov.in/',
  },
});

/**
 * Build the Authorization header value.
 * @param {string} token
 * @returns {string}
 */
function bearerHeader(token) {
  return `Bearer ${token}`;
}

/**
 * Normalize the raw GST API response into our canonical result shape.
 * The GST Portal's internal API returns different field names depending on
 * whether the endpoint is the public "search" or the authenticated "tp" endpoint.
 *
 * @param {string} gstin
 * @param {object} raw  Raw API response data
 * @returns {object}
 */
function normalizeResponse(gstin, raw) {
  // The response wraps data in different ways — handle both
  const data = raw.data || raw.taxpayerInfo || raw;

  const principalAddress = buildAddress(
    data.pradr || data.principalAddress || data.adadr?.[0] || {},
  );

  const additionalAddresses = (data.adadr || [])
    .slice(1)
    .map((a) => buildAddress(a));

  const filingStatus = data.filingStatus || data.filing || {};

  return {
    gstin:                  gstin,
    status:                 mapStatus(data.sts || data.status || data.gstnStatus),
    legalName:              data.lgnm  || data.legalName  || '',
    tradeName:              data.tradeNam || data.tradeName || '',
    registrationDate:       data.rgdt  || data.registrationDate || '',
    cancellationDate:       data.cxdt  || data.cancellationDate || '',
    constitutionOfBusiness: data.ctb   || data.constitutionOfBusiness || '',
    taxpayerType:           data.dty   || data.taxpayerType || '',
    gstinStatus:            data.sts   || data.gstinStatus || '',
    lastUpdated:            data.lstupdt || data.lastUpdated || '',
    state:                  data.stj   || data.state || '',
    stateJurisdiction:      data.stj   || data.stateJurisdiction || '',
    centralJurisdiction:    data.ctj   || data.centralJurisdiction || '',
    principalAddress,
    additionalAddresses,
    natureOfBusiness:       data.nba   || data.natureOfBusiness || [],
    gstr1Status:            filingStatus.gstr1  || filingStatus.GSTR1  || '',
    gstr3bStatus:           filingStatus.gstr3b || filingStatus.GSTR3B || '',
    principalPlaceOfBusiness: principalAddress, // alias kept for README compatibility
    filingStatus: {
      GSTR1:  filingStatus.gstr1  || filingStatus.GSTR1  || '',
      GSTR3B: filingStatus.gstr3b || filingStatus.GSTR3B || '',
    },
    _raw: undefined, // stripped
  };
}

/**
 * Map raw portal status codes to canonical values.
 * @param {string} sts
 * @returns {'VALID'|'INVALID'|'CANCELLED'|'SUSPENDED'|'UNKNOWN'}
 */
function mapStatus(sts) {
  if (!sts) return 'UNKNOWN';
  const s = sts.toUpperCase();
  if (s === 'ACT' || s === 'ACTIVE' || s === 'VALID') return 'VALID';
  if (s === 'CNL' || s === 'CANCELLED') return 'CANCELLED';
  if (s === 'SUS' || s === 'SUSPENDED') return 'SUSPENDED';
  if (s === 'INA' || s === 'INACTIVE' || s === 'INVALID') return 'INVALID';
  return 'UNKNOWN';
}

/**
 * Build a flat address string from the portal's address object.
 * @param {object} addrObj
 * @returns {string}
 */
function buildAddress(addrObj) {
  const a = addrObj.addr || addrObj;
  const parts = [
    a.bnm, a.bno, a.flno, a.st, a.loc, a.dst, a.stcd, a.pncd,
    a.buildingName, a.floorNumber, a.street, a.locality,
    a.district, a.state, a.pincode,
  ].filter(Boolean);
  return parts.join(', ');
}

/**
 * Sleep helper.
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Search for a single GSTIN.
 *
 * Strategy:
 *  1. If an authenticated browser page is available, use browserSearch
 *     (navigates to /auth/searchtp and fills the GSTIN form).
 *  2. Otherwise fall back to the REST API (axios).
 *
 * @param {string} gstin     15-character GSTIN
 * @param {string|null} token  Bearer token (null for unauthenticated call)
 * @returns {Promise<object>} Normalized result object
 */
async function searchGstin(gstin, token) {
  // ── Strategy 1: Browser-based search on the authenticated portal ─────────────
  const page = tokenManager.getPage();
  if (page) {
    try {
      logger.debug(`Using browser search for ${gstin}`);
      const result = await browserSearch(page, gstin);
      return result;
    } catch (err) {
      logger.warn(`Browser search failed for ${gstin}: ${err.message} — falling back to API`);
      // Fall through to API
    }
  }

  // ── Strategy 2: REST API fallback ──────────────────────────────────────────
  const endpoints = [
    config.portal.searchApiUrl,
    config.portal.searchApiUrlAlt,
  ];

  let lastError = null;

  for (let attempt = 1; attempt <= config.search.maxRetries; attempt++) {
    for (const endpoint of endpoints) {
      try {
        const headers = {};
        if (token) {
          headers['Authorization'] = bearerHeader(token);
        }

        const response = await http.get(endpoint, {
          params: { gstin },
          headers,
        });

        const raw = response.data;

        // Some endpoints return error flags inside a 200 response
        if (raw && (raw.errorCode || raw.error)) {
          const errCode = raw.errorCode || raw.error;
          if (errCode === 'AUTH_1005' || errCode === 'AUTH_1004') {
            // Token expired
            const err = new Error('TOKEN_EXPIRED');
            err.code = 'TOKEN_EXPIRED';
            throw err;
          }
          return {
            gstin,
            status: 'INVALID',
            error: raw.message || raw.errorMessage || errCode,
          };
        }

        const normalized = normalizeResponse(gstin, raw);
        logger.debug(`${gstin} → ${normalized.status}`);
        return normalized;

      } catch (err) {
        if (err.code === 'TOKEN_EXPIRED') throw err;

        const status = err.response?.status;

        if (status === 401 || status === 403) {
          const tokenErr = new Error('TOKEN_EXPIRED');
          tokenErr.code = 'TOKEN_EXPIRED';
          throw tokenErr;
        }

        if (status === 404) {
          return {
            gstin,
            status: 'INVALID',
            error: 'GSTIN not found on the GST Portal.',
          };
        }

        lastError = err;
        logger.warn(
          `Attempt ${attempt}/${config.search.maxRetries} failed for ${gstin} ` +
          `(${endpoint}): ${err.message}`,
        );

        if (attempt < config.search.maxRetries) {
          // Exponential backoff: 1s, 2s, 4s
          await sleep(1000 * Math.pow(2, attempt - 1));
        }
      }
    }
  }

  // All retries exhausted
  return {
    gstin,
    status: 'ERROR',
    error: lastError?.message || 'Unknown error after all retries.',
  };
}

module.exports = { searchGstin };
