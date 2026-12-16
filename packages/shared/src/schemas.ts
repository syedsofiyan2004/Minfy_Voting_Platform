import { z } from 'zod';
import { isValidE164 } from './phone.js';

export const isoDateTimeSchema = z
  .string()
  .min(1)
  .refine((val) => !Number.isNaN(Date.parse(val)), { message: 'Must be a valid ISO date/time' });

export const eventStatusSchema = z.enum(['draft', 'active', 'closed']);
export const pollStatusSchema = z.enum(['draft', 'active', 'closed']);
export const questionTypeSchema = z.enum(['yes_no', 'single_choice', 'multiple_choice']);
export const notificationChannelSchema = z.enum(['whatsapp', 'teams']);
export const publishChannelSelectionSchema = z.enum(['none', 'whatsapp', 'teams', 'both']);

export const createEventSchema = z.object({
  title: z.string().trim().min(2, 'Event title must be at least 2 characters').max(140),
  description: z.string().trim().max(2000).default(''),
  eventDate: isoDateTimeSchema,
  closingTime: isoDateTimeSchema,
  assignedHandlerIds: z.array(z.string().trim().min(1)).max(25).optional(),
});

export const updateEventSchema = z.object({
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(2000).optional(),
  eventDate: isoDateTimeSchema.optional(),
  closingTime: isoDateTimeSchema.optional(),
  status: eventStatusSchema.optional(),
  assignedHandlerIds: z.array(z.string().trim().min(1)).max(25).optional(),
});

export const employeeInputSchema = z
  .object({
    employeeName: z.string().trim().min(1, 'Employee name is required').max(120),
    mobileNumber: z
      .string()
      .trim()
      .refine((v) => isValidE164(v), { message: 'Mobile number must be valid E.164 format' }),
    corporateEmail: z.string().trim().email('Invalid corporate email').max(254).optional(),
    employeeId: z.string().trim().min(1).max(64).optional(),
    entraObjectId: z.string().trim().min(1).max(128).optional(),
    whatsappOptIn: z.boolean().default(false),
    teamsAuthorized: z.boolean().default(false),
  })
  .refine((data) => Boolean(data.corporateEmail || data.employeeId), {
    message: 'Either corporateEmail or employeeId is required for authoritative identity matching.',
    path: ['corporateEmail'],
  });

export const updateEmployeeSchema = z
  .object({
    employeeName: z.string().trim().min(1).max(120).optional(),
    mobileNumber: z
      .string()
      .trim()
      .refine((v) => isValidE164(v), { message: 'Mobile number must be valid E.164 format' })
      .optional(),
    corporateEmail: z.string().trim().email().max(254).optional().or(z.literal('')),
    employeeId: z.string().trim().max(64).optional(),
    entraObjectId: z.string().trim().max(128).optional(),
    whatsappOptIn: z.boolean().optional(),
    teamsAuthorized: z.boolean().optional(),
  });

export const csvImportRequestSchema = z.object({
  csvText: z.string().min(1, 'CSV content is required').max(2_000_000),
  defaultCountryCode: z
    .string()
    .regex(/^\+[1-9]\d{0,3}$/)
    .default('+1'),
  replaceExisting: z.boolean().default(false),
});

export const pollOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1, 'Option label is required').max(180),
  description: z.string().trim().max(300).optional(),
  linkedEmployeeRecordId: z.string().trim().min(1).optional(),
  linkedEmployeeId: z.string().trim().min(1).optional(),
  linkedCorporateEmail: z.string().trim().email().optional(),
  linkedEntraObjectId: z.string().trim().min(1).max(128).optional(),
});

export const pollQuestionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    prompt: z.string().trim().min(2, 'Question text is required').max(400),
    type: questionTypeSchema,
    options: z.array(pollOptionSchema).min(2, 'At least 2 options are required').max(50),
    allowNominationNote: z.boolean().default(false),
    maxSelections: z.number().int().min(1).max(50).optional(),
    targetEmployeeRecordId: z.string().trim().min(1).optional(),
    targetEmployeeId: z.string().trim().min(1).optional(),
    targetCorporateEmail: z.string().trim().email().optional(),
    targetEntraObjectId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (q) => {
      if (q.type === 'yes_no') {
        return q.options.length === 2;
      }
      return true;
    },
    { message: 'Yes/No questions must have exactly 2 options.', path: ['options'] }
  )
  .refine(
    (q) => {
      const ids = new Set(q.options.map((o) => o.id));
      return ids.size === q.options.length;
    },
    { message: 'Option IDs within a question must be unique.', path: ['options'] }
  );

export const createPollSchema = z.object({
  title: z.string().trim().min(2, 'Poll title is required').max(160),
  description: z.string().trim().max(1000).optional(),
  deadline: isoDateTimeSchema,
  questions: z.array(pollQuestionSchema).min(1, 'At least one question is required').max(20),
});

export const updatePollSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(1000).optional(),
  deadline: isoDateTimeSchema.optional(),
  questions: z.array(pollQuestionSchema).min(1).max(20).optional(),
});

export const publishPollSchema = z.object({
  channels: publishChannelSelectionSchema.default('none'),
  scheduledReminderAt: isoDateTimeSchema.optional(),
});

export const ballotAnswerSchema = z.object({
  questionId: z.string().trim().min(1),
  selectedOptionIds: z.array(z.string().trim().min(1)).min(1, 'Select at least one option'),
  nominationNote: z.string().trim().max(500).optional(),
});

export const submitBallotSchema = z.object({
  answers: z.array(ballotAnswerSchema).min(1),
});

export const sendReminderSchema = z.object({
  channels: z.array(notificationChannelSchema).min(1, 'Select at least one notification channel'),
});

export const scheduleReminderSchema = z.object({
  scheduledAt: isoDateTimeSchema,
  channels: z.array(notificationChannelSchema).min(1, 'Select at least one notification channel'),
});

export function expandChannelSelection(selection: z.infer<typeof publishChannelSelectionSchema>): ('whatsapp' | 'teams')[] {
  switch (selection) {
    case 'whatsapp':
      return ['whatsapp'];
    case 'teams':
      return ['teams'];
    case 'both':
      return ['whatsapp', 'teams'];
    case 'none':
    default:
      return [];
  }
}
