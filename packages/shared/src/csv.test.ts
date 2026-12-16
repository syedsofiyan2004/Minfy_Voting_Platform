import { describe, expect, it } from 'vitest';
import { exportPollResultsCsv, normalizePhoneNumber, previewEmployeeCsv } from './index.js';
import type { PollResultsReport } from './types.js';

describe('normalizePhoneNumber', () => {
  it('normalizes formatted E.164 and national numbers', () => {
    expect(normalizePhoneNumber('+1 (202) 555-0101')).toEqual({
      valid: true,
      normalized: '+12025550101',
    });
    expect(normalizePhoneNumber('0091 98765 43210')).toEqual({
      valid: true,
      normalized: '+919876543210',
    });
    expect(normalizePhoneNumber('202-555-0199', '+1')).toEqual({
      valid: true,
      normalized: '+12025550199',
    });
  });

  it('rejects malformed numbers', () => {
    expect(normalizePhoneNumber('12345').valid).toBe(false);
    expect(normalizePhoneNumber('not-a-phone').valid).toBe(false);
  });
});

describe('previewEmployeeCsv', () => {
  it('validates, normalizes phones, requires corporate identity, and flags duplicates', () => {
    const csv = [
      'employee_name,mobile_number,corporate_email,employee_id,whatsapp_opt_in,teams_authorized',
      'Alice Example,+1 (202) 555-0101,Alice.Example@example.com,emp-001,true,true',
      'Bob Duplicate,+12025550102,alice.example@example.com,EMP-002,false,false',
      'Charlie Missing Identity,+12025550103,,,false,false',
      'Dana EmployeeId Only,202-555-0104,,EMP-004,yes,no',
    ].join('\n');

    const result = previewEmployeeCsv(csv, { defaultCountryCode: '+1' });
    expect(result.totalRows).toBe(4);
    expect(result.validCount).toBe(2);
    expect(result.duplicateCount).toBe(1);
    expect(result.invalidCount).toBe(1);

    expect(result.rows[0]?.status).toBe('valid');
    expect(result.rows[0]?.normalized?.mobileNumber).toBe('+12025550101');
    expect(result.rows[0]?.normalized?.corporateEmail).toBe('alice.example@example.com');
    expect(result.rows[0]?.normalized?.employeeId).toBe('EMP-001');
    expect(result.rows[0]?.normalized?.whatsappOptIn).toBe(true);

    expect(result.rows[1]?.status).toBe('duplicate');
    expect(result.rows[2]?.status).toBe('invalid');
    expect(result.rows[3]?.status).toBe('valid');
    expect(result.rows[3]?.normalized?.mobileNumber).toBe('+12025550104');
  });
});

describe('exportPollResultsCsv', () => {
  it('exports aggregate counts only and neutralizes CSV formula injection', () => {
    const report: PollResultsReport = {
      pollId: 'poll-1',
      eventId: 'evt-1',
      eventTitle: '=TownHall()',
      pollTitle: 'Award Vote',
      pollStatus: 'active',
      deadline: '2026-12-20T17:00:00.000Z',
      eligibleCount: 10,
      ballotCount: 6,
      turnoutPercent: 60,
      pendingCount: 4,
      questions: [
        {
          questionId: 'q1',
          prompt: 'Who should win?',
          type: 'single_choice',
          totalResponses: 6,
          options: [
            { optionId: 'o1', label: '+Candidate A', count: 4, percentage: 66.7 },
            { optionId: 'o2', label: 'Candidate B', count: 2, percentage: 33.3 },
          ],
          nominationNotes: [],
        },
      ],
      pendingVoters: [],
      deliverySummary: {
        total: 0,
        queued: 0,
        sent: 0,
        delivered: 0,
        failed: 0,
        skipped: 0,
        byChannel: {
          whatsapp: { queued: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 },
          teams: { queued: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 },
        },
      },
      scheduledReminders: [],
    };

    const csv = exportPollResultsCsv(report);
    expect(csv).toContain("'=TownHall()");
    expect(csv).toContain("'+Candidate A");
    expect(csv).toContain('60.0');
  });
});
