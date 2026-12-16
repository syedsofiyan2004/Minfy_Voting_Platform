import type { AppContainer } from './container.js';
import { DEV_PERSONAS } from './auth/dev-auth.js';

/**
 * Seeds illustrative fictional local-dev data so the vertical slice is immediately testable.
 * Never invoked in production.
 */
export async function seedDevData(container: AppContainer): Promise<void> {
  const handler = DEV_PERSONAS['handler-1']!;
  const now = Date.now();
  const inFourDays = new Date(now + 4 * 24 * 60 * 60 * 1000).toISOString();
  const inFourDaysMinusHour = new Date(now + 4 * 24 * 60 * 60 * 1000 - 3600_000).toISOString();
  const inThirtyDays = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
  const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();

  // 1. Active Event: Annual Town Hall
  const townHall = await container.eventService.createEvent(handler, {
    title: 'Annual Town Hall',
    description: 'Year-end company town hall recognition awards and team initiative votes.',
    eventDate: inFourDays,
    closingTime: inFourDays,
  });

  await container.eventService.updateEvent(handler, townHall.id, { status: 'active' });

  const empA = await container.employeeService.addEmployee(handler, townHall.id, {
    employeeName: 'Example Employee A',
    mobileNumber: '+12025550101',
    corporateEmail: 'employee.a@example.com',
    employeeId: 'EMP-001',
    entraObjectId: '00000000-0000-4000-8000-000000000201',
    whatsappOptIn: true,
    teamsAuthorized: true,
  });
  const empB = await container.employeeService.addEmployee(handler, townHall.id, {
    employeeName: 'Example Employee B',
    mobileNumber: '+12025550102',
    corporateEmail: 'employee.b@example.com',
    employeeId: 'EMP-002',
    entraObjectId: '00000000-0000-4000-8000-000000000202',
    whatsappOptIn: true,
    teamsAuthorized: true,
  });
  const empC = await container.employeeService.addEmployee(handler, townHall.id, {
    employeeName: 'Example Employee C',
    mobileNumber: '+12025550103',
    corporateEmail: 'employee.c@example.com',
    employeeId: 'EMP-003',
    whatsappOptIn: false,
    teamsAuthorized: false,
  });

  const activePoll = await container.pollService.createPoll(handler, townHall.id, {
    title: 'Employee of the Year',
    description: 'Select the colleague who made the biggest positive impact this year.',
    deadline: inFourDaysMinusHour,
    questions: [
      {
        id: 'q-eoy',
        prompt: 'Who should receive the Employee of the Year award?',
        type: 'single_choice',
        allowNominationNote: true,
        options: [
          {
            id: 'opt-a',
            label: empA.employeeName,
            description: 'Led cross-team platform reliability and mentored new joiners.',
            linkedEmployeeRecordId: empA.id,
            linkedEmployeeId: empA.employeeId,
            linkedCorporateEmail: empA.corporateEmail,
            linkedEntraObjectId: empA.entraObjectId,
          },
          {
            id: 'opt-b',
            label: empB.employeeName,
            description: 'Delivered the customer onboarding overhaul ahead of schedule.',
            linkedEmployeeRecordId: empB.id,
            linkedEmployeeId: empB.employeeId,
            linkedCorporateEmail: empB.corporateEmail,
            linkedEntraObjectId: empB.entraObjectId,
          },
          {
            id: 'opt-c',
            label: empC.employeeName,
            description: 'Championed internal automation and security readiness.',
            linkedEmployeeRecordId: empC.id,
            linkedEmployeeId: empC.employeeId,
            linkedCorporateEmail: empC.corporateEmail,
          },
        ],
      },
    ],
  });

  await container.pollService.publishPoll(handler, townHall.id, activePoll.id, {
    channels: 'both',
  });

  // Record one initial ballot from Employee C (for Employee A) so results show live turnout
  await container.voteService.submitBallot(DEV_PERSONAS['emp-c']!, activePoll.id, {
    answers: [
      {
        questionId: 'q-eoy',
        selectedOptionIds: ['opt-a'],
        nominationNote: 'Consistently mentored new engineers across teams.',
      },
    ],
  });

  // Draft poll inside Town Hall
  await container.pollService.createPoll(handler, townHall.id, {
    title: 'Approve proposed initiative?',
    description: 'Quick Yes/No check for the Q1 flexible learning budget.',
    deadline: inFourDaysMinusHour,
    questions: [
      {
        id: 'q-init',
        prompt: 'Should we adopt the proposed Q1 flexible learning stipend?',
        type: 'yes_no',
        allowNominationNote: false,
        options: [
          { id: 'opt-yes', label: 'Yes' },
          { id: 'opt-no', label: 'No' },
        ],
      },
    ],
  });

  // 2. Draft Event: Wellness Week
  await container.eventService.createEvent(handler, {
    title: 'Wellness Week',
    description: 'Upcoming spring wellness workshops and team activities.',
    eventDate: inThirtyDays,
    closingTime: inThirtyDays,
  });

  // 3. Closed Event: Summer Social
  const summer = await container.eventService.createEvent(handler, {
    title: 'Summer Social',
    description: 'Annual summer team outing venue selection.',
    eventDate: tenDaysAgo,
    closingTime: tenDaysAgo,
  });
  await container.eventService.updateEvent(handler, summer.id, { status: 'closed' });
}
