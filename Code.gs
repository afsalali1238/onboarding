/**
 * Kasper Client Onboarding Call — Google Apps Script backend
 * ----------------------------------------------------------
 * INTERNAL ONLY. Holds client data and trade documents.
 *
 * Security model
 *  - No doPost / no public endpoint. The page talks to the server only through
 *    google.script.run, which works only for people who passed Google sign-in.
 *  - Every server call checks the signed-in user against ALLOWED_EMAILS
 *    (Script Properties). Anyone else gets "Access denied".
 *  - Files go into one private Drive folder per client. Nothing is shared
 *    publicly; links in the sheet open only for people with folder access.
 *  - The optional alert email carries no documents and no TRN.
 *
 * Setup: see README.md.
 */

const SHEET_NAME = 'Clients';
const LOG_SHEET_NAME = 'Access log';
const ROOT_FOLDER_NAME = 'Kasper Client Onboarding (internal)';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = ['application/pdf', 'image/jpeg', 'image/png'];
const TZ = 'Asia/Dubai';

const COLUMNS = [
  ['submitted_at', 'Saved at'],
  ['ref', 'Reference'],
  ['staff', 'Call by'],
  ['status', 'Status'],
  ['account_type', 'Type'],
  ['call_outcome', 'Call outcome'],
  ['company_name', 'Company'],
  ['legal_name', 'Legal name (licence)'],
  ['contact_name', 'Contact name'],
  ['contact_role', 'Role'],
  ['mobile', 'Mobile'],
  ['email', 'Email'],
  ['emirate', 'Emirate'],
  ['docs_before_call', 'Docs before call'],
  ['trade_license_no', 'Trade licence no.'],
  ['license_emirate', 'Licence issued by'],
  ['license_expiry', 'Licence expiry'],
  ['trade_license', 'Trade licence (file)'],
  ['vat_registered', 'VAT registered'],
  ['trn', 'TRN'],
  ['vat_cert', 'VAT certificate (file)'],
  ['docs_status', 'Documents'],
  ['need_now', 'Current need'],
  ['services', 'Services'],
  ['equipment', 'Equipment'],
  ['vehicles', 'Vehicles'],
  ['frequency', 'How often'],
  ['locations', 'Locations'],
  ['headache', 'Biggest headache'],
  ['orders_by', 'Places orders'],
  ['approver', 'Approves POs / payments'],
  ['explained', 'Platform explained'],
  ['payment_response', 'Payment response'],
  ['monthly_volume', 'Expected monthly volume'],
  ['finance_contact', 'Finance contact'],
  ['fleet_size', 'Fleet size (supplier)'],
  ['coverage', 'Coverage (supplier)'],
  ['supplier_terms', 'Preferred terms (supplier)'],
  ['mulkiya', 'Mulkiya (file)'],
  ['insurance', 'Insurance (file)'],
  ['fleet_list', 'Fleet list (file)'],
  ['other_docs', 'Other documents (files)'],
  ['next_job', 'Job in next 2 weeks'],
  ['next_job_details', 'Next job details'],
  ['next_job_date', 'Next job date'],
  ['next_action', 'Next action'],
  ['follow_up_date', 'Follow-up date'],
  ['notes', 'Notes'],
  ['files_folder', 'Client folder'],
  ['updated_at', 'Last updated'],
];

const FILE_KEYS = ['trade_license', 'vat_cert', 'mulkiya', 'insurance', 'fleet_list', 'other_docs'];
const TEXT_KEYS = ['trn', 'trade_license_no', 'mobile', 'ref'];
const STATUSES = ['Verified', 'Docs missing', 'Credit pending', 'Call back', 'No response', 'Not interested', 'Rejected'];

/* ================= web app ================= */

function doGet() {
  let user;
  try {
    user = authorize_();
  } catch (err) {
    return HtmlService.createHtmlOutput(
      '<div style="font:16px system-ui;padding:48px;max-width:520px">' +
      '<h2>Access denied</h2><p>This is an internal Kasper tool. Sign in with an approved Kasper Google account, ' +
      'or ask the owner to add you.</p></div>')
      .setTitle('Kasper onboarding · access denied');
  }
  const t = HtmlService.createTemplateFromFile('Index');
  t.staff = user;
  return t.evaluate()
    .setTitle('Client onboarding call · Kasper')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  // XFrameOptionsMode stays DEFAULT (no embedding in other sites).
}

