import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type {
  EmployeeRecord,
  EventRecord,
  PollOption,
  PollQuestion,
  PollRecord,
  PublishChannelSelection,
} from '@eventvote/shared';
import { Eye, Lock, Plus } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import {
  formatDateTime,
  formatRelativeTime,
  fromLocalDateTimeInputValue,
  makeId,
  pluralize,
  toLocalDateTimeInputValue,
} from '@/lib/utils';
import { useDocumentTitle, useUnsavedChangesGuard } from '@/lib/hooks';
import { hasPollErrors, validatePollDraft, type PollDraftErrors } from '@/lib/validation';
import { AppShell } from '@/components/layout/AppShell';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChoiceGroup, type ChoiceOption } from '@/components/ui/choice-group';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Field } from '@/components/ui/field';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { Breadcrumbs, PageHeader } from '@/components/ui/page-header';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { MobileVoteCard } from '@/components/polls/MobileVoteCard';
import { QuestionEditor } from '@/components/polls/QuestionEditor';
import { EmployeePickerDialog } from '@/components/polls/EmployeePickerDialog';

const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 50;

function createDefaultQuestion(): PollQuestion {
  return {
    id: makeId('q'),
    prompt: '',
    type: 'single_choice',
    allowNominationNote: false,
    options: [
      { id: makeId('opt'), label: '' },
      { id: makeId('opt'), label: '' },
    ],
  };
}

type PreviewAnswers = Record<string, { selectedOptionIds: string[]; nominationNote: string }>;

