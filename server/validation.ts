/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHONE_REGEX = /^[0-9+\-().\s]{0,40}$/;
const BADGE_COLOR_REGEX = /^[a-zA-Z0-9\s\-:/[\]]{0,120}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MAX_TEXT_SHORT = 200;
export const MAX_TEXT_MEDIUM = 500;
export const MAX_TEXT_LONG = 5000;
export const MAX_URL_LENGTH = 2048;
export const MAX_RECEIPT_DATA_URL_LENGTH = 1_500_000; // ~1.1 MB decoded
export const MAX_MONEY_VALUE = 1_000_000_000;
export const MAX_LINE_ITEMS = 500;
export const MAX_REPORT_TASKS = 100;
export const MAX_VISIT_EXPENSES = 50;

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_DOC_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

export type ValidationResult = { valid: true } | { valid: false; error: string };

/**
 * Strips prototype-polluting keys from an incoming plain object (shallow).
 */
export function stripDangerousKeys<T extends Record<string, unknown>>(obj: T): T {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    clean[k] = v;
  }
  return clean as T;
}

/**
 * Checks whether a base64 payload matches the expected magic bytes for its declared MIME type.
 */
function hasValidMagicBytes(mime: string, b64Body: string): boolean {
  const prefix = b64Body.slice(0, 32).replace(/\s+/g, '');
  if (!prefix) return false;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(prefix, 'base64');
  } catch {
    return false;
  }
  if (bytes.length < 4) return false;

  switch (mime) {
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/webp':
      return (
        bytes.length >= 12 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP'
      );
    case 'application/pdf':
      return bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-';
    default:
      return false;
  }
}

/**
 * Validates an external http/https URL (rejects javascript:, data:, file:, credentials, and control chars).
 */
