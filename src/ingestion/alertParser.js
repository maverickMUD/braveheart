/**
 * alertParser.js — Track 2: VinSolutions Email Pipeline
 *
 * Detects CRM/notification emails and extracts the REAL customer contact info
 * so drafts can be addressed to the customer, not the CRM system address.
 *
 * Supported sources:
 *   • VinSolutions lead notifications  (noreply@vinsolutions.com, etc.)
 *   • Medallia survey alerts           (noreply@medallia.com, etc.)
 *   • DealerSocket lead notifications
 *   • Any email whose subject signals a new lead / CRM alert
 *
 * Usage:
 *   const { parseAlert } = require('./alertParser');
 *   const info = parseAlert(email);  // null if not a parseable alert
 *   if (info?.customerEmail) { ... }
 */

'use strict';

// ─── Sender / Subject detection ───────────────────────────────────────────────

const ALERT_FROM_PATTERNS = [
  'vinsolutions',
  'medallia',
  'dealersocket',
  'coxautomotive',
  'motosnap',       // VinSolutions lead notifications come via Motosnap
  'autotrader',     // AutoTrader wallet leads / lead reminders
  'dealerleads',    // AutoTrader's dealerleads@autotrader.com
  'cars.com',       // Cars.com leads
  'truecar',        // TrueCar leads
  'carsguru',       // CarGurus leads
  'cargurus',
];

const ALERT_SUBJECT_PATTERNS = [
  /new\s+(?:internet\s+)?lead/i,
  /internet\s+lead/i,
  /crm\s+alert/i,
  /new\s+inquiry/i,
  /new\s+up/i,
  /lead\s+assignment/i,
  /customer\s+inquiry/i,
  /online\s+inquiry/i,
  /website\s+lead/i,
  /new\s+contact/i,
  /survey\s+alert/i,
  /dissatisfied\s+customer/i,
  /low\s+satisfaction/i,
  /wallet\s+lead/i,            // AutoTrader Wallet Lead
  /wallet\s+text\s+lead/i,    // AutoTrader Wallet Text Lead
  /lead\s+process\s+completed/i, // Motosnap/VinSolutions
  /shopper\s+lead/i,           // AutoTrader follow-up reminders
  /follow.up\s+reminder/i,
];

function isAlertEmail(email) {
  const from = (email.from_address ?? '').toLowerCase();
  const subject = email.subject ?? '';

  if (ALERT_FROM_PATTERNS.some(p => from.includes(p))) return true;
  if (ALERT_SUBJECT_PATTERNS.some(p => p.test(subject))) return true;
  return false;
}

// ─── Field extractors ─────────────────────────────────────────────────────────

/**
 * Pull the customer's email address out of the notification body.
 * VinSolutions formats vary by template but these patterns cover the main ones.
 */
