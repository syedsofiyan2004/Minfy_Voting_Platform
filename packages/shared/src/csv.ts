import { normalizePhoneNumber } from './phone.js';
import type {
  CsvImportPreviewResult,
  CsvImportPreviewRow,
  CsvImportRowIssue,
  EmployeeRecord,
  PollResultsReport,
} from './types.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const HEADER_ALIASES: Record<string, string> = {
  employee_name: 'employee_name',
  name: 'employee_name',
  full_name: 'employee_name',
  fullname: 'employee_name',
  mobile_number: 'mobile_number',
  mobile: 'mobile_number',
  phone: 'mobile_number',
  phone_number: 'mobile_number',
  corporate_email: 'corporate_email',
  email: 'corporate_email',
  work_email: 'corporate_email',
  employee_id: 'employee_id',
  emp_id: 'employee_id',
  staff_id: 'employee_id',
  entra_object_id: 'entra_object_id',
  aad_object_id: 'entra_object_id',
  oid: 'entra_object_id',
  whatsapp_opt_in: 'whatsapp_opt_in',
  whatsapp_optin: 'whatsapp_opt_in',
  teams_authorized: 'teams_authorized',
  teams_opt_in: 'teams_authorized',
};

/**
 * RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, and CRLF/LF.
 */
export function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  const normalized = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function parseBooleanFlag(raw: string | undefined, defaultValue: boolean): boolean {
  if (!raw || !raw.trim()) return defaultValue;
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === 'yes' || v === '1' || v === 'y';
}

export function previewEmployeeCsv(
  csvText: string,
  options: {
    defaultCountryCode?: string;
    existingEmployees?: EmployeeRecord[];
    replaceExisting?: boolean;
  } = {}
): CsvImportPreviewResult {
  const { defaultCountryCode = '+1', existingEmployees = [], replaceExisting = false } = options;
  const matrix = parseCsvMatrix(csvText);

  if (matrix.length < 2) {
    return {
      totalRows: 0,
      validCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
      rows: [],
    };
  }

  const rawHeaders = matrix[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const canonicalHeaders = rawHeaders.map((h) => HEADER_ALIASES[h] ?? h);

  const seenEmails = new Set<string>();
  const seenEmployeeIds = new Set<string>();
  const seenEntraOids = new Set<string>();
  const seenPhones = new Set<string>();

  if (!replaceExisting) {
    for (const emp of existingEmployees) {
      if (emp.corporateEmail) seenEmails.add(emp.corporateEmail.toLowerCase());
      if (emp.employeeId) seenEmployeeIds.add(emp.employeeId.toUpperCase());
      if (emp.entraObjectId) seenEntraOids.add(emp.entraObjectId.trim().toLowerCase());
      if (emp.mobileNumber) seenPhones.add(emp.mobileNumber);
    }
  }

  const rows: CsvImportPreviewRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i]!;
    const rawObj: Record<string, string> = {};
    for (let c = 0; c < canonicalHeaders.length; c += 1) {
      rawObj[canonicalHeaders[c]!] = (cells[c] ?? '').trim();
    }

    const issues: CsvImportRowIssue[] = [];
    const employeeName = rawObj.employee_name ?? '';
    const rawPhone = rawObj.mobile_number ?? '';
    const rawEmail = rawObj.corporate_email ?? '';
    const rawEmployeeId = rawObj.employee_id ?? '';
    const rawEntraOid = rawObj.entra_object_id ?? '';

    if (!employeeName) {
      issues.push({ field: 'employee_name', message: 'Employee name is required.', severity: 'error' });
    }

    const phoneResult = normalizePhoneNumber(rawPhone, defaultCountryCode);
    if (!phoneResult.valid) {
      issues.push({
        field: 'mobile_number',
        message: phoneResult.error ?? 'Invalid mobile number.',
        severity: 'error',
      });
    }

    const corporateEmail = rawEmail ? rawEmail.toLowerCase() : undefined;
    if (corporateEmail && !EMAIL_REGEX.test(corporateEmail)) {
      issues.push({
        field: 'corporate_email',
        message: 'Corporate email format is invalid.',
        severity: 'error',
      });
    }

    const employeeId = rawEmployeeId ? rawEmployeeId.toUpperCase() : undefined;
    const entraObjectId = rawEntraOid ? rawEntraOid.toLowerCase() : undefined;

    if (!corporateEmail && !employeeId) {
      issues.push({
        field: 'corporate_email',
        message: 'Corporate email or employee ID is required (voters are never matched by name or phone alone).',
        severity: 'error',
      });
    }

    let isDuplicate = false;
    if (corporateEmail && seenEmails.has(corporateEmail)) {
      isDuplicate = true;
      issues.push({
        field: 'corporate_email',
        message: `Duplicate corporate email: ${corporateEmail}`,
        severity: 'error',
      });
    }
    if (employeeId && seenEmployeeIds.has(employeeId)) {
      isDuplicate = true;
      issues.push({
        field: 'employee_id',
        message: `Duplicate employee ID: ${employeeId}`,
        severity: 'error',
      });
    }
    if (entraObjectId && seenEntraOids.has(entraObjectId)) {
      isDuplicate = true;
      issues.push({
        field: 'entra_object_id',
        message: `Duplicate Entra object ID: ${entraObjectId}`,
        severity: 'error',
      });
    }
    if (phoneResult.valid && seenPhones.has(phoneResult.normalized)) {
      issues.push({
        field: 'mobile_number',
        message: `Duplicate mobile number: ${phoneResult.normalized}`,
        severity: 'warning',
      });
    }

    const hasHardError = issues.some((issue) => issue.severity === 'error');
    const status: CsvImportPreviewRow['status'] = isDuplicate
      ? 'duplicate'
      : hasHardError
        ? 'invalid'
        : 'valid';

    if (status === 'valid') {
      validCount += 1;
      if (corporateEmail) seenEmails.add(corporateEmail);
      if (employeeId) seenEmployeeIds.add(employeeId);
      if (entraObjectId) seenEntraOids.add(entraObjectId);
      if (phoneResult.valid) seenPhones.add(phoneResult.normalized);
    } else if (status === 'duplicate') {
      duplicateCount += 1;
    } else {
      invalidCount += 1;
    }

    rows.push({
      rowNumber: i + 1,
      raw: rawObj,
      normalized:
        status === 'valid'
          ? {
              employeeName,
              mobileNumber: phoneResult.normalized,
              corporateEmail,
              employeeId,
              entraObjectId,
              whatsappOptIn: parseBooleanFlag(rawObj.whatsapp_opt_in, false),
              teamsAuthorized: parseBooleanFlag(rawObj.teams_authorized, false),
            }
          : undefined,
      status,
      issues,
    });
  }

  return {
    totalRows: rows.length,
    validCount,
    duplicateCount,
    invalidCount,
    rows,
  };
}