export function isSafeHttpUrl(raw: unknown, maxLength = MAX_URL_LENGTH): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.length > maxLength || CONTROL_CHAR_REGEX.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates a relative local path (/assets/...) blocking protocol-relative URLs (//) and traversal (..).
 */
function isSafeLocalAssetPath(trimmed: string, maxLength = MAX_URL_LENGTH): boolean {
  if (trimmed.length > maxLength) return false;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (trimmed.includes('\\') || trimmed.includes('..') || CONTROL_CHAR_REGEX.test(trimmed)) return false;
  return true;
}

/**
 * Validates an image URL/path or raster base64 data URL (jpeg/png/webp only, magic-byte verified).
 * Blocks SVG, HTML, javascript:, and spoofed MIME types.
 */
export function isSafeImageUrl(
  raw: unknown,
  maxDataUrlLength = MAX_RECEIPT_DATA_URL_LENGTH
): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (CONTROL_CHAR_REGEX.test(trimmed)) return false;

  if (trimmed.startsWith('data:')) {
    if (trimmed.length > maxDataUrlLength) return false;
    const match = /^data:([a-z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
    if (!match) return false;
    const mime = match[1].toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.has(mime)) return false;
    return hasValidMagicBytes(mime, match[2]);
  }

  if (trimmed.startsWith('/')) {
    return isSafeLocalAssetPath(trimmed);
  }
  return isSafeHttpUrl(trimmed);
}

/**
 * Validates a document or image URL/path (allows jpeg/png/webp/pdf base64 with magic bytes).
 */
export function isSafeDocumentOrImageUrl(
  raw: unknown,
  maxDataUrlLength = MAX_RECEIPT_DATA_URL_LENGTH
): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (CONTROL_CHAR_REGEX.test(trimmed)) return false;

  if (trimmed.startsWith('data:')) {
    if (trimmed.length > maxDataUrlLength) return false;
    const match = /^data:([a-z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
    if (!match) return false;
    const mime = match[1].toLowerCase();
    if (!ALLOWED_DOC_MIMES.has(mime)) return false;
    return hasValidMagicBytes(mime, match[2]);
  }

  if (trimmed.startsWith('/')) {
    return isSafeLocalAssetPath(trimmed);
  }
  return isSafeHttpUrl(trimmed);
}

export function isValidDateStr(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!DATE_REGEX.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidMonthStr(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  return typeof raw === 'string' && MONTH_REGEX.test(raw.trim());
}

export function isValidTimeStr(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  return typeof raw === 'string' && TIME_REGEX.test(raw.trim());
}

export function isValidEmailValue(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length > 254 || CONTROL_CHAR_REGEX.test(trimmed)) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function isValidPhoneValue(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  return !CONTROL_CHAR_REGEX.test(raw) && PHONE_REGEX.test(raw.trim());
}

export function isValidBadgeColor(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  return BADGE_COLOR_REGEX.test(raw.trim());
}

function checkString(
  obj: Record<string, unknown>,
  field: string,
  maxLength: number
): ValidationResult {
  const val = obj[field];
  if (val === undefined || val === null) return { valid: true };
  if (typeof val !== 'string') {
    return { valid: false, error: `Le champ "${field}" doit être une chaîne de caractères.` };
  }
  if (val.length > maxLength) {
    return { valid: false, error: `Le champ "${field}" dépasse la taille maximale autorisée (${maxLength} caractères).` };
  }
  return { valid: true };
}

function checkNumber(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number; integer?: boolean } = {}
): ValidationResult {
  const val = obj[field];
  if (val === undefined || val === null) return { valid: true };
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return { valid: false, error: `Le champ "${field}" doit être un nombre valide.` };
  }
  if (opts.integer && !Number.isInteger(val)) {
    return { valid: false, error: `Le champ "${field}" doit être un entier.` };
  }
  if (opts.min !== undefined && val < opts.min) {
    return { valid: false, error: `Le champ "${field}" doit être supérieur ou égal à ${opts.min}.` };
  }
  if (opts.max !== undefined && val > opts.max) {
    return { valid: false, error: `Le champ "${field}" doit être inférieur ou égal à ${opts.max}.` };
  }
  return { valid: true };
}

function checkBoolean(obj: Record<string, unknown>, field: string): ValidationResult {
  const val = obj[field];
  if (val === undefined || val === null) return { valid: true };
  if (typeof val !== 'boolean') {
    return { valid: false, error: `Le champ "${field}" doit être un booléen.` };
  }
  return { valid: true };
}

function checkEnum(
  obj: Record<string, unknown>,
  field: string,
  allowed: ReadonlySet<string>
): ValidationResult {
  const val = obj[field];
  if (val === undefined || val === null || val === '') return { valid: true };
  if (typeof val !== 'string' || !allowed.has(val)) {
    return { valid: false, error: `Valeur invalide pour le champ "${field}".` };
  }
  return { valid: true };
}

function runChecks(checks: ValidationResult[]): ValidationResult {
  for (const c of checks) {
    if (!c.valid) return c;
  }
  return { valid: true };
}

// --- Domain Enums matching src/types/index.ts ---
const CLIENT_TYPES = new Set(['société', 'particulier', 'entreprise']);
const CLIENT_STATUSES = new Set(['prospect', 'actif', 'inactif']);
const PROJECT_TYPES = new Set(['site web', 'application', 'POS', 'gestion', 'autre']);
const PROJECT_STATUSES = new Set(['en cours', 'livré', 'suspendu', 'annulé']);
const CONTRACT_TYPES = new Set(['maintenance corrective', 'évolutive', 'complète']);
const PERIODICITIES = new Set(['mensuelle', 'trimestrielle', 'annuelle']);
const CONTRACT_STATUSES = new Set(['actif', 'expiré', 'résilié', 'suspendu']);
const INVOICE_TYPES = new Set(['vente', 'maintenance', 'service', 'avoir']);
const INVOICE_STATUSES = new Set(['brouillon', 'envoyée', 'validée', 'payée partiellement', 'payée', 'annulée']);
const QUOTE_STATUSES = new Set(['brouillon', 'envoyé', 'accepté', 'refusé', 'converti']);
const PAYMENT_METHODS = new Set(['virement', 'chèque', 'espèces', 'carte']);
const PAYMENT_STATUSES = new Set(['encaissé', 'en attente', 'rejeté']);
const EXPENSE_SOURCES = new Set(['manuelle', 'paie', 'déplacement']);
const EXPENSE_STATUSES = new Set(['en attente', 'validée', 'rejetée']);
const EMPLOYEE_CONTRACTS = new Set(['CDI', 'CDD', 'Freelance', 'Stage']);
const EMPLOYEE_STATUSES = new Set(['actif', 'suspendu', 'sorti']);
const PAYROLL_STATUSES = new Set(['brouillon', 'validée', 'payée']);
const WORK_LOCATIONS = new Set(['bureau', 'télétravail', 'chez client']);
const REPORT_STATUSES = new Set(['brouillon', 'soumis', 'validé']);
const TASK_STATUSES = new Set(['terminée', 'en cours', 'bloquée']);
const ATTENDANCE_STATUSES = new Set([
  'present',
  'remote',
  'late',
  'absent',
  'excused',
  'présent',
  'télétravail',
  'retard',
  'excusé',
]);
const VISIT_RESULTS = new Set(['résolu', 'partiel', 'à revoir']);
const VISIT_EXPENSE_TYPES = new Set(['transport', 'essence', 'repas', 'hébergement', 'autre']);
const VISIT_EXPENSE_STATUSES = new Set(['en attente', 'validé', 'rejeté']);

export const ALLOWED_SETTINGS_KEYS = new Set([
  'company_name',
  'ice',
  'if_number',
  'rc',
  'patente',
  'rib',
  'adresse',
  'ville',
  'telephone',
  'email',
  'logo_url',
  'default_vat_rate',
  'cnss_rate_employee',
  'cnss_ceiling',
  'amo_rate_employee',
  'daily_report_cutoff_hour',
  'reminder_delay_days',
  'session_timeout_hours',
  'invoice_legal_notes',
  'sheets_webhook_url',
  'enable_gps',
]);

export function validateSettingsPatch(
  raw: Record<string, unknown>
): { valid: true; sanitized: Record<string, unknown> } | { valid: false; error: string } {
  const clean = stripDangerousKeys(raw);
  const check = runChecks([
    checkString(clean, 'company_name', MAX_TEXT_SHORT),
    checkString(clean, 'ice', 60),
    checkString(clean, 'if_number', 60),
    checkString(clean, 'rc', 100),
    checkString(clean, 'patente', 60),
    checkString(clean, 'rib', 80),
    checkString(clean, 'adresse', MAX_TEXT_MEDIUM),
    checkString(clean, 'ville', 100),
    checkString(clean, 'telephone', 40),
    checkString(clean, 'email', 254),
    checkString(clean, 'invoice_legal_notes', MAX_TEXT_LONG),
    checkString(clean, 'sheets_webhook_url', MAX_URL_LENGTH),
    checkNumber(clean, 'default_vat_rate', { min: 0, max: 100 }),
    checkNumber(clean, 'cnss_rate_employee', { min: 0, max: 100 }),
    checkNumber(clean, 'cnss_ceiling', { min: 0, max: 1_000_000 }),
    checkNumber(clean, 'amo_rate_employee', { min: 0, max: 100 }),
    checkNumber(clean, 'reminder_delay_days', { min: 0, max: 365, integer: true }),
    checkNumber(clean, 'session_timeout_hours', { min: 1, max: 168, integer: true }),
    checkBoolean(clean, 'enable_gps'),
  ]);
  if (!check.valid) return check;
  if (clean.email !== undefined && !isValidEmailValue(clean.email)) {
    return { valid: false, error: 'Adresse email de société invalide.' };
  }
  if (clean.telephone !== undefined && !isValidPhoneValue(clean.telephone)) {
    return { valid: false, error: 'Numéro de téléphone de société invalide.' };
  }
  if (clean.daily_report_cutoff_hour !== undefined && !isValidTimeStr(clean.daily_report_cutoff_hour)) {
    return { valid: false, error: 'Heure limite invalide (format HH:MM attendu).' };
  }
  if (clean.logo_url !== undefined && !isSafeImageUrl(clean.logo_url, MAX_RECEIPT_DATA_URL_LENGTH)) {
    return { valid: false, error: 'URL ou image de logo invalide (jpeg, png, webp ou URL http/https uniquement).' };
  }
  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(clean)) {
    if (ALLOWED_SETTINGS_KEYS.has(k)) sanitized[k] = v;
  }
  return { valid: true, sanitized };
}

