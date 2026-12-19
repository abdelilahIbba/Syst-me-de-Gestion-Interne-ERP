/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as XLSX from 'xlsx';
import { Client, ClientStatus, ClientType, Contract, Invoice, Project } from '../types';
import { sanitizeForSheet } from './calculations';

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMPORT_ROWS = 2000;
export const ALLOWED_IMPORT_EXTENSIONS = ['.csv', '.xlsx', '.xls'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ClientImportPayload = Omit<Client, 'id' | 'code_client'>;

export interface ClientImportRow {
  rowNumber: number;
  data: ClientImportPayload;
  reason?: string;
}

export interface ClientImportPreview {
  valid: ClientImportRow[];
  duplicates: ClientImportRow[];
  invalid: ClientImportRow[];
  total: number;
}

function normalizeHeaderKey(rawKey: string): string {
  return rawKey
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
}

const COLUMN_ALIASES: Record<keyof Omit<ClientImportPayload, 'date_creation' | 'commercial_id'>, string[]> = {
  raison_sociale: [
    'raison sociale',
    'raison_sociale',
    'societe',
    'entreprise',
    'nom',
    'client',
    'company',
    'company name',
    'name',
    'الاسم',
    'الشركة',
    'اسم الشركة',
  ],
  type: ['type', 'type client', 'structure', 'entity type', 'نوع', 'النوع'],
  ice: ['ice', 'identifiant commun', 'tax id', 'رقم ice'],
  if: ['if', 'identifiant fiscal', 'if number', 'fiscal id'],
  rc: ['rc', 'registre commerce', 'registre de commerce', 'commercial register'],
  contact_nom: ['contact', 'contact nom', 'nom contact', 'interlocuteur', 'contact name', 'جهة الاتصال'],
  contact_fonction: ['fonction', 'contact fonction', 'poste', 'role', 'job title', 'title', 'المسمى الوظيفي'],
  telephone: ['telephone', 'tel', 'phone', 'gsm', 'mobile', 'الهاتف', 'رقم الهاتف'],
  email: ['email', 'e mail', 'mail', 'courriel', 'البريد الالكتروني', 'البريد'],
  adresse: ['adresse', 'address', 'rue', 'العنوان'],
  ville: ['ville', 'city', 'المدينة'],
  statut: ['statut', 'status', 'etat', 'state', 'الحالة'],
  notes: ['notes', 'note', 'remarques', 'commentaire', 'commentaires', 'ملاحظات'],
};

function readMappedValue(normalizedRow: Record<string, string>, field: keyof typeof COLUMN_ALIASES): string {
  const aliases = COLUMN_ALIASES[field];
  for (const alias of aliases) {
    if (normalizedRow[alias] !== undefined && normalizedRow[alias] !== '') {
      return normalizedRow[alias];
    }
  }
  return '';
}

function normalizeClientType(raw: string): ClientType {
  const val = normalizeHeaderKey(raw);
  if (val.includes('particulier') || val.includes('indiv') || val.includes('person') || val.includes('فرد')) {
    return 'particulier';
  }
  return 'société';
}

function normalizeClientStatus(raw: string): ClientStatus {
  const val = normalizeHeaderKey(raw);
  if (val.includes('prospect') || val.includes('lead') || val.includes('محتمل')) {
    return 'prospect';
  }
  if (val.includes('inactif') || val.includes('inactive') || val.includes('suspend') || val.includes('غير نشط')) {
    return 'inactif';
  }
  return 'actif';
}

/**
 * Validates, normalizes, and deduplicates parsed spreadsheet rows against existing clients.
 */
export function parseClientImportRows(
  rawRows: Record<string, unknown>[],
  existingClients: Client[],
  options: { defaultCommercialId?: string; today?: string } = {}
): ClientImportPreview {
  const today = options.today || new Date().toISOString().split('T')[0];
  const defaultCommercialId = options.defaultCommercialId || 'EMP-004';

  const existingNames = new Set(
    existingClients.map((c) => c.raison_sociale.trim().toLowerCase()).filter(Boolean)
  );
  const existingIces = new Set(
    existingClients
      .map((c) => c.ice.trim())
      .filter((ice) => Boolean(ice) && ice !== '000000000000000')
  );

  const seenBatchNames = new Set<string>();
  const seenBatchIces = new Set<string>();

  const valid: ClientImportRow[] = [];
  const duplicates: ClientImportRow[] = [];
  const invalid: ClientImportRow[] = [];

  rawRows.forEach((rawRow, idx) => {
    const normalizedRow: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawRow)) {
      const nKey = normalizeHeaderKey(key);
      if (nKey) {
        normalizedRow[nKey] = value === null || value === undefined ? '' : String(value).trim();
      }
    }

    // Skip completely empty rows
    const hasAnyValue = Object.values(normalizedRow).some((v) => v.length > 0);
    if (!hasAnyValue) return;

    const rowNumber = idx + 2; // 1-indexed with header row
    const raisonSociale = sanitizeForSheet(readMappedValue(normalizedRow, 'raison_sociale').trim());
    const rawIce = sanitizeForSheet(readMappedValue(normalizedRow, 'ice').trim().replace(/\s+/g, ''));
    const rawEmail = readMappedValue(normalizedRow, 'email').trim();

    const payload: ClientImportPayload = {
      raison_sociale: raisonSociale,
      type: normalizeClientType(readMappedValue(normalizedRow, 'type')),
      ice: rawIce,
      if: sanitizeForSheet(readMappedValue(normalizedRow, 'if').trim()),
      rc: sanitizeForSheet(readMappedValue(normalizedRow, 'rc').trim()),
      contact_nom: sanitizeForSheet(readMappedValue(normalizedRow, 'contact_nom').trim()),
      contact_fonction: sanitizeForSheet(readMappedValue(normalizedRow, 'contact_fonction').trim()),
      telephone: sanitizeForSheet(readMappedValue(normalizedRow, 'telephone').trim()),
      email: sanitizeForSheet(rawEmail),
      adresse: sanitizeForSheet(readMappedValue(normalizedRow, 'adresse').trim()),
      ville: sanitizeForSheet(readMappedValue(normalizedRow, 'ville').trim()) || 'Casablanca',
      statut: normalizeClientStatus(readMappedValue(normalizedRow, 'statut')),
      commercial_id: defaultCommercialId,
      date_creation: today,
      notes: sanitizeForSheet(readMappedValue(normalizedRow, 'notes').trim()),
    };

    if (!raisonSociale) {
      invalid.push({ rowNumber, data: payload, reason: 'missing_name' });
      return;
    }

    if (rawEmail && !EMAIL_REGEX.test(rawEmail)) {
      invalid.push({ rowNumber, data: payload, reason: 'invalid_email' });
      return;
    }

    const nameKey = raisonSociale.toLowerCase();
    const meaningfulIce = rawIce && rawIce !== '000000000000000' ? rawIce : '';

    if (existingNames.has(nameKey)) {
      duplicates.push({ rowNumber, data: payload, reason: 'duplicate_name_existing' });
      return;
    }
    if (meaningfulIce && existingIces.has(meaningfulIce)) {
      duplicates.push({ rowNumber, data: payload, reason: 'duplicate_ice_existing' });
      return;
    }
    if (seenBatchNames.has(nameKey)) {
      duplicates.push({ rowNumber, data: payload, reason: 'duplicate_name_file' });
      return;
    }
    if (meaningfulIce && seenBatchIces.has(meaningfulIce)) {
      duplicates.push({ rowNumber, data: payload, reason: 'duplicate_ice_file' });
      return;
    }

    seenBatchNames.add(nameKey);
    if (meaningfulIce) seenBatchIces.add(meaningfulIce);
    valid.push({ rowNumber, data: payload });
  });

  return {
    valid,
    duplicates,
    invalid,
    total: valid.length + duplicates.length + invalid.length,
  };
}

