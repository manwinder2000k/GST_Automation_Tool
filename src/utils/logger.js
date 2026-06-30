'use strict';

const chalk = require('chalk');

const LEVELS = {
  debug: { label: 'DEBUG', color: chalk.gray },
  info:  { label: 'INFO ', color: chalk.cyan },
  success: { label: 'OK   ', color: chalk.green },
  warn:  { label: 'WARN ', color: chalk.yellow },
  error: { label: 'ERROR', color: chalk.red.bold },
};

let _debugEnabled = process.env.DEBUG === 'true';

/**
 * Enable or disable debug-level output.
 * @param {boolean} val
 */
function setDebug(val) {
  _debugEnabled = Boolean(val);
}

/**
 * Core log function.
 * @param {'debug'|'info'|'success'|'warn'|'error'} level
 * @param {string} message
 * @param {any} [extra]
 */
function log(level, message, extra) {
  if (level === 'debug' && !_debugEnabled) return;
  const { label, color } = LEVELS[level] || LEVELS.info;
  const ts = new Date().toTimeString().slice(0, 8);
  const prefix = chalk.dim(`[${ts}]`) + ' ' + color(`[${label}]`);
  const line = `${prefix} ${message}`;
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
  if (extra !== undefined) {
    if (extra instanceof Error) {
      process.stderr.write(chalk.red(`          ${extra.message}`) + '\n');
      if (_debugEnabled && extra.stack) {
        process.stderr.write(chalk.gray(extra.stack) + '\n');
      }
    } else if (typeof extra === 'object') {
      process.stdout.write(chalk.dim(JSON.stringify(extra, null, 2)) + '\n');
    }
  }
}

const logger = {
  debug:   (msg, extra) => log('debug',   msg, extra),
  info:    (msg, extra) => log('info',    msg, extra),
  success: (msg, extra) => log('success', msg, extra),
  warn:    (msg, extra) => log('warn',    msg, extra),
  error:   (msg, extra) => log('error',   msg, extra),
  setDebug,
  /** Print a blank separator line */
  spacer:  () => process.stdout.write('\n'),
  /** Print a prominent section banner */
  banner: (text) => {
    const line = '─'.repeat(60);
    process.stdout.write('\n' + chalk.cyan(line) + '\n');
    process.stdout.write(chalk.cyan.bold(`  ${text}`) + '\n');
    process.stdout.write(chalk.cyan(line) + '\n\n');
  },
};

module.exports = logger;