export function validateClientFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'code_client', 60),
    checkString(c, 'raison_sociale', MAX_TEXT_SHORT),
    checkEnum(c, 'type', CLIENT_TYPES),
    checkString(c, 'ice', 60),
    checkString(c, 'if', 60),
    checkString(c, 'rc', 100),
    checkString(c, 'contact_nom', MAX_TEXT_SHORT),
    checkString(c, 'contact_fonction', MAX_TEXT_SHORT),
    checkString(c, 'telephone', 40),
    checkString(c, 'email', 254),
    checkString(c, 'adresse', MAX_TEXT_MEDIUM),
    checkString(c, 'ville', 100),
    checkEnum(c, 'statut', CLIENT_STATUSES),
    checkString(c, 'commercial_id', 80),
    checkString(c, 'notes', MAX_TEXT_LONG),
  ]);
  if (!res.valid) return res;
  if (c.email !== undefined && !isValidEmailValue(c.email)) {
    return { valid: false, error: 'Adresse email client invalide.' };
  }
  if (c.telephone !== undefined && !isValidPhoneValue(c.telephone)) {
    return { valid: false, error: 'Numéro de téléphone client invalide.' };
  }
  if (c.date_creation !== undefined && !isValidDateStr(c.date_creation)) {
    return { valid: false, error: 'date_creation invalide (format YYYY-MM-DD).' };
  }
  return { valid: true };
}

