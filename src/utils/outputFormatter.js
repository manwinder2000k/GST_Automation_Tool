'use strict';

const fs = require('fs');
const path = require('path');
const { stringify } = require('csv-stringify/sync');
const XLSX = require('xlsx');
const chalk = require('chalk');
const logger = require('./logger');

// CSV column definitions — order matches README table
const CSV_COLUMNS = [
  { key: 'gstin',                  header: 'GSTIN' },
  { key: 'status',                 header: 'Status' },
  { key: 'legalName',              header: 'Legal Name' },
  { key: 'tradeName',              header: 'Trade Name' },
  { key: 'registrationDate',       header: 'Registration Date' },
  { key: 'cancellationDate',       header: 'Cancellation Date' },
  { key: 'constitutionOfBusiness', header: 'Constitution' },
  { key: 'taxpayerType',           header: 'Taxpayer Type' },
  { key: 'gstinStatus',            header: 'GSTIN Status' },
  { key: 'lastUpdated',            header: 'Last Updated' },
  { key: 'state',                  header: 'State' },
  { key: 'principalAddress',       header: 'Principal Address' },
  { key: 'natureOfBusiness',       header: 'Nature of Business' },
  { key: 'gstr1Status',            header: 'GSTR-1 Status' },
  { key: 'gstr3bStatus',           header: 'GSTR-3B Status' },
  { key: 'stateJurisdiction',      header: 'State Jurisdiction' },
  { key: 'centralJurisdiction',    header: 'Central Jurisdiction' },
  { key: 'error',                  header: 'Error' },
];

/**
 * Flatten a result object into a CSV-ready row.
 * @param {object} result
 * @returns {object}
 */
function flattenResult(result) {
  const row = {};
  for (const col of CSV_COLUMNS) {
    let val = result[col.key];
    if (Array.isArray(val)) {
      val = val.join('; ');
    } else if (val === null || val === undefined) {
      val = '';
    }
    row[col.header] = val;
  }
  return row;
}

/**
 * Ensure output directory exists.
 * @param {string} dir
 */
function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Save results as JSON.
 * @param {object[]} results
 * @param {string} filePath
 */
function toJson(results, filePath) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(results, null, 2), 'utf-8');
  logger.success(`JSON saved → ${filePath}`);
}

/**
 * Save results as CSV.
 * @param {object[]} results
 * @param {string} filePath
 */
function toCsv(results, filePath) {
  ensureDir(path.dirname(filePath));
  const headers = CSV_COLUMNS.map((c) => c.header);
  const rows = results.map(flattenResult);
  const csv = stringify(rows, {
    header: true,
    columns: headers,
  });
  fs.writeFileSync(filePath, csv, 'utf-8');
  logger.success(`CSV saved → ${filePath}`);
}

/**
 * Save results as an Excel workbook (.xlsx).
 * @param {object[]} results
 * @param {string} filePath
 */
function toExcel(results, filePath) {
  ensureDir(path.dirname(filePath));
  const headers = CSV_COLUMNS.map((c) => c.header);
  const rows = results.map(flattenResult);
  // Build array-of-arrays: header row + data rows
  const data = [headers, ...rows.map((r) => headers.map((h) => r[h] || ''))];
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'GST Results');
  XLSX.writeFile(wb, filePath);
  logger.success(`Excel saved → ${filePath}`);
}

/**
 * Print results as a formatted table to the console.
 * @param {object[]} results
 */
function printTable(results) {
  if (results.length === 0) {
    logger.warn('No results to display.');
    return;
  }

  const colWidths = { gstin: 17, status: 12, legalName: 35, tradeName: 30, state: 20 };

  const pad = (str, len) => String(str || '').padEnd(len).slice(0, len);
  const header = [
    pad('GSTIN',       colWidths.gstin),
    pad('Status',      colWidths.status),
    pad('Legal Name',  colWidths.legalName),
    pad('Trade Name',  colWidths.tradeName),
    pad('State',       colWidths.state),
  ].join('  ');

  const divider = '─'.repeat(header.length);

  process.stdout.write('\n' + chalk.cyan(divider) + '\n');
  process.stdout.write(chalk.cyan.bold(header) + '\n');
  process.stdout.write(chalk.cyan(divider) + '\n');

  for (const r of results) {
    const statusColor =
      r.status === 'VALID'     ? chalk.green :
      r.status === 'CANCELLED' ? chalk.yellow :
      r.status === 'SUSPENDED' ? chalk.magenta :
      chalk.red;

    const row = [
      pad(r.gstin,      colWidths.gstin),
      statusColor(pad(r.status,    colWidths.status)),
      pad(r.legalName,  colWidths.legalName),
      pad(r.tradeName,  colWidths.tradeName),
      pad(r.state,      colWidths.state),
    ].join('  ');

    process.stdout.write(row + '\n');
  }

  process.stdout.write(chalk.cyan(divider) + '\n');

  const valid     = results.filter((r) => r.status === 'VALID').length;
  const invalid   = results.filter((r) => r.status === 'INVALID').length;
  const cancelled = results.filter((r) => r.status === 'CANCELLED').length;
  const formatErr = results.filter((r) => r.status === 'FORMAT_ERROR').length;

  process.stdout.write(
    `\n  Total: ${results.length}  ` +
    chalk.green(`Valid: ${valid}  `) +
    chalk.red(`Invalid: ${invalid}  `) +
    chalk.yellow(`Cancelled: ${cancelled}  `) +
    chalk.red(`Format Error: ${formatErr}`) +
    '\n\n',
  );
}

/**
 * Save results in one or more formats based on config.
 * @param {object[]} results
 * @param {{ format: string, dir: string, jsonFile: string, csvFile: string }} outputConfig
 * @param {string} [outOverride]  Optional path override for the output file
 */
function saveResults(results, outputConfig, outOverride) {
  const fmt = outputConfig.format;

  if (fmt === 'json' || fmt === 'both') {
    const fp = outOverride || path.join(outputConfig.dir, outputConfig.jsonFile);
    toJson(results, fp);
  }
  if (fmt === 'csv' || fmt === 'both') {
    const fp = outOverride
      ? outOverride.replace(/\.json$/i, '.csv')
      : path.join(outputConfig.dir, outputConfig.csvFile);
    toCsv(results, fp);
  }
  if (fmt === 'excel' || fmt === 'both') {
    const xlsxFile = (outputConfig.csvFile || 'results.csv').replace(/\.csv$/i, '.xlsx');
    const fp = outOverride
      ? outOverride.replace(/\.(json|csv)$/i, '.xlsx')
      : path.join(outputConfig.dir, xlsxFile);
    toExcel(results, fp);
  }
}

module.exports = { toJson, toCsv, toExcel, printTable, saveResults };
