# GST Taxpayer Details Automation Tool

> A Node.js automation tool to log in to the GST Portal of India, solve CAPTCHA once, obtain an Authorization Token, and then search unlimited GST numbers without repeated CAPTCHA challenges.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Prerequisites](#prerequisites)
- [Project Structure](#project-structure)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage](#usage)
  - [Single GST Number Lookup](#single-gst-number-lookup)
  - [Bulk GST Number Lookup](#bulk-gst-number-lookup)
  - [CSV Input Mode](#csv-input-mode)
- [How It Works](#how-it-works)
- [GST Number Details Returned](#gst-number-details-returned)
- [Output Formats](#output-formats)
- [Error Handling](#error-handling)
- [Rate Limiting & Best Practices](#rate-limiting--best-practices)
- [Dependencies](#dependencies)
- [Troubleshooting](#troubleshooting)
- [Disclaimer](#disclaimer)

---

## Overview

This tool automates the process of fetching GST taxpayer details from the **GST Portal of India** (`https://www.gst.gov.in`). Instead of solving a CAPTCHA every single time you search, the tool:

1. Launches a browser (via Puppeteer), navigates to the GST Portal login page.
2. Prompts you **once** to enter your Username, Password, and manually solve the CAPTCHA.
3. Logs you in and captures the **Authorization Token** (Bearer Token) from the session.
4. Uses that token to call the GST Portal's internal API for **unlimited GST number searches** without any further CAPTCHA.
5. Returns full taxpayer details for each GSTIN — including validity status, business name, registration type, address, filing status, and more.

---

## Features

- **One-time Login with CAPTCHA** — You solve the CAPTCHA just once; the session token is reused for all subsequent searches.
- **Authorization Token Capture** — Automatically intercepts and stores the Bearer Token from the authenticated session.
- **Infinite Searches** — After login, search as many GST numbers as you want without hitting another CAPTCHA.
- **Bulk / Batch Lookup** — Pass an array of GSTINs or a `.csv` / `.txt` file; results for all are returned together.
- **Validity Check** — Each GSTIN is checked and flagged as `VALID`, `INVALID`, `CANCELLED`, or `SUSPENDED`.
- **Complete Taxpayer Details** — Business name, trade name, state, address, registration type, nature of business, filing status, and more.
- **Multiple Output Formats** — Print to console, save as JSON, or export as CSV.
- **Auto Token Refresh** — Detects token expiry and re-authenticates automatically (optional).

---

## Prerequisites

Before running this project, make sure you have the following installed:

- **Node.js** v18 or higher — [Download](https://nodejs.org/)
- **npm** v9 or higher (comes with Node.js)
- **Google Chrome** or **Chromium** (used by Puppeteer)
- A valid **GST Portal account** (`https://www.gst.gov.in`) — Username and Password

---

## Project Structure

```
gst-automation/
├── src/
│   ├── index.js              # Entry point — CLI runner
│   ├── auth/
│   │   ├── login.js          # Puppeteer login + CAPTCHA flow
│   │   └── tokenManager.js   # Capture, store, refresh Bearer Token
│   ├── gst/
│   │   ├── search.js         # Single GSTIN search via API
│   │   └── bulkSearch.js     # Batch search with concurrency control
│   ├── utils/
│   │   ├── inputParser.js    # Parse CLI args, arrays, CSV/TXT files
│   │   ├── outputFormatter.js# Format and export results (JSON, CSV)
│   │   └── logger.js         # Colored console logging
│   └── config/
│       └── config.js         # Base URLs, timeouts, output settings
├── input/
│   └── gstins.csv            # (Optional) Bulk input file — one GSTIN per line
├── output/
│   └── results.json          # Auto-generated results (created at runtime)
├── .env                      # Your credentials (never commit this!)
├── .env.example              # Template for .env file
├── .gitignore
├── package.json
└── README.md
```

---

## Installation

**Step 1 — Clone or download the repository:**

```bash
git clone https://github.com/your-username/gst-automation.git
cd gst-automation
```

**Step 2 — Install dependencies:**

```bash
npm install
```

**Step 3 — Set up your credentials:**

```bash
cp .env.example .env
```

Then open `.env` and fill in your GST Portal credentials (see [Configuration](#configuration) below).

---

## Configuration

Edit the `.env` file in the root of the project:

```env
# ─── GST Portal Credentials ───────────────────────────────────
GST_USERNAME=your_gst_portal_username
GST_PASSWORD=your_gst_portal_password

# ─── Browser Settings ─────────────────────────────────────────
HEADLESS=false          # false = show browser window (needed for CAPTCHA)
BROWSER_TIMEOUT=60000   # milliseconds to wait for page load

# ─── Search Settings ──────────────────────────────────────────
CONCURRENCY=3           # Number of parallel GST searches (keep low to avoid rate limits)
DELAY_BETWEEN_REQUESTS=1000   # Delay in ms between each API call

# ─── Output Settings ──────────────────────────────────────────
OUTPUT_FORMAT=json      # Options: json | csv | both
OUTPUT_DIR=./output     # Directory where result files are saved
```

> **Security Note:** Never commit your `.env` file. It is already listed in `.gitignore`. Keep your credentials private.

---

## Usage

### Single GST Number Lookup

Search for a single GSTIN directly from the command line:

```bash
node src/index.js --gstin 27AAPFU0939F1ZV
```

### Bulk GST Number Lookup

Pass multiple GSTINs separated by commas:

```bash
node src/index.js --gstin 27AAPFU0939F1ZV,07AAGCB4109H1Z0,19AABCT3518Q1Z8
```

### CSV Input Mode

Create a file at `input/gstins.csv` (one GSTIN per line, no header required):

```
27AAPFU0939F1ZV
07AAGCB4109H1Z0
19AABCT3518Q1Z8
29AAGCB4109H1Z1
06AAACE4274D1ZY
```

Then run:

```bash
node src/index.js --file input/gstins.csv
```

You can also point to a plain `.txt` file (same format — one GSTIN per line):

```bash
node src/index.js --file input/gstins.txt
```

### All CLI Options

```
Options:
  --gstin <value>     Single GSTIN or comma-separated list of GSTINs
  --file  <path>      Path to a .csv or .txt file with GSTINs (one per line)
  --out   <path>      Override the output file path (default: ./output/results.json)
  --format <value>    Output format: json | csv | both  (default: from .env)
  --no-save           Print results to console only; do not save to file
  --help              Show this help message
```

---

## How It Works

```
┌─────────────────────────────────────────────────────────────┐
│                        STARTUP                              │
│  1. Read credentials from .env                              │
│  2. Launch Chromium browser (visible window)                │
│  3. Navigate to https://www.gst.gov.in/user/login           │
└───────────────────────┬─────────────────────────────────────┘
                        │
                        ▼
┌─────────────────────────────────────────────────────────────┐
│                   ONE-TIME LOGIN                             │
│  4. Auto-fill Username and Password fields                  │
│  5. PAUSE — You manually solve the CAPTCHA in the browser   │
│  6. Tool detects login success automatically                │
│  7. Intercept network requests → Extract Bearer Token       │
│  8. Store token in memory (+ optional file cache)           │
└───────────────────────┬─────────────────────────────────────┘
                        │
                        ▼
┌─────────────────────────────────────────────────────────────┐
│                  UNLIMITED GST SEARCH                        │
│  9. For each GSTIN in your list:                            │
│     a. Call GST Portal API with Authorization: Bearer <tok> │
│     b. Parse the JSON response                              │
│     c. Extract taxpayer details                             │
│     d. Flag GSTIN as VALID / INVALID / CANCELLED etc.      │
│ 10. Collect all results                                     │
│ 11. Save output as JSON and/or CSV                          │
└─────────────────────────────────────────────────────────────┘
```

The key insight is that after a successful login, the GST Portal issues a session token that is valid for a period of time. This tool captures that token from the browser's network requests and reuses it for direct API calls — bypassing the need for CAPTCHA on every search.

---

## GST Number Details Returned

For each valid GSTIN, the tool returns the following fields:

| Field | Description |
|---|---|
| `gstin` | The GST Identification Number searched |
| `status` | `VALID`, `INVALID`, `CANCELLED`, `SUSPENDED` |
| `tradeName` | Trade name of the business |
| `legalName` | Legal name of the entity |
| `registrationDate` | Date of GST registration |
| `cancellationDate` | Date of cancellation (if applicable) |
| `constitutionOfBusiness` | E.g., Proprietorship, Private Ltd, LLP |
| `taxpayerType` | Regular, Composition, ISD, etc. |
| `gstinStatus` | Active / Inactive |
| `lastUpdated` | Date of last information update on portal |
| `principalPlaceOfBusiness` | Full address of principal place |
| `additionalPlacesOfBusiness` | Array of additional business addresses |
| `natureOfBusiness` | List of business activities |
| `filingStatus` | Recent return filing status (GSTR-1, GSTR-3B) |
| `stateJurisdiction` | State-level tax office |
| `centralJurisdiction` | Central tax office jurisdiction |

### Sample Output (JSON)

```json
{
  "gstin": "27AAPFU0939F1ZV",
  "status": "VALID",
  "tradeName": "EXAMPLE TRADERS",
  "legalName": "EXAMPLE PRIVATE LIMITED",
  "registrationDate": "01/07/2017",
  "constitutionOfBusiness": "Private Limited Company",
  "taxpayerType": "Regular",
  "gstinStatus": "Active",
  "principalPlaceOfBusiness": {
    "address": "123, Industrial Area, Andheri East",
    "city": "Mumbai",
    "state": "Maharashtra",
    "pincode": "400069"
  },
  "natureOfBusiness": ["Wholesale Business", "Retail Business"],
  "filingStatus": {
    "GSTR1": "Filed",
    "GSTR3B": "Filed"
  }
}
```

---

## Output Formats

**JSON output** (`output/results.json`):

```json
[
  { "gstin": "27AAPFU0939F1ZV", "status": "VALID", "legalName": "...", ... },
  { "gstin": "INVALIDGSTIN123", "status": "INVALID", "error": "GSTIN not found" },
  { "gstin": "07AAGCB4109H1Z0", "status": "VALID", "legalName": "...", ... }
]
```

**CSV output** (`output/results.csv`):

```
GSTIN,Status,LegalName,TradeName,RegistrationDate,State,TaxpayerType,...
27AAPFU0939F1ZV,VALID,EXAMPLE PVT LTD,EXAMPLE TRADERS,01/07/2017,Maharashtra,Regular,...
INVALIDGSTIN123,INVALID,,,,,,
```

---

## Error Handling

The tool handles the following error scenarios gracefully:

| Scenario | Behavior |
|---|---|
| Invalid GSTIN format | Marked as `FORMAT_ERROR` without making an API call |
| GSTIN not found on portal | Marked as `INVALID` with error message |
| Cancelled GSTIN | Returns full details with status `CANCELLED` |
| Token expired mid-session | Auto re-authenticates (browser re-opens for CAPTCHA) |
| Network timeout | Retries up to 3 times with exponential backoff |
| GST Portal down / 5xx error | Logs error, skips GSTIN, continues with remaining |
| Login failure | Throws a clear error with instructions |

---

## Rate Limiting & Best Practices

- Keep `CONCURRENCY` at `3` or lower. The GST Portal may throttle or block IPs that make too many requests in a short time.
- Set `DELAY_BETWEEN_REQUESTS` to at least `1000ms` (1 second) between each call.
- For very large batches (500+ GSTINs), split into smaller files and run in separate sessions.
- The Authorization Token typically remains valid for **30–60 minutes**. If you are searching a very large list, the tool will detect expiry and prompt for a new CAPTCHA automatically.
- Avoid running multiple instances of this tool simultaneously from the same account.

---

## Dependencies

| Package | Purpose |
|---|---|
| `puppeteer` | Browser automation for login and CAPTCHA flow |
| `axios` | HTTP client for GST Portal API calls |
| `dotenv` | Load credentials from `.env` file |
| `csv-parse` | Parse CSV input files |
| `csv-stringify` | Generate CSV output files |
| `chalk` | Colored terminal output |
| `cli-progress` | Progress bar for bulk searches |
| `p-limit` | Control concurrency for parallel requests |
| `commander` | CLI argument parsing |

Install all at once:

```bash
npm install puppeteer axios dotenv csv-parse csv-stringify chalk cli-progress p-limit commander
```

---

## Troubleshooting

**Browser doesn't open / Puppeteer error:**
Make sure you have Chrome installed. Run `npx puppeteer browsers install chrome` if needed.

**Login page does not load:**
Check your internet connection and confirm `https://www.gst.gov.in` is accessible from your machine.

**CAPTCHA window closes before I can solve it:**
Increase `BROWSER_TIMEOUT` in your `.env` file (e.g., set to `120000` for 2 minutes).

**Token expired error during bulk search:**
The tool will automatically re-open the browser and ask you to solve the CAPTCHA again. Keep the browser window accessible during long runs.

**All GSTINs returning INVALID:**
This usually means the Authorization Token was not captured correctly. Restart the tool and ensure you complete the login fully before the tool proceeds.

**Rate limit / IP blocked:**
Increase `DELAY_BETWEEN_REQUESTS` and reduce `CONCURRENCY`. Wait a few minutes before retrying.

---

## Disclaimer

This tool is intended for **personal and internal business use only** — for example, verifying your own vendors' GST registrations. It automates access to publicly available taxpayer information on the official GST Portal using your own authenticated account.

- Do **not** use this tool for any unauthorized, commercial data scraping, or mass surveillance of businesses.
- You are responsible for complying with the **GST Portal Terms of Use** and all applicable Indian laws including the **IT Act, 2000**.
- The author takes no responsibility for misuse of this tool or any consequences arising from its use.
- GST Portal structure and APIs may change over time, which could break functionality. Always use the latest version of this tool.