export function validateProjectFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'client_id', 80),
    checkString(c, 'nom_systeme', MAX_TEXT_SHORT),
    checkEnum(c, 'type', PROJECT_TYPES),
    checkString(c, 'description', MAX_TEXT_LONG),
    checkString(c, 'technologies', MAX_TEXT_MEDIUM),
    checkNumber(c, 'prix_vente_ht', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'statut', PROJECT_STATUSES),
    checkString(c, 'chef_projet_id', 80),
  ]);
  if (!res.valid) return res;
  if (c.date_signature !== undefined && !isValidDateStr(c.date_signature)) {
    return { valid: false, error: 'date_signature invalide.' };
  }
  if (c.date_livraison !== undefined && !isValidDateStr(c.date_livraison)) {
    return { valid: false, error: 'date_livraison invalide.' };
  }
  if (c.url_production !== undefined && !isSafeHttpUrl(c.url_production)) {
    return { valid: false, error: 'url_production doit être une URL http:// ou https:// valide.' };
  }
  if (c.lien_documentation !== undefined && !isSafeHttpUrl(c.lien_documentation)) {
    return { valid: false, error: 'lien_documentation doit être une URL http:// ou https:// valide.' };
  }
  return { valid: true };
}

export function validateContractFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'numero_contrat', 80),
    checkString(c, 'client_id', 80),
    checkString(c, 'project_id', 80),
    checkEnum(c, 'type', CONTRACT_TYPES),
    checkEnum(c, 'periodicite', PERIODICITIES),
    checkNumber(c, 'montant_ht', { min: 0, max: MAX_MONEY_VALUE }),
    checkBoolean(c, 'renouvellement_auto'),
    checkNumber(c, 'preavis_jours', { min: 0, max: 3650, integer: true }),
    checkNumber(c, 'heures_incluses', { min: 0, max: 100_000 }),
    checkString(c, 'sla_description', MAX_TEXT_LONG),
    checkEnum(c, 'statut', CONTRACT_STATUSES),
  ]);
  if (!res.valid) return res;
  for (const dateField of ['date_debut', 'date_fin', 'prochaine_facturation']) {
    if (c[dateField] !== undefined && !isValidDateStr(c[dateField])) {
      return { valid: false, error: `${dateField} invalide.` };
    }
  }
  if (c.fichier_pdf_url !== undefined && !isSafeDocumentOrImageUrl(c.fichier_pdf_url)) {
    return { valid: false, error: 'fichier_pdf_url invalide.' };
  }
  return { valid: true };
}