/**
 * Escapes a single CSV cell and mitigates spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports strictly aggregate poll results and turnout metrics.
 * Never exports individual voter choices.
 */
export function exportPollResultsCsv(report: PollResultsReport): string {
  const lines: string[] = [];

  lines.push(['Metric', 'Value'].map(escapeCsvCell).join(','));
  lines.push(['Event', report.eventTitle].map(escapeCsvCell).join(','));
  lines.push(['Poll', report.pollTitle].map(escapeCsvCell).join(','));
  lines.push(['Status', report.pollStatus].map(escapeCsvCell).join(','));
  lines.push(['Deadline', report.deadline].map(escapeCsvCell).join(','));
  lines.push(['Eligible Voters', report.eligibleCount].map(escapeCsvCell).join(','));
  lines.push(['Ballots Cast', report.ballotCount].map(escapeCsvCell).join(','));
  lines.push(['Turnout (%)', report.turnoutPercent.toFixed(1)].map(escapeCsvCell).join(','));
  lines.push(['Pending Voters', report.pendingCount].map(escapeCsvCell).join(','));
  lines.push('');

  lines.push(
    ['Question', 'Question Type', 'Option', 'Votes', 'Percentage (%)'].map(escapeCsvCell).join(',')
  );

  for (const question of report.questions) {
    for (const opt of question.options) {
      lines.push(
        [
          question.prompt,
          question.type,
          opt.label,
          opt.count,
          opt.percentage.toFixed(1),
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
  }

  return `${lines.join('\r\n')}\r\n`;
}