/**
 * Validates and parses an uploaded CSV or Excel (.xlsx / .xls) file into a structured preview.
 */
export async function parseClientImportFile(
  file: File,
  existingClients: Client[],
  defaultCommercialId?: string
): Promise<{ preview?: ClientImportPreview; error?: string }> {
  const lowerName = file.name.toLowerCase();
  const hasAllowedExt = ALLOWED_IMPORT_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasAllowedExt) {
    return { error: 'unsupported_format' };
  }

  if (file.size > MAX_IMPORT_FILE_BYTES) {
    return { error: 'file_too_large' };
  }

  if (file.size === 0) {
    return { error: 'empty_file' };
  }

  try {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      return { error: 'empty_file' };
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

    if (!rawRows || rawRows.length === 0) {
      return { error: 'empty_file' };
    }

    if (rawRows.length > MAX_IMPORT_ROWS) {
      return { error: 'too_many_rows' };
    }

    const preview = parseClientImportRows(rawRows, existingClients, { defaultCommercialId });
    if (preview.total === 0) {
      return { error: 'empty_file' };
    }

    return { preview };
  } catch {
    return { error: 'parse_error' };
  }
}

/**
 * Generates and downloads a ready-to-fill client import template (.xlsx or .csv).
 */
export function downloadClientImportTemplate(format: 'xlsx' | 'csv') {
  const sampleRows = [
    {
      raison_sociale: 'Atlas Solutions SARL',
      type: 'société',
      ice: '002345678000091',
      if: '45129876',
      rc: 'Casablanca 55102',
      contact_nom: 'Nabil Benali',
      contact_fonction: 'Directeur Général',
      telephone: '+212 522 11 22 33',
      email: 'contact@atlassolutions.ma',
      adresse: 'Boulevard d Anfa, Immeuble 12',
      ville: 'Casablanca',
      statut: 'actif',
      notes: 'Client importé exemple',
    },
    {
      raison_sociale: 'Rif Distribution',
      type: 'société',
      ice: '003456789000012',
      if: '78234190',
      rc: 'Tanger 29481',
      contact_nom: 'Sara El Idrissi',
      contact_fonction: 'Responsable Achats',
      telephone: '+212 539 44 55 66',
      email: 'achats@rifdistribution.ma',
      adresse: 'Zone Franche, Lot 8',
      ville: 'Tanger',
      statut: 'prospect',
      notes: 'Demande de devis POS',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Clients');

  if (format === 'csv') {
    const csvOutput = '\uFEFF' + XLSX.utils.sheet_to_csv(worksheet, { FS: ';' });
    const blob = new Blob([csvOutput], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'modele_import_clients_devnapp.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } else {
    XLSX.writeFile(workbook, 'modele_import_clients_devnapp.xlsx');
  }
}

/**
 * Checks whether a client can be safely deleted without orphaning linked commercial records.
 */
export function canDeleteClientSafely(
  clientId: string,
  projects: Project[],
  contracts: Contract[],
  invoices: Invoice[]
): {
  allowed: boolean;
  counts: { projects: number; contracts: number; invoices: number };
} {
  const projectCount = projects.filter((p) => p.client_id === clientId).length;
  const contractCount = contracts.filter((c) => c.client_id === clientId).length;
  const invoiceCount = invoices.filter((i) => i.client_id === clientId).length;

  return {
    allowed: projectCount === 0 && contractCount === 0 && invoiceCount === 0,
    counts: {
      projects: projectCount,
      contracts: contractCount,
      invoices: invoiceCount,
    },
  };
}