/* ================= called from the page ================= */

function saveCall(data) {
  const user = authorize_();
  data = clean_(data);
  validate_(data, true);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getSheet_();
    const now = new Date();
    const ref = 'CL-' + Utilities.formatDate(now, TZ, 'yyMMdd') + '-' + String(sheet.getLastRow()).padStart(4, '0');
    const folder = getClientFolder_(ref + ' ' + (data.company_name || data.contact_name || 'client'));
    const links = saveFiles_(folder, data.files);

    const values = COLUMNS.map(([key]) => {
      switch (key) {
        case 'submitted_at': return now;
        case 'updated_at': return now;
        case 'ref': return ref;
        case 'staff': return user;
        case 'files_folder': return folder.getUrl();
        default:
          if (FILE_KEYS.indexOf(key) > -1) return (links[key] || []).join('\n');
          return toCell_(data[key]);
      }
    });
    sheet.appendRow(safeRow_(values));
    log_(user, 'save', ref);
    notify_(ref, data, user);
    return { ok: true, ref: ref, folder: folder.getUrl(), fileCount: countLinks_(links) };
  } finally {
    lock.releaseLock();
  }
}

/** Look up an existing client to add missing documents or update status. */
function findClient(ref) {
  const user = authorize_();
  ref = String(ref || '').trim().toUpperCase();
  if (!/^CL-\d{6}-\d{4}$/.test(ref)) throw new Error('Reference looks like CL-261215-0001');
  const found = findRow_(ref);
  if (!found) throw new Error('No client with reference ' + ref);
  log_(user, 'lookup', ref);
  const r = found.values;
  const pick = k => r[col_(k) - 1];
  return {
    ref: ref,
    company_name: String(pick('company_name') || ''),
    contact_name: String(pick('contact_name') || ''),
    status: String(pick('status') || ''),
    docs_status: String(pick('docs_status') || ''),
    has: {
      trade_license: !!pick('trade_license'),
      vat_cert: !!pick('vat_cert'),
      mulkiya: !!pick('mulkiya'),
      insurance: !!pick('insurance'),
      fleet_list: !!pick('fleet_list'),
    },
    account_type: String(pick('account_type') || ''),
  };
}

/** Add documents / details to an existing client row. */
function addToClient(ref, data) {
  const user = authorize_();
  data = clean_(data);
  validate_(data, false);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const found = findRow_(String(ref).trim().toUpperCase());
    if (!found) throw new Error('Client not found');
    const sheet = getSheet_();
    const folderUrl = String(found.values[col_('files_folder') - 1] || '');
    const folder = folderFromUrl_(folderUrl) || getClientFolder_(ref);
    const links = saveFiles_(folder, data.files);

    FILE_KEYS.forEach(k => {
      if (!links[k] || !links[k].length) return;
      const c = sheet.getRange(found.row, col_(k));
      const prev = String(c.getValue() || '');
      c.setValue(prev ? prev + '\n' + links[k].join('\n') : links[k].join('\n'));
    });
    ['trade_license_no', 'license_emirate', 'license_expiry', 'vat_registered', 'trn', 'docs_status', 'status', 'next_action', 'follow_up_date']
      .forEach(k => {
        if (data[k] === undefined || data[k] === '') return;
        sheet.getRange(found.row, col_(k)).setValue(toDateIfDate_(k, safeCell_(k, toCell_(data[k]))));
      });
    if (data.notes) {
      const c = sheet.getRange(found.row, col_('notes'));
      const stamp = Utilities.formatDate(new Date(), TZ, 'dd MMM yyyy HH:mm') + ' (' + user + '): ';
      c.setValue(safeCell_('notes', (c.getValue() ? c.getValue() + '\n' : '') + stamp + data.notes));
    }
    sheet.getRange(found.row, col_('updated_at')).setValue(new Date());
    log_(user, 'update', ref);
    return { ok: true, ref: ref, fileCount: countLinks_(links) };
  } finally {
    lock.releaseLock();
  }
}

/* ================= setup (run once from the editor) ================= */

