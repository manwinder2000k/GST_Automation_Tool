'use strict';

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const XLSX = require('xlsx');
const config = require('../config/config');
const logger = require('./logger');

/**
 * Validate a single GSTIN string against the official format.
 * @param {string} gstin
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateGstin(gstin) {
  if (!gstin || typeof gstin !== 'string') {
    return { valid: false, reason: 'Empty or non-string value' };
  }
  const trimmed = gstin.trim().toUpperCase();
  if (trimmed.length !== 15) {
    return { valid: false, reason: `Length must be 15 characters (got ${trimmed.length})` };
  }
  if (!config.gstinRegex.test(trimmed)) {
    return { valid: false, reason: 'Does not match GSTIN pattern (e.g. 27AAPFU0939F1ZV)' };
  }
  return { valid: true };
}

/**
 * Parse a comma-separated string of GSTINs.
 * Returns an object with valid and invalid lists.
 * @param {string} raw  e.g. "27AAPFU0939F1ZV,07AAGCB4109H1Z0"
 * @returns {{ valid: string[], invalid: Array<{gstin: string, reason: string}> }}
 */
function parseGstins(raw) {
  const parts = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const valid = [];
  const invalid = [];

  for (const gstin of parts) {
    const result = validateGstin(gstin);
    if (result.valid) {
      valid.push(gstin);
    } else {
      invalid.push({ gstin, reason: result.reason });
    }
  }

  return { valid, invalid };
}

/**
 * Header values that should be skipped (case-insensitive comparison after toUpperCase).
 */
const HEADER_VALUES = new Set(['GSTIN', 'GST NUMBER', 'GST NO', 'GSTIN/UIN', 'GST', 'UIN']);

/**
 * Parse a file containing GSTINs.
 *
 * Supported formats:
 *  - .csv  — parsed with csv-parse (one GSTIN per row, first column)
 *  - .xlsx / .xls — parsed with the xlsx library (scans all sheets, all columns)
 *  - .txt  — plain text, one GSTIN per line
 *
 * Lines/cells starting with '#' are treated as comments and skipped.
 * Header rows containing words like "GSTIN" are auto-detected and skipped.
 *
 * @param {string} filePath
 * @returns {{ valid: string[], invalid: Array<{gstin: string, reason: string}> }}
 */
function parseFile(filePath) {
  const absPath = path.resolve(filePath);

  if (!fs.existsSync(absPath)) {
    throw new Error(`Input file not found: ${absPath}`);
  }

  const ext = path.extname(absPath).toLowerCase();
  let lines = [];

  if (ext === '.xlsx' || ext === '.xls') {
    // ── Excel file ──────────────────────────────────────────────────────────
    lines = parseExcelFile(absPath);
  } else if (ext === '.csv') {
    // ── CSV file ────────────────────────────────────────────────────────────
    const content = fs.readFileSync(absPath, 'utf-8');
    const records = parse(content, {
      skip_empty_lines: true,
      trim: true,
      comment: '#',
    });
    for (const row of records) {
      // Each row is an array; take the first column
      const cell = (row[0] || '').trim().toUpperCase();
      if (HEADER_VALUES.has(cell)) continue;
      if (cell) lines.push(cell);
    }
  } else {
    // ── Plain text ──────────────────────────────────────────────────────────
    const content = fs.readFileSync(absPath, 'utf-8');
    lines = content
      .split(/\r?\n/)
      .map((l) => l.trim().toUpperCase())
      .filter((l) => l && !l.startsWith('#'));
    lines = lines.filter((l) => !HEADER_VALUES.has(l));
  }

  logger.info(`Parsed ${lines.length} GSTIN(s) from ${path.basename(absPath)}`);

  const valid = [];
  const invalid = [];

  for (const gstin of lines) {
    const result = validateGstin(gstin);
    if (result.valid) {
      valid.push(gstin);
    } else {
      invalid.push({ gstin, reason: result.reason });
    }
  }

  return { valid, invalid };
}

/**
 * Parse an Excel workbook (.xlsx / .xls) and extract all GSTIN-like values.
 *
 * Scans every sheet, every row, every cell. Any cell whose trimmed uppercase
 * value matches the 15-character GSTIN pattern is collected.
 *
 * @param {string} absPath  Absolute path to the Excel file
 * @returns {string[]}      Array of uppercase GSTIN strings
 */
function parseExcelFile(absPath) {
  const workbook = XLSX.readFile(absPath);
  const gstins = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    // Convert sheet to an array of arrays (each row = array of cell values)
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

    for (const row of rows) {
      for (const cell of row) {
        const val = String(cell).trim().toUpperCase();
        if (!val || HEADER_VALUES.has(val)) continue;
        // Quick length check before the regex
        if (val.length === 15 && config.gstinRegex.test(val)) {
          gstins.push(val);
        }
      }
    }
  }

  return gstins;
}

module.exports = { parseGstins, parseFile, validateGstin };