function extractCustomerEmail(body) {
  const patterns = [
    // AutoTrader: "E-Mail Address: foo@bar.com"
    /e-?mail\s+address[\s:]+([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i,
    // "Email: foo@bar.com" / "Customer Email: ..."
    /(?:customer\s+)?e[-\s]?mail(?:\s+address)?[\s:]+([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i,
    // Bare email on its own line after a label
    /^[\t ]*(?:email|e-mail)[\t ]*:[\t ]*([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})[\t ]*$/im,
    // mailto: links (after HTML stripping)
    /mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i,
  ];

  for (const re of patterns) {
    const m = body.match(re);
    if (m?.[1]) {
      const email = m[1].trim().toLowerCase();
      // AutoTrader sometimes has "Customer did not specify" instead of an address
      if (email.includes('did not') || email.includes('not specified') || email.length < 5) continue;
      return email;
    }
  }
  return null;
}

/** Pull the customer's display name. */
function extractCustomerName(body) {
  // All patterns stop at end-of-line to avoid bleeding into the next field
  const patterns = [
    /(?:customer(?:'s)?\s+name|name\s+of\s+customer|contact\s+name|name)[\s:]+([A-Z][a-záéíóúñ]+(?:\s+[A-Z][a-záéíóúñ]+)+)[^\S\n]*(?:\n|$)/i,
    /(?:from|submitted\s+by)[\s:]+([A-Z][a-záéíóúñ]+(?:\s+[A-Z][a-záéíóúñ]+)+)[^\S\n]*(?:\n|$)/i,
    /^[\t ]*customer[\t ]*:[\t ]*([A-Z][a-z]+ [A-Z][a-z]+)[^\S\n]*(?:\n|$)/im,
  ];

  for (const re of patterns) {
    const m = body.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

/** Pull a US phone number from the body. */
function extractPhone(body) {
  const patterns = [
    // Motosnap: "Eve Phone: (561) 310-8050" or "Day Phone: (561) 310-8050"
    /(?:eve|day|evening|daytime|home|work)?\s*phone[\s:]+(\(?\d{3}\)?[\s\-.]?\d{3}[\s\-.]?\d{4})/i,
    // AutoTrader / generic: "Phone: 954-552-1355"
    /(?:phone|cell|mobile|telephone|ph|tel)(?:\s+(?:number|#))?[\s:]+([+1]?[\s\-.]?\(?\d{3}\)?[\s\-.]?\d{3}[\s\-.]?\d{4})/i,
    /^[\t ]*(?:phone|cell|mobile)[\t ]*:[\t ]*([\d\s\-().+]{10,18})[\t ]*$/im,
  ];

  for (const re of patterns) {
    const m = body.match(re);
    if (m?.[1]) {
      const digits = m[1].replace(/\D/g, '');
      if (digits.length >= 10) return m[1].trim();
    }
  }
  return null;
}

/** Pull the vehicle of interest. */
function extractVehicle(body, subject) {
  // 1. AutoTrader subject line: "Wallet Lead: Autotrader Vehicle: 2020 Ford Transit 250 - Owner"
  if (subject) {
    const sm = subject.match(/(?:autotrader\s+)?vehicle[\s:]+([^-]+?)(?:\s+-\s+Owner|\s+-\s+|$)/i);
    if (sm?.[1] && sm[1].trim().length > 3) return sm[1].trim();
  }

  // 2. Medallia format: "Model Year: 2014  Model Name: MAZDA CX-5"
  const medalYearM = body.match(/model\s+year[\s:]+(\d{4})/i);
  const medalNameM = body.match(/model\s+name[\s:]+([^\n]+)/i);
  if (medalYearM && medalNameM) return `${medalYearM[1]} ${medalNameM[1].trim()}`;
  if (medalNameM) return medalNameM[1].trim();

  // 3. Motosnap HTML table: Make/Model/Year each on their own line after cell stripping
  const makeM  = body.match(/\bMake[\s:]+([A-Za-z][A-Za-z\-]+)/i);
  const modelM = body.match(/\bModel[\s:]+([A-Za-z0-9][A-Za-z0-9\- ]+?)(?:\s*\n|\s*Year|\s*Stock|\s*VIN)/i);
  const yrM    = body.match(/\bYear[\s:]+(\d{4})/i);
  if (makeM && modelM) return [yrM?.[1], makeM[1].trim(), modelM[1].trim()].filter(Boolean).join(' ');
  if (makeM && yrM)    return `${yrM[1]} ${makeM[1].trim()}`;

  // 4. "Vehicle of Interest: [value]" — only if value is not a nested field label
  const voiM = body.match(/vehicle\s+of\s+interest[\s:]+([A-Za-z0-9][A-Za-z0-9 \-,]+)/i);
  if (voiM?.[1] && !/(make|model|year|stock|vin)[\s:]/i.test(voiM[1])) return voiM[1].trim();

  // 5. Year + brand + model inline: "2024 Mazda CX-5"
  const inlineM = body.match(/\b((?:19|20)\d{2}\s+(?:Mazda|Ford|Chevrolet|Chevy|GMC|Dodge|Ram|Jeep|Chrysler|Toyota|Honda|Hyundai|Kia|Nissan|Subaru|Volkswagen|VW|BMW|Mercedes|Audi)\s+[A-Za-z0-9\-]+(?:\s+[A-Za-z0-9\-]+)?)/i);
  if (inlineM) return inlineM[1].trim();

  return null;
}

/** Pull the customer's message / comments. */
function extractComments(body) {
  const patterns = [
    /(?:comments?|message|notes?|customer\s+comments?|customer\s+message)[\s:]+(.+?)(?:\n\n|$)/is,
    /(?:additional\s+(?:info|information|notes?))[\s:]+(.+?)(?:\n\n|$)/is,
  ];

  for (const re of patterns) {
    const m = body.match(re);
    if (m?.[1]) {
      const text = m[1].trim();
      return text.length > 0 ? text.slice(0, 600) : null;
    }
  }
  return null;
}

/** Pull the Medallia alert type ("SERVICE LOW SCORE", "Vehicle Not Fixed", etc.) */
function extractAlertType(body) {
  const m = body.match(/alert\s+name[\s:]+(.+?)(?:\n|$)/i);
  return m ? m[1].trim() : null;
}

/** Pull a Medallia-style survey score (0–10) if present. */
function extractSurveyScore(body) {
  // "LTR 0-6" means likelihood-to-return score between 0 and 6 — treat as low (use upper bound)
  const ltr = body.match(/ltr\s+(\d{1,2})\s*[-–]\s*(\d{1,2})/i);
  if (ltr) return parseInt(ltr[1], 10); // return the lower bound (worst case)

  const m = body.match(/(?:score|rating|satisfaction)[:\s]+(\d{1,2})\s*(?:\/\s*10|out\s+of\s+10)?/i);
  return m ? parseInt(m[1], 10) : null;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Parses a CRM notification email and returns extracted customer info.
 * Returns null if:
 *   • The email doesn't look like a CRM/alert notification, OR
 *   • No customer email address could be found (not actionable)
 *
 * @param {object} email — row from the emails table
 * @returns {object|null}
 */
function parseAlert(email) {
  if (!isAlertEmail(email)) return null;

  // Normalize Windows CRLF → LF so all regex patterns work consistently
  const body = (email.body_text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const customerEmail  = extractCustomerEmail(body);
  const customerName   = extractCustomerName(body);
  const phone          = extractPhone(body);
  const vehicle        = extractVehicle(body, email.subject);
  const comments       = extractComments(body);
  const surveyScore    = extractSurveyScore(body);
  const alertType      = extractAlertType(body);

  const isMedallia = (email.from_address ?? '').toLowerCase().includes('medallia') ||
    /survey|satisfaction|alert.*ltr/i.test(email.subject ?? '');

  // No customer email — surface as a flag when we have enough info to act on
  // (Medallia always, or any lead source where we have name + phone)
  if (!customerEmail) {
    const hasMinInfo = customerName && (phone || isMedallia);
    if (hasMinInfo) {
      return {
        customerEmail: null,
        customerName,
        phone,
        vehicle,
        comments,
        surveyScore,
        alertType,
        isMedallia,
        requiresLookup: true,   // no email — look up customer or call directly
        sourceEmail: email.from_address,
      };
    }
    return null; // Nothing actionable
  }

  return {
    customerEmail,
    customerName,
    phone,
    vehicle,
    comments,
    surveyScore,
    alertType,
    isMedallia,
    requiresLookup: false,
    sourceEmail: email.from_address,
  };
}

/**
 * Returns true if this email is a CRM notification worth actioning —
 * either a draftable lead (has customer email) or a Medallia service alert
 * (no email, but shows as a service recovery flag in the dashboard).
 */
function isActionableAlert(email) {
  return parseAlert(email) !== null;
}

module.exports = { parseAlert, isActionableAlert, isAlertEmail };
