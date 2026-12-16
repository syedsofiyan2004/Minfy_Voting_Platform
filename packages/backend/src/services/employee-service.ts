import crypto from 'node:crypto';
import {
  csvImportRequestSchema,
  employeeInputSchema,
  normalizeEmail,
  normalizeEmployeeId,
  normalizeEntraObjectId,
  normalizePhoneNumber,
  previewEmployeeCsv,
  updateEmployeeSchema,
  type AuthIdentity,
  type CsvImportPreviewResult,
  type EmployeeRecord,
} from '@eventvote/shared';
import { BadRequestError, ConflictError, NotFoundError } from '../api/errors.js';
import type { Repository } from '../storage/repository.js';
import type { EventService } from './event-service.js';

export class EmployeeService {
  constructor(
    private readonly repo: Repository,
    private readonly eventService: EventService
  ) {}

  async listEmployees(identity: AuthIdentity, eventId: string): Promise<EmployeeRecord[]> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    return this.repo.listEmployees(eventId);
  }

  async previewCsv(
    identity: AuthIdentity,
    eventId: string,
    input: unknown
  ): Promise<CsvImportPreviewResult> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const parsed = csvImportRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid CSV preview request.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const existingEmployees = await this.repo.listEmployees(eventId);
    return previewEmployeeCsv(parsed.data.csvText, {
      defaultCountryCode: parsed.data.defaultCountryCode,
      existingEmployees,
      replaceExisting: parsed.data.replaceExisting,
    });
  }

  async importCsv(
    identity: AuthIdentity,
    eventId: string,
    input: unknown
  ): Promise<{ importedCount: number; skippedCount: number; employees: EmployeeRecord[] }> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const parsed = csvImportRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid CSV import request.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const existingEmployees = await this.repo.listEmployees(eventId);
    const preview = previewEmployeeCsv(parsed.data.csvText, {
      defaultCountryCode: parsed.data.defaultCountryCode,
      existingEmployees,
      replaceExisting: parsed.data.replaceExisting,
    });

    const now = new Date().toISOString();
    const newRecords: EmployeeRecord[] = preview.rows
      .filter((row) => row.status === 'valid' && row.normalized)
      .map((row) => {
        const norm = row.normalized!;
        // When replacing a roster, preserve existing employee record IDs for matching corporate identities
        const existingMatch = parsed.data.replaceExisting
          ? existingEmployees.find(
              (e) =>
                (norm.entraObjectId && e.entraObjectId && e.entraObjectId === norm.entraObjectId) ||
                (norm.corporateEmail &&
                  e.corporateEmail &&
                  normalizeEmail(e.corporateEmail) === normalizeEmail(norm.corporateEmail)) ||
                (norm.employeeId &&
                  e.employeeId &&
                  normalizeEmployeeId(e.employeeId) === normalizeEmployeeId(norm.employeeId))
            )
          : undefined;

        return {
          id: existingMatch?.id ?? `emp_${crypto.randomUUID().slice(0, 12)}`,
          eventId,
          employeeName: norm.employeeName,
          mobileNumber: norm.mobileNumber,
          corporateEmail: norm.corporateEmail,
          employeeId: norm.employeeId,
          entraObjectId: norm.entraObjectId ?? existingMatch?.entraObjectId,
          whatsappOptIn: norm.whatsappOptIn,
          teamsAuthorized: norm.teamsAuthorized,
          createdAt: existingMatch?.createdAt ?? now,
          updatedAt: now,
        };
      });

    if (parsed.data.replaceExisting) {
      const employees = await this.repo.replaceEmployees(eventId, newRecords);
      return {
        importedCount: newRecords.length,
        skippedCount: preview.totalRows - newRecords.length,
        employees,
      };
    }

    for (const record of newRecords) {
      await this.repo.putEmployee(record);
    }

    const employees = await this.repo.listEmployees(eventId);
    return {
      importedCount: newRecords.length,
      skippedCount: preview.totalRows - newRecords.length,
      employees,
    };
  }

  async addEmployee(identity: AuthIdentity, eventId: string, input: unknown): Promise<EmployeeRecord> {
    await this.eventService.getAuthorizedEvent(identity, eventId);

    const raw = (input ?? {}) as Record<string, unknown>;
    const normalizedPhone =
      typeof raw.mobileNumber === 'string'
        ? normalizePhoneNumber(raw.mobileNumber).normalized
        : '';

    const parsed = employeeInputSchema.safeParse({
      ...raw,
      mobileNumber: normalizedPhone,
      corporateEmail: normalizeEmail(typeof raw.corporateEmail === 'string' ? raw.corporateEmail : undefined),
      employeeId: normalizeEmployeeId(typeof raw.employeeId === 'string' ? raw.employeeId : undefined),
      entraObjectId: normalizeEntraObjectId(
        typeof raw.entraObjectId === 'string' ? raw.entraObjectId : undefined
      ),
    });

    if (!parsed.success) {
      throw new BadRequestError('Invalid employee record.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const existing = await this.repo.listEmployees(eventId);
    this.assertNoDuplicateIdentity(
      existing,
      parsed.data.corporateEmail,
      parsed.data.employeeId,
      parsed.data.entraObjectId
    );

    const now = new Date().toISOString();
    const record: EmployeeRecord = {
      id: `emp_${crypto.randomUUID().slice(0, 12)}`,
      eventId,
      employeeName: parsed.data.employeeName,
      mobileNumber: parsed.data.mobileNumber,
      corporateEmail: parsed.data.corporateEmail,
      employeeId: parsed.data.employeeId,
      entraObjectId: parsed.data.entraObjectId,
      whatsappOptIn: parsed.data.whatsappOptIn,
      teamsAuthorized: parsed.data.teamsAuthorized,
      createdAt: now,
      updatedAt: now,
    };

    return this.repo.putEmployee(record);
  }

  async updateEmployee(
    identity: AuthIdentity,
    eventId: string,
    employeeRecordId: string,
    input: unknown
  ): Promise<EmployeeRecord> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const existingRecord = await this.repo.getEmployee(eventId, employeeRecordId);
    if (!existingRecord) {
      throw new NotFoundError('Employee record not found.', 'EMPLOYEE_NOT_FOUND');
    }

    const raw = (input ?? {}) as Record<string, unknown>;
    const phoneOverride =
      typeof raw.mobileNumber === 'string'
        ? normalizePhoneNumber(raw.mobileNumber).normalized
        : undefined;

    const parsed = updateEmployeeSchema.safeParse({
      ...raw,
      mobileNumber: phoneOverride,
    });
    if (!parsed.success) {
      throw new BadRequestError('Invalid employee update.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const nextEmail =
      parsed.data.corporateEmail !== undefined
        ? normalizeEmail(parsed.data.corporateEmail)
        : existingRecord.corporateEmail;
    const nextEmpId =
      parsed.data.employeeId !== undefined
        ? normalizeEmployeeId(parsed.data.employeeId)
        : existingRecord.employeeId;

    if (!nextEmail && !nextEmpId) {
      throw new BadRequestError(
        'Either corporateEmail or employeeId is required for authoritative voter matching.',
        'MISSING_CORPORATE_IDENTITY'
      );
    }

    const nextEntraOid =
      parsed.data.entraObjectId !== undefined
        ? normalizeEntraObjectId(parsed.data.entraObjectId)
        : existingRecord.entraObjectId;

    const all = await this.repo.listEmployees(eventId);
    this.assertNoDuplicateIdentity(
      all.filter((e) => e.id !== employeeRecordId),
      nextEmail,
      nextEmpId,
      nextEntraOid
    );

    const updated: EmployeeRecord = {
      ...existingRecord,
      employeeName: parsed.data.employeeName ?? existingRecord.employeeName,
      mobileNumber: parsed.data.mobileNumber ?? existingRecord.mobileNumber,
      corporateEmail: nextEmail,
      employeeId: nextEmpId,
      entraObjectId: nextEntraOid,
      whatsappOptIn: parsed.data.whatsappOptIn ?? existingRecord.whatsappOptIn,
      teamsAuthorized: parsed.data.teamsAuthorized ?? existingRecord.teamsAuthorized,
      updatedAt: new Date().toISOString(),
    };

    return this.repo.putEmployee(updated);
  }

  async deleteEmployee(
    identity: AuthIdentity,
    eventId: string,
    employeeRecordId: string
  ): Promise<void> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const existing = await this.repo.getEmployee(eventId, employeeRecordId);
    if (!existing) {
      throw new NotFoundError('Employee record not found.', 'EMPLOYEE_NOT_FOUND');
    }
    await this.repo.deleteEmployee(eventId, employeeRecordId);
  }

  private assertNoDuplicateIdentity(
    existing: EmployeeRecord[],
    email: string | undefined,
    employeeId: string | undefined,
    entraObjectId?: string | undefined
  ): void {
    if (email && existing.some((e) => normalizeEmail(e.corporateEmail) === email)) {
      throw new ConflictError(`An employee with corporate email ${email} already exists in this event.`, 'DUPLICATE_EMAIL');
    }
    if (employeeId && existing.some((e) => normalizeEmployeeId(e.employeeId) === employeeId)) {
      throw new ConflictError(`An employee with employee ID ${employeeId} already exists in this event.`, 'DUPLICATE_EMPLOYEE_ID');
    }
    if (entraObjectId && existing.some((e) => normalizeEntraObjectId(e.entraObjectId) === entraObjectId)) {
      throw new ConflictError('An employee with this Microsoft Entra object ID already exists in this event.', 'DUPLICATE_ENTRA_OID');
    }
  }
}