function validateLineItems(items: unknown): ValidationResult {
  if (items === undefined || items === null) return { valid: true };
  if (!Array.isArray(items)) return { valid: false, error: 'items doit être un tableau.' };
  if (items.length > MAX_LINE_ITEMS) {
    return { valid: false, error: `Maximum ${MAX_LINE_ITEMS} lignes autorisées.` };
  }
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { valid: false, error: 'Ligne de document invalide.' };
    }
    const row = item as Record<string, unknown>;
    const r = runChecks([
      checkString(row, 'designation', MAX_TEXT_MEDIUM),
      checkString(row, 'unite', 60),
      checkNumber(row, 'quantite', { min: 0, max: 1_000_000 }),
      checkNumber(row, 'prix_unitaire_ht', { min: 0, max: MAX_MONEY_VALUE }),
      checkNumber(row, 'remise_ligne', { min: 0, max: MAX_MONEY_VALUE }),
      checkNumber(row, 'total_ligne_ht', { min: 0, max: MAX_MONEY_VALUE }),
    ]);
    if (!r.valid) return r;
  }
  return { valid: true };
}

export function validateInvoiceFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'numero', 80),
    checkEnum(c, 'type', INVOICE_TYPES),
    checkString(c, 'client_id', 80),
    checkString(c, 'project_id', 80),
    checkString(c, 'contract_id', 80),
    checkNumber(c, 'total_ht', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'taux_tva', { min: 0, max: 100 }),
    checkNumber(c, 'montant_tva', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'total_ttc', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'remise', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'montant_paye', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'reste_a_payer', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'statut', INVOICE_STATUSES),
    checkString(c, 'notes', MAX_TEXT_LONG),
    validateLineItems(c.items),
  ]);
  if (!res.valid) return res;
  for (const dateField of ['date_emission', 'date_echeance', 'date_validation']) {
    if (c[dateField] !== undefined && !isValidDateStr(c[dateField])) {
      return { valid: false, error: `${dateField} invalide.` };
    }
  }
  if (c.pdf_url !== undefined && !isSafeDocumentOrImageUrl(c.pdf_url)) {
    return { valid: false, error: 'pdf_url invalide.' };
  }
  return { valid: true };
}

export function validateQuoteFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'numero', 80),
    checkString(c, 'client_id', 80),
    checkString(c, 'project_id', 80),
    checkNumber(c, 'total_ht', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'taux_tva', { min: 0, max: 100 }),
    checkNumber(c, 'montant_tva', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'total_ttc', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'statut', QUOTE_STATUSES),
    checkString(c, 'notes', MAX_TEXT_LONG),
    validateLineItems(c.items),
  ]);
  if (!res.valid) return res;
  for (const dateField of ['date_emission', 'date_validite']) {
    if (c[dateField] !== undefined && !isValidDateStr(c[dateField])) {
      return { valid: false, error: `${dateField} invalide.` };
    }
  }
  return { valid: true };
}