function setup() {
  const me = Session.getEffectiveUser().getEmail();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ALLOWED_EMAILS')) props.setProperty('ALLOWED_EMAILS', me);
  getSheet_();
  getLogSheet_();
  getRootFolder_();
  Logger.log('Ready. Allowed: ' + props.getProperty('ALLOWED_EMAILS'));
  Logger.log('Sheet: ' + SpreadsheetApp.getActive().getUrl());
  Logger.log('Folder: ' + getRootFolder_().getUrl());
}

/** Edit this list, then run it once, to change who can use the form. */
function setAllowedEmails() {
  const emails = [
    Session.getEffectiveUser().getEmail(),
    // 'mohammed@kasperpro.com',
  ];
  PropertiesService.getScriptProperties().setProperty('ALLOWED_EMAILS', emails.join(','));
  Logger.log('Allowed: ' + emails.join(', '));
}

/* ================= access ================= */

function authorize_() {
  const email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  const owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const allowed = String(PropertiesService.getScriptProperties().getProperty('ALLOWED_EMAILS') || owner)
    .toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (!email) throw new Error('Access denied: could not identify your Google account');
  if (allowed.indexOf(email) === -1) {
    try { log_(email, 'DENIED', ''); } catch (e) {}
    throw new Error('Access denied for ' + email);
  }
  return email;
}

/* ================= validation ================= */

function clean_(data) {
  if (!data || typeof data !== 'object') throw new Error('No data received');
  const out = {};
  Object.keys(data).forEach(k => {
    if (!/^[a-z_]{1,40}$/.test(k)) return;
    const v = data[k];
    if (k === 'files') { out.files = v || {}; return; }
    if (Array.isArray(v)) out[k] = v.map(x => String(x).slice(0, 200)).slice(0, 60);
    else if (v === null || v === undefined) out[k] = '';
    else out[k] = String(v).slice(0, 4000).trim();
  });
  out.files = out.files || {};
  return out;
}

function validate_(d, isNew) {
  if (isNew) {
    if (!d.account_type) throw new Error('Choose Customer or Supplier');
    if (!d.contact_name && !d.company_name) throw new Error('Enter the company or contact name');
    if (!d.call_outcome) throw new Error('Choose how the call went');
    if (STATUSES.indexOf(d.status) === -1) throw new Error('Choose a status');
  }
  if (d.trn && !/^\d{15}$/.test(d.trn)) throw new Error('TRN must be 15 digits');
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw new Error('Email looks wrong');
  if (d.mobile && !/^[+\d][\d\s-]{6,19}$/.test(d.mobile)) throw new Error('Mobile looks wrong');
  ['license_expiry', 'next_job_date', 'follow_up_date'].forEach(k => {
    if (d[k] && !/^\d{4}-\d{2}-\d{2}$/.test(d[k])) throw new Error('Bad date: ' + k);
  });
  if (d.status && STATUSES.indexOf(d.status) === -1) throw new Error('Unknown status');
  Object.keys(d.files).forEach(k => {
    if (FILE_KEYS.indexOf(k) === -1) throw new Error('Unknown upload: ' + k);
    const list = Array.isArray(d.files[k]) ? d.files[k] : [d.files[k]];
    if (list.length > 10) throw new Error('Too many files');
    list.forEach(f => {
      if (!f || !f.data) return;
      if (ALLOWED_MIME.indexOf(f.type) === -1) throw new Error(f.name + ': only PDF, JPG or PNG');
    });
  });
}

/* ================= storage ================= */