export function PollBuilderPage() {
  const { eventId = '', pollId } = useParams();
  const isEditing = Boolean(pollId);
  const navigate = useNavigate();
  const toast = useToast();
  const formRef = useRef<HTMLDivElement>(null);

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [existingPoll, setExistingPoll] = useState<PollRecord | null>(null);
  /** Set once a new poll has been saved, so a retry updates it rather than creating a duplicate. */
  const [savedDraftId, setSavedDraftId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deadline, setDeadline] = useState('');
  const [questions, setQuestions] = useState<PollQuestion[]>(() => [createDefaultQuestion()]);
  const [channels, setChannels] = useState<PublishChannelSelection>('both');
  const [scheduledReminderAt, setScheduledReminderAt] = useState('');
  const snapshot = useRef<string>('');

  const [attempt, setAttempt] = useState<null | 'draft' | 'publish'>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewAnswers, setPreviewAnswers] = useState<PreviewAnswers>({});
  const [pickerQuestionId, setPickerQuestionId] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPublishedOrClosed = existingPoll !== null && existingPoll.status !== 'draft';
  const isClosedPoll = existingPoll?.status === 'closed';
  const eventClosed = event?.status === 'closed' && !isPublishedOrClosed;

  const pageTitle = isEditing
    ? isPublishedOrClosed
      ? existingPoll?.title ?? 'Poll settings'
      : 'Edit poll'
    : 'Create poll';
  useDocumentTitle(pageTitle);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const [evtRes, empRes] = await Promise.all([api.getEvent(eventId), api.listEmployees(eventId)]);
        setEvent(evtRes.event);
        setEmployees(empRes.employees);
        // Pre-select the channels that can actually reach someone. Still fully editable.
        const wa = empRes.employees.some((e) => e.whatsappOptIn);
        const teams = empRes.employees.some((e) => e.teamsAuthorized && e.entraObjectId);
        setChannels(wa && teams ? 'both' : wa ? 'whatsapp' : teams ? 'teams' : 'none');

        let nextTitle = '';
        let nextDescription = '';
        let nextDeadline = toLocalDateTimeInputValue(evtRes.event.closingTime);
        let nextQuestions: PollQuestion[] = [createDefaultQuestion()];
        if (pollId) {
          const { poll } = await api.getPoll(eventId, pollId);
          setExistingPoll(poll);
          nextTitle = poll.title;
          nextDescription = poll.description ?? '';
          nextDeadline = toLocalDateTimeInputValue(poll.deadline);
          nextQuestions = poll.questions;
        }
        setTitle(nextTitle);
        setDescription(nextDescription);
        setDeadline(nextDeadline);
        setQuestions(nextQuestions);
        snapshot.current = JSON.stringify([nextTitle, nextDescription, nextDeadline, nextQuestions]);
      } catch (err) {
        setLoadError(err instanceof ApiClientError ? err.message : 'Unable to load poll builder.');
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [eventId, pollId]);

  const dirty =
    !loading &&
    snapshot.current !== '' &&
    snapshot.current !== JSON.stringify([title, description, deadline, questions]);
  useUnsavedChangesGuard(dirty && !saving);

  const reach = useMemo(
    () => ({
      total: employees.length,
      whatsapp: employees.filter((e) => e.whatsappOptIn).length,
      teams: employees.filter((e) => e.teamsAuthorized && e.entraObjectId).length,
    }),
    [employees]
  );

  const errors: PollDraftErrors | null = useMemo(() => {
    if (!attempt || !event) return null;
    return validatePollDraft({
      title,
      deadline,
      eventClosingTime: event.closingTime,
      questions: isPublishedOrClosed ? [] : questions,
      scheduledReminderAt: channels !== 'none' && !isPublishedOrClosed ? scheduledReminderAt : undefined,
      forPublish: attempt === 'publish',
    });
  }, [attempt, event, title, deadline, questions, scheduledReminderAt, channels, isPublishedOrClosed]);

  const updateQuestion = (qId: string, updater: (q: PollQuestion) => PollQuestion) => {
    if (isPublishedOrClosed) return;
    setQuestions((prev) => prev.map((q) => (q.id === qId ? updater(q) : q)));
  };

  const addEmployeeOptions = (qId: string, picked: EmployeeRecord[]) => {
    updateQuestion(qId, (q) => {
      const options = [...q.options];
      for (const emp of picked) {
        if (options.length >= MAX_OPTIONS && options.every((o) => o.label.trim())) break;
        const next: PollOption = {
          id: makeId('opt'),
          label: emp.employeeName,
          linkedEmployeeRecordId: emp.id,
          linkedEmployeeId: emp.employeeId,
          linkedCorporateEmail: emp.corporateEmail,
          linkedEntraObjectId: emp.entraObjectId,
        };
        // Reuse an empty placeholder row first so nobody has to clean up blanks.
        const blank = options.findIndex((o) => !o.label.trim());
        if (blank >= 0) options[blank] = next;
        else options.push(next);
      }
      return { ...q, options };
    });
  };

  const focusFirstInvalid = () => {
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  /** Creates the poll (once) or updates it, returning the saved record. */
  const persist = async (derivedTitle: string): Promise<PollRecord> => {
    const deadlineIso = fromLocalDateTimeInputValue(deadline);
    const targetId = existingPoll?.id ?? savedDraftId;
    if (targetId) {
      const payload = isPublishedOrClosed
        ? { title: derivedTitle, description: description.trim() || undefined, deadline: deadlineIso }
        : { title: derivedTitle, description: description.trim() || undefined, deadline: deadlineIso, questions };
      return (await api.updatePoll(eventId, targetId, payload)).poll;
    }
    const created = (
      await api.createPoll(eventId, {
        title: derivedTitle,
        description: description.trim() || undefined,
        deadline: deadlineIso,
        questions,
      })
    ).poll;
    setSavedDraftId(created.id);
    return created;
  };

  const derivedTitle = () => title.trim() || questions[0]?.prompt.trim() || 'Untitled Poll';

  const validate = (mode: 'draft' | 'publish'): boolean => {
    if (!event) return false;
    setAttempt(mode);
    const found = validatePollDraft({
      title,
      deadline,
      eventClosingTime: event.closingTime,
      questions: isPublishedOrClosed ? [] : questions,
      scheduledReminderAt: channels !== 'none' && !isPublishedOrClosed ? scheduledReminderAt : undefined,
      forPublish: mode === 'publish',
    });
    setError(null);
    if (hasPollErrors(found)) {
      focusFirstInvalid();
      return false;
    }
    return true;
  };

  const handleSaveDraft = async () => {
    if (!validate('draft')) return;
    setSaving(true);
    try {
      await persist(derivedTitle());
      snapshot.current = JSON.stringify([title, description, deadline, questions]);
      toast({ title: isPublishedOrClosed ? 'Settings saved' : 'Draft saved' });
      navigate(`/events/${eventId}?tab=polls`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save poll.');
    } finally {
      setSaving(false);
    }
  };

  const handlePublishClick = () => {
    if (!validate('publish')) return;
    setPublishOpen(true);
  };

  const confirmPublish = async () => {
    let saved: PollRecord;
    try {
      saved = await persist(derivedTitle());
    } catch (err) {
      throw new Error(err instanceof ApiClientError ? err.message : 'Unable to save poll.');
    }
    try {
      await api.publishPoll(eventId, saved.id, {
        channels,
        scheduledReminderAt:
          channels !== 'none' && scheduledReminderAt
            ? fromLocalDateTimeInputValue(scheduledReminderAt)
            : undefined,
      });
    } catch (err) {
      const reason = err instanceof ApiClientError ? err.message : 'Unable to publish poll.';
      throw new Error(`Your poll was saved as a draft, but publishing failed: ${reason}`);
    }
    snapshot.current = JSON.stringify([title, description, deadline, questions]);
    toast({
      title: 'Poll published',
      description:
        channels === 'none'
          ? 'Share the voting link with employees.'
          : 'Notifications are being sent in the background.',
    });
    navigate(`/events/${eventId}/polls/${saved.id}/results`);
  };

  const channelOptions: ChoiceOption<PublishChannelSelection>[] = [
    {
      value: 'both',
      label: 'WhatsApp + Teams',
      description: `Reaches ${reach.whatsapp} on WhatsApp and ${reach.teams} on Teams of ${pluralize(reach.total, 'employee')}.`,
    },
    {
      value: 'whatsapp',
      label: 'WhatsApp only',
      description: `Opted-in employees only: ${reach.whatsapp} of ${reach.total}.`,
    },
    {
      value: 'teams',
      label: 'Teams only',
      description: `Employees with the Teams app and a verified Entra ID: ${reach.teams} of ${reach.total}.`,
    },
    {
      value: 'none',
      label: 'Share link only',
      description: 'Nothing is sent. Copy the link from the results page and share it yourself.',
    },
  ];

  const channelWarning = (() => {
    if (channels === 'none') return null;
    if (reach.total === 0) return 'No employees uploaded yet. Add them in the Employees tab so they can be notified and allowed to vote.';
    const wa = reach.whatsapp > 0;
    const tm = reach.teams > 0;
    if (channels === 'whatsapp' && !wa) return 'No employee has opted in to WhatsApp, so nobody would be notified.';
    if (channels === 'teams' && !tm) return 'No employee is Teams-ready, so nobody would be notified.';
    if (channels === 'both' && !wa && !tm) return 'No employee can receive WhatsApp or Teams notifications right now.';
    return null;
  })();

  const alreadyAddedIds = new Set(
    (questions.find((q) => q.id === pickerQuestionId)?.options ?? [])
      .map((o) => o.linkedEmployeeRecordId)
      .filter((id): id is string => Boolean(id))
  );

  const deadlineIso = fromLocalDateTimeInputValue(deadline);

  return (
    <AppShell>
      {loading ? (
        <LoadingRegion label="Loading poll builder" className="max-w-2xl space-y-5">
          <Skeleton className="h-4 w-72" />
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-96 w-full" />
        </LoadingRegion>
      ) : loadError || !event ? (
        <Alert
          variant="error"
          title="Poll builder could not be loaded"
          action={
            <Button variant="outline" size="sm" onClick={() => navigate(`/events/${eventId}?tab=polls`)}>
              Back to event
            </Button>
          }
        >
          {loadError ?? 'Event not found.'}
        </Alert>
      ) : (
        <div className="max-w-2xl space-y-5">
          <div className="space-y-3">
            <Breadcrumbs
              items={[
                { label: 'Events', to: '/events' },
                { label: event.title, to: `/events/${event.id}?tab=polls` },
                { label: isEditing ? (isPublishedOrClosed ? 'Poll settings' : 'Edit poll') : 'Create poll' },
              ]}
            />
            <PageHeader title={pageTitle} />
          </div>

          {eventClosed && (
            <Alert variant="warning" title="This event is closed">
              New polls cannot be created or published in a closed event.
            </Alert>
          )}

          {isPublishedOrClosed && (
            <Alert variant="warning" title="Questions are locked after publishing">
              To protect ballot integrity, question text, types and options cannot change once a poll is
              published. You can still update the title or deadline (up to the event closing time).
            </Alert>
          )}

          {errors && hasPollErrors(errors) && (
            <Alert variant="error">Please fix the highlighted fields.</Alert>
          )}
          {error && <Alert variant="error">{error}</Alert>}

          <Card>
            <div>
              <div ref={formRef} className="space-y-6 p-4 pb-0 sm:p-6 sm:pb-0">
                {/* Poll name (optional) and description */}
                <div className="space-y-3">
                  <Field
                    label="Poll title"
                    optional
                    error={errors?.title}
                    hint="Shown to handlers. Defaults to your first question."
                  >
                    {(c) => (
                      <Input
                        {...c}
                        maxLength={160}
                        placeholder="e.g. Employee of the Year"
                        value={title}
                        disabled={isClosedPoll}
                        onChange={(e) => setTitle(e.target.value)}
                      />
                    )}
                  </Field>
                  <details className="group" open={Boolean(description)}>
                    <summary className="w-fit select-none rounded text-sm font-medium text-brand-strong hover:underline">
                      Add a description for voters
                    </summary>
                    <div className="pt-2">
                      <Field label="Description" optional aside={`${description.length}/1000`}>
                        {(c) => (
                          <Textarea
                            {...c}
                            rows={2}
                            maxLength={1000}
                            disabled={isClosedPoll}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                          />
                        )}
                      </Field>
                    </div>
                  </details>
                </div>

                {/* Questions */}
                <div className="space-y-6">
                  {questions.map((question, qIndex) => (
                    <div
                      key={question.id}
                      className={qIndex > 0 ? 'border-t border-slate-200 pt-6' : undefined}
                    >
                      <QuestionEditor
                        question={question}
                        index={qIndex}
                        total={questions.length}
                        locked={isPublishedOrClosed}
                        employees={employees}
                        errors={errors?.questions[question.id]}
                        onChange={(updater) => updateQuestion(question.id, updater)}
                        onRemove={() => setQuestions((prev) => prev.filter((q) => q.id !== question.id))}
                        onPickEmployees={() => setPickerQuestionId(question.id)}
                      />
                    </div>
                  ))}
                </div>

                {!isPublishedOrClosed && (
                  <Button
                    type="button"
                    variant="outline"
                    className="border-blue-200 text-brand-strong hover:bg-brand-soft/60"
                    disabled={questions.length >= MAX_QUESTIONS}
                    onClick={() => setQuestions((prev) => [...prev, createDefaultQuestion()])}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Add another question
                  </Button>
                )}

                {/* Deadline */}
                <div className="space-y-5 border-t border-slate-200 pt-6">
                  <Field
                    label="Voting deadline"
                    required
                    error={errors?.deadline}
                    hint={
                      <>
                        Must be on or before the event closing time ({formatDateTime(event.closingTime)}).
                        {deadline && !errors?.deadline && deadlineIso && (
                          <> Closes {formatRelativeTime(deadlineIso)}.</>
                        )}
                      </>
                    }
                  >
                    {(c) => (
                      <Input
                        {...c}
                        type="datetime-local"
                        max={toLocalDateTimeInputValue(event.closingTime)}
                        value={deadline}
                        disabled={isClosedPoll}
                        onChange={(e) => setDeadline(e.target.value)}
                        className="sm:max-w-xs"
                      />
                    )}
                  </Field>

                  {/* Publish channels (draft / new polls only) */}
                  {!isPublishedOrClosed && (
                    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                      <ChoiceGroup
                        legend="Notify employees when you publish"
                        name="publish-channels"
                        variant="cards"
                        value={channels}
                        onChange={setChannels}
                        hint="Every channel sends the same poll link. WhatsApp needs opt-in and an approved template; Teams needs the tenant app and a verified Entra ID."
                        options={channelOptions}
                      />
                      {channelWarning && (
                        <Alert variant="warning">
                          {channelWarning} Employees can still vote using the shared link.
                        </Alert>
                      )}
                      {channels !== 'none' && (
                        <Field
                          label="Scheduled reminder"
                          optional
                          error={errors?.reminder}
                          hint="Sent once to employees who have not voted by then."
                        >
                          {(c) => (
                            <Input
                              {...c}
                              type="datetime-local"
                              max={deadline || undefined}
                              value={scheduledReminderAt}
                              onChange={(e) => setScheduledReminderAt(e.target.value)}
                              className="sm:max-w-xs"
                            />
                          )}
                        </Field>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Sticky action bar keeps Preview / Save / Publish reachable on long polls and on phones. */}
              <div className="sticky bottom-0 z-10 mt-6 grid grid-cols-2 gap-2 rounded-b-xl border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:flex sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <Button type="button" variant="outline" onClick={() => setPreviewOpen(true)}>
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  Preview
                </Button>
                {!isPublishedOrClosed ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving || eventClosed}
                      onClick={() => void handleSaveDraft()}
                    >
                      Save draft
                    </Button>
                    <Button
                      type="button"
                      className="order-first col-span-2 sm:order-none sm:col-span-1"
                      disabled={saving || eventClosed}
                      onClick={handlePublishClick}
                    >
                      Publish
                    </Button>
                  </>
                ) : (
                  existingPoll?.status === 'active' && (
                    <Button
                      type="button"
                      className="order-first sm:order-none"
                      loading={saving}
                      onClick={() => void handleSaveDraft()}
                    >
                      {saving ? 'Saving…' : 'Save settings'}
                    </Button>
                  )
                )}
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Mobile voting preview */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="bg-canvas sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-center text-sm font-medium text-slate-700">
              Mobile voting preview
            </DialogTitle>
            <DialogDescription className="sr-only">
              This is how employees will see the poll on their phones. Selections here are not saved.
            </DialogDescription>
          </DialogHeader>
          <MobileVoteCard
            eventTitle={event?.title ?? 'Event'}
            pollTitle={title || questions[0]?.prompt || 'Poll'}
            pollDescription={description}
            deadline={fromLocalDateTimeInputValue(deadline) || new Date().toISOString()}
            questions={questions}
            answers={previewAnswers}
            onChangeAnswer={(qId, next) => setPreviewAnswers((prev) => ({ ...prev, [qId]: next }))}
            previewMode
          />
        </DialogContent>
      </Dialog>

      <EmployeePickerDialog
        open={pickerQuestionId !== null}
        onOpenChange={(open) => {
          if (!open) setPickerQuestionId(null);
        }}
        employees={employees}
        alreadyAddedIds={alreadyAddedIds}
        onAdd={(picked) => {
          if (pickerQuestionId) addEmployeeOptions(pickerQuestionId, picked);
        }}
      />

      {/* Publish confirmation: spells out exactly what will happen before anything is sent. */}
      <ConfirmDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title="Publish this poll?"
        description="Voting opens immediately. Questions and options will be locked once published."
        confirmLabel={channels === 'none' ? 'Publish poll' : 'Publish & notify'}
        onConfirm={confirmPublish}
      >
        <dl className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          <div className="flex justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-slate-600">Poll</dt>
            <dd className="min-w-0 truncate text-right font-medium text-slate-900">{derivedTitle()}</dd>
          </div>
          <div className="flex justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-slate-600">Questions</dt>
            <dd className="font-medium text-slate-900">{questions.length}</dd>
          </div>
          <div className="flex justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-slate-600">Eligible employees</dt>
            <dd className="font-medium text-slate-900">{reach.total}</dd>
          </div>
          <div className="flex justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-slate-600">Voting closes</dt>
            <dd className="text-right font-medium text-slate-900">
              {formatDateTime(deadlineIso || new Date().toISOString())}
              {deadlineIso && <span className="block text-xs font-normal text-slate-600">{formatRelativeTime(deadlineIso)}</span>}
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-3.5 py-2.5">
            <dt className="text-slate-600">Notifications</dt>
            <dd className="text-right font-medium text-slate-900">
              {channels === 'none' && 'None (share the link yourself)'}
              {channels === 'whatsapp' && `WhatsApp to up to ${reach.whatsapp}`}
              {channels === 'teams' && `Teams to up to ${reach.teams}`}
              {channels === 'both' && `WhatsApp (${reach.whatsapp}) + Teams (${reach.teams})`}
            </dd>
          </div>
          {channels !== 'none' && scheduledReminderAt && (
            <div className="flex justify-between gap-4 px-3.5 py-2.5">
              <dt className="text-slate-600">Reminder</dt>
              <dd className="text-right font-medium text-slate-900">
                {formatDateTime(fromLocalDateTimeInputValue(scheduledReminderAt))}
              </dd>
            </div>
          )}
        </dl>
        {event?.status === 'draft' && (
          <p className="mt-3 flex items-start gap-2 text-xs text-slate-600">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            This event is still a draft. Publishing activates it.
          </p>
        )}
      </ConfirmDialog>
    </AppShell>
  );
}