export function validatePaymentFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'invoice_id', 80),
    checkString(c, 'client_id', 80),
    checkNumber(c, 'montant', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'mode', PAYMENT_METHODS),
    checkString(c, 'reference', MAX_TEXT_SHORT),
    checkString(c, 'banque', MAX_TEXT_SHORT),
    checkString(c, 'enregistre_par', MAX_TEXT_SHORT),
    checkEnum(c, 'statut', PAYMENT_STATUSES),
  ]);
  if (!res.valid) return res;
  if (c.date_paiement !== undefined && !isValidDateStr(c.date_paiement)) {
    return { valid: false, error: 'date_paiement invalide.' };
  }
  if (c.justificatif_url !== undefined && !isSafeDocumentOrImageUrl(c.justificatif_url)) {
    return { valid: false, error: 'justificatif_url invalide.' };
  }
  return { valid: true };
}

export function validateExpenseFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'categorie_id', 80),
    checkString(c, 'libelle', MAX_TEXT_MEDIUM),
    checkString(c, 'fournisseur', MAX_TEXT_SHORT),
    checkNumber(c, 'montant_ht', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'tva', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'montant_ttc', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'mode_paiement', PAYMENT_METHODS),
    checkBoolean(c, 'recurrente'),
    checkEnum(c, 'periodicite', PERIODICITIES),
    checkEnum(c, 'source', EXPENSE_SOURCES),
    checkEnum(c, 'statut', EXPENSE_STATUSES),
  ]);
  if (!res.valid) return res;
  if (c.date !== undefined && !isValidDateStr(c.date)) {
    return { valid: false, error: 'date invalide.' };
  }
  if (c.justificatif_url !== undefined && !isSafeDocumentOrImageUrl(c.justificatif_url)) {
    return { valid: false, error: 'justificatif_url invalide.' };
  }
  return { valid: true };
}

export function validateEmployeeFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'matricule', 60),
    checkString(c, 'nom', MAX_TEXT_SHORT),
    checkString(c, 'prenom', MAX_TEXT_SHORT),
    checkString(c, 'cin', 60),
    checkString(c, 'telephone', 40),
    checkString(c, 'email', 254),
    checkString(c, 'adresse', MAX_TEXT_MEDIUM),
    checkString(c, 'poste', MAX_TEXT_SHORT),
    checkString(c, 'departement', MAX_TEXT_SHORT),
    checkEnum(c, 'type_contrat', EMPLOYEE_CONTRACTS),
    checkNumber(c, 'salaire_brut_base', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'salaire_net_base', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'hourly_cost', { min: 0, max: 100_000 }),
    checkString(c, 'numero_cnss', 60),
    checkEnum(c, 'mode_paiement', PAYMENT_METHODS),
    checkString(c, 'rib', 80),
    checkEnum(c, 'statut', EMPLOYEE_STATUSES),
  ]);
  if (!res.valid) return res;
  if (c.email !== undefined && !isValidEmailValue(c.email)) {
    return { valid: false, error: 'Adresse email employé invalide.' };
  }
  if (c.telephone !== undefined && !isValidPhoneValue(c.telephone)) {
    return { valid: false, error: 'Numéro de téléphone employé invalide.' };
  }
  for (const dateField of ['date_naissance', 'date_embauche', 'date_fin_contrat']) {
    if (c[dateField] !== undefined && !isValidDateStr(c[dateField])) {
      return { valid: false, error: `${dateField} invalide.` };
    }
  }
  if (c.photo_url !== undefined && !isSafeImageUrl(c.photo_url)) {
    return { valid: false, error: 'photo_url invalide.' };
  }
  return { valid: true };
}

export function validatePayrollFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'employee_id', 80),
    checkNumber(c, 'salaire_brut', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'primes', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'heures_sup', { min: 0, max: 100_000 }),
    checkNumber(c, 'indemnites_deplacement', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'cnss_salarie', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'amo', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'ir', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'autres_retenues', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'avances', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'net_a_payer', { min: 0, max: MAX_MONEY_VALUE }),
    checkEnum(c, 'statut', PAYROLL_STATUSES),
  ]);
  if (!res.valid) return res;
  if (c.mois !== undefined && !isValidMonthStr(c.mois)) {
    return { valid: false, error: 'mois invalide (format YYYY-MM).' };
  }
  if (c.date_paiement !== undefined && !isValidDateStr(c.date_paiement)) {
    return { valid: false, error: 'date_paiement invalide.' };
  }
  return { valid: true };
}