function saveFiles_(folder, files) {
  const links = {};
  Object.keys(files || {}).forEach(key => {
    const list = Array.isArray(files[key]) ? files[key] : [files[key]];
    list.forEach(f => {
      if (!f || !f.data) return;
      const bytes = Utilities.base64Decode(f.data);
      if (bytes.length > MAX_FILE_BYTES) throw new Error(f.name + ' is larger than 10 MB');
      const safeName = String(f.name || 'file').replace(/[\\/:*?"<>|]/g, '').slice(0, 120);
      const blob = Utilities.newBlob(bytes, f.type, key + ' - ' + safeName);
      const file = folder.createFile(blob);
      (links[key] = links[key] || []).push(file.getUrl());
    });
  });
  return links;
}

function getSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME, 0);
  if (sh.getLastRow() === 0) {
    sh.appendRow(COLUMNS.map(c => c[1]));
    sh.getRange(1, 1, 1, COLUMNS.length).setFontWeight('bold').setBackground('#141518').setFontColor('#FFC400');
    sh.setFrozenRows(1);
    sh.setFrozenColumns(2);
    const rows = sh.getMaxRows() - 1;
    TEXT_KEYS.forEach(k => sh.getRange(2, col_(k), rows, 1).setNumberFormat('@'));
    sh.getRange(2, col_('status'), rows, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(STATUSES).build());
    ['license_expiry', 'next_job_date', 'follow_up_date'].forEach(k =>
      sh.getRange(2, col_(k), rows, 1).setNumberFormat('dd mmm yyyy'));
    sh.getRange(2, col_('submitted_at'), rows, 1).setNumberFormat('dd mmm yyyy hh:mm');
    sh.getRange(2, col_('updated_at'), rows, 1).setNumberFormat('dd mmm yyyy hh:mm');
    // Highlight expired licences.
    const exp = sh.getRange(2, col_('license_expiry'), rows, 1);
    const rule = SpreadsheetApp.newConditionalFormatRule()
      .whenDateBefore(SpreadsheetApp.RelativeDate.TODAY).setBackground('#F8D7DA').setRanges([exp]).build();
    sh.setConditionalFormatRules([rule]);
  }
  return sh;
}

function getLogSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(LOG_SHEET_NAME);
    sh.appendRow(['When', 'Who', 'Action', 'Reference']);
    sh.setFrozenRows(1);
  }
  return sh;
}

function log_(who, action, ref) {
  getLogSheet_().appendRow([new Date(), who, action, ref]);
}

function getRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ROOT_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const folder = DriveApp.createFolder(ROOT_FOLDER_NAME);
  folder.setDescription('INTERNAL. Kasper client documents. Do not share outside Kasper.');
  props.setProperty('ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function getClientFolder_(name) {
  return getRootFolder_().createFolder(String(name).replace(/[\\/:*?"<>|]/g, '').slice(0, 100));
}

function folderFromUrl_(url) {
  const m = /folders\/([A-Za-z0-9_-]+)/.exec(url || '');
  if (!m) return null;
  try { return DriveApp.getFolderById(m[1]); } catch (e) { return null; }
}

function findRow_(ref) {
  const sh = getSheet_();
  const last = sh.getLastRow();
  if (last < 2) return null;
  const refs = sh.getRange(2, col_('ref'), last - 1, 1).getValues();
  for (let i = refs.length - 1; i >= 0; i--) {
    if (String(refs[i][0]).replace(/^'/, '') === ref) {
      const row = i + 2;
      return { row: row, values: sh.getRange(row, 1, 1, COLUMNS.length).getValues()[0] };
    }
  }
  return null;
}

/* ================= helpers ================= */

function col_(key) {
  const i = COLUMNS.findIndex(c => c[0] === key);
  if (i < 0) throw new Error('No column ' + key);
  return i + 1;
}

function toCell_(v) {
  if (Array.isArray(v)) return v.join(', ');
  return v == null ? '' : String(v);
}

function safeCell_(key, v) {
  if (typeof v !== 'string' || v === '') return v;
  if (/^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function toDateIfDate_(key, v) {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
      ['license_expiry', 'next_job_date', 'follow_up_date'].indexOf(key) > -1) {
    const p = v.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  return v;
}

function safeRow_(values) {
  return values.map((v, i) => {
    const key = COLUMNS[i][0];
    if (typeof v !== 'string' || v === '') return v;
    return toDateIfDate_(key, safeCell_(key, v));
  });
}

function countLinks_(links) {
  return Object.keys(links).reduce((n, k) => n + links[k].length, 0);
}

function notify_(ref, d, user) {
  const to = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL');
  if (!to) return;
  MailApp.sendEmail(to,
    'Onboarding call saved: ' + (d.company_name || d.contact_name) + ' (' + ref + ')',
    'Status: ' + d.status + '\nType: ' + d.account_type + '\nCall by: ' + user +
    '\nNext action: ' + (d.next_action || '-') +
    '\n\nOpen the sheet for details: ' + SpreadsheetApp.getActive().getUrl());
}