export function validateDailyReportFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'employee_id', 80),
    checkEnum(c, 'lieu', WORK_LOCATIONS),
    checkNumber(c, 'heures_total', { min: 0, max: 24 }),
    checkString(c, 'blocages', MAX_TEXT_LONG),
    checkString(c, 'plan_demain', MAX_TEXT_LONG),
    checkEnum(c, 'statut', REPORT_STATUSES),
    checkString(c, 'commentaire_manager', MAX_TEXT_LONG),
  ]);
  if (!res.valid) return res;
  if (c.date !== undefined && !isValidDateStr(c.date)) {
    return { valid: false, error: 'date invalide.' };
  }
  if (c.tasks !== undefined && c.tasks !== null) {
    if (!Array.isArray(c.tasks)) return { valid: false, error: 'tasks doit être un tableau.' };
    if (c.tasks.length > MAX_REPORT_TASKS) {
      return { valid: false, error: `Maximum ${MAX_REPORT_TASKS} tâches par rapport.` };
    }
    for (const task of c.tasks) {
      if (!task || typeof task !== 'object' || Array.isArray(task)) {
        return { valid: false, error: 'Tâche invalide.' };
      }
      const tr = task as Record<string, unknown>;
      const tCheck = runChecks([
        checkString(tr, 'description', MAX_TEXT_MEDIUM),
        checkNumber(tr, 'heures', { min: 0, max: 24 }),
        checkEnum(tr, 'statut_tache', TASK_STATUSES),
      ]);
      if (!tCheck.valid) return tCheck;
    }
  }
  return { valid: true };
}

export function validateSiteVisitFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'employee_id', 80),
    checkString(c, 'client_id', 80),
    checkString(c, 'motif', MAX_TEXT_MEDIUM),
    checkString(c, 'travail_effectue', MAX_TEXT_LONG),
    checkString(c, 'problemes', MAX_TEXT_LONG),
    checkString(c, 'materiel_utilise', MAX_TEXT_MEDIUM),
    checkEnum(c, 'resultat', VISIT_RESULTS),
    checkBoolean(c, 'facturable'),
    checkNumber(c, 'montant_facturable', { min: 0, max: MAX_MONEY_VALUE }),
    checkNumber(c, 'gps_lat', { min: -90, max: 90 }),
    checkNumber(c, 'gps_lng', { min: -180, max: 180 }),
  ]);
  if (!res.valid) return res;
  if (c.date !== undefined && !isValidDateStr(c.date)) {
    return { valid: false, error: 'date invalide.' };
  }
  for (const tf of ['heure_depart', 'heure_arrivee', 'heure_retour']) {
    if (c[tf] !== undefined && !isValidTimeStr(c[tf])) {
      return { valid: false, error: `${tf} invalide (format HH:MM).` };
    }
  }
  if (c.justificatif_url !== undefined && !isSafeImageUrl(c.justificatif_url)) {
    return { valid: false, error: 'Format ou taille de justificatif invalide (jpeg, png ou webp uniquement).' };
  }
  if (c.bon_intervention_url !== undefined && !isSafeDocumentOrImageUrl(c.bon_intervention_url)) {
    return { valid: false, error: 'bon_intervention_url invalide.' };
  }
  if (c.signature_client_url !== undefined && !isSafeImageUrl(c.signature_client_url)) {
    return { valid: false, error: 'signature_client_url invalide.' };
  }
  if (c.expenses !== undefined && c.expenses !== null) {
    if (!Array.isArray(c.expenses)) return { valid: false, error: 'expenses doit être un tableau.' };
    if (c.expenses.length > MAX_VISIT_EXPENSES) {
      return { valid: false, error: `Maximum ${MAX_VISIT_EXPENSES} frais par visite.` };
    }
    for (const exp of c.expenses) {
      if (!exp || typeof exp !== 'object' || Array.isArray(exp)) {
        return { valid: false, error: 'Frais de visite invalide.' };
      }
      const er = exp as Record<string, unknown>;
      const eCheck = runChecks([
        checkEnum(er, 'type', VISIT_EXPENSE_TYPES),
        checkEnum(er, 'statut', VISIT_EXPENSE_STATUSES),
        checkNumber(er, 'montant', { min: 0, max: MAX_MONEY_VALUE }),
      ]);
      if (!eCheck.valid) return eCheck;
      if (er.justificatif_url !== undefined && !isSafeImageUrl(er.justificatif_url)) {
        return { valid: false, error: 'Justificatif de frais invalide (jpeg, png ou webp uniquement).' };
      }
    }
  }
  return { valid: true };
}

export function validateAttendanceFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  const res = runChecks([
    checkString(c, 'employee_id', 80),
    checkString(c, 'note', 1000),
    checkString(c, 'marked_by', MAX_TEXT_SHORT),
    checkString(c, 'marque_par', MAX_TEXT_SHORT),
    checkEnum(c, 'status', ATTENDANCE_STATUSES),
    checkEnum(c, 'statut', ATTENDANCE_STATUSES),
  ]);
  if (!res.valid) return res;
  if (c.date !== undefined && !isValidDateStr(c.date)) {
    return { valid: false, error: 'date invalide.' };
  }
  if (c.check_in !== undefined && !isValidTimeStr(c.check_in)) {
    return { valid: false, error: 'check_in invalide (format HH:MM).' };
  }
  return { valid: true };
}

/**
 * Validates safety-critical fields inside PUT /api/erp/sync arrays (URLs, nested receipt images/magic bytes,
 * and rejects dangerous keys / malformed entries).
 */
export function validateSyncCollectionRows(key: string, rows: unknown[]): ValidationResult {
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { valid: false, error: `Entrée invalide dans "${key}".` };
    }
    const obj = raw as Record<string, unknown>;
    if (key === 'siteVisits') {
      const check = validateSiteVisitFields(obj);
      if (!check.valid) return check;
    } else if (key === 'projects') {
      const check = validateProjectFields(obj);
      if (!check.valid) return check;
    } else if (key === 'contracts') {
      const check = validateContractFields(obj);
      if (!check.valid) return check;
    } else if (key === 'invoices') {
      const check = validateInvoiceFields(obj);
      if (!check.valid) return check;
    } else if (key === 'payments') {
      const check = validatePaymentFields(obj);
      if (!check.valid) return check;
    } else if (key === 'expenses') {
      const check = validateExpenseFields(obj);
      if (!check.valid) return check;
    } else if (key === 'employees') {
      const check = validateEmployeeFields(obj);
      if (!check.valid) return check;
    } else if (key === 'clients') {
      const check = validateClientFields(obj);
      if (!check.valid) return check;
    } else if (key === 'quotes') {
      const check = validateQuoteFields(obj);
      if (!check.valid) return check;
    } else if (key === 'payrolls') {
      const check = validatePayrollFields(obj);
      if (!check.valid) return check;
    } else if (key === 'dailyReports') {
      const check = validateDailyReportFields(obj);
      if (!check.valid) return check;
    } else if (key === 'attendanceRecords') {
      const check = validateAttendanceFields(obj);
      if (!check.valid) return check;
    }
  }
  return { valid: true };
}

export const MAX_ACCESS_REQUESTS = 1000;
const ACCESS_REQUEST_STATUSES = new Set(['pending', 'approved', 'rejected']);

export function validateAccessRequestFields(raw: Record<string, unknown>): ValidationResult {
  const c = stripDangerousKeys(raw);
  return runChecks([
    checkString(c, 'name', 120),
    checkString(c, 'notes', MAX_TEXT_MEDIUM),
    checkString(c, 'assigned_role', 60),
    checkString(c, 'employee_id', 80),
    checkEnum(c, 'status', ACCESS_REQUEST_STATUSES),
  ]);
}
