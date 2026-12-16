import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type {
  EmployeeRecord,
  EventRecord,
  PollOption,
  PollQuestion,
  PollRecord,
  PublishChannelSelection,
  QuestionType,
} from '@eventvote/shared';
import {
  ChevronDown,
  Eye,
  GripVertical,
  Lock,
  Plus,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import {
  cn,
  formatDateTime,
  fromLocalDateTimeInputValue,
  toLocalDateTimeInputValue,
} from '@/lib/utils';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Switch,
} from '@/components/ui/dropdown-menu';
import { Input, Label } from '@/components/ui/input';
import { MobileVoteCard } from '@/components/polls/MobileVoteCard';

function makeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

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

export function PollBuilderPage() {
  const { eventId = '', pollId } = useParams();
  const isEditing = Boolean(pollId);
  const navigate = useNavigate();

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [existingPoll, setExistingPoll] = useState<PollRecord | null>(null);
  const [loading, setLoading] = useState(true);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deadline, setDeadline] = useState('');
  const [questions, setQuestions] = useState<PollQuestion[]>([createDefaultQuestion()]);
  const [channels, setChannels] = useState<PublishChannelSelection>('both');
  const [scheduledReminderAt, setScheduledReminderAt] = useState('');

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewAnswers, setPreviewAnswers] = useState<
    Record<string, { selectedOptionIds: string[]; nominationNote: string }>
  >({});
  const [employeePickerQuestionId, setEmployeePickerQuestionId] = useState<string | null>(null);
  const [employeeSearch, setEmployeeSearch] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPublishedOrClosed = existingPoll !== null && existingPoll.status !== 'draft';

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [evtRes, empRes] = await Promise.all([
          api.getEvent(eventId),
          api.listEmployees(eventId),
        ]);
        setEvent(evtRes.event);
        setEmployees(empRes.employees);

        if (pollId) {
          const { poll } = await api.getPoll(eventId, pollId);
          setExistingPoll(poll);
          setTitle(poll.title);
          setDescription(poll.description ?? '');
          setDeadline(toLocalDateTimeInputValue(poll.deadline));
          setQuestions(poll.questions);
        } else {
          setDeadline(toLocalDateTimeInputValue(evtRes.event.closingTime));
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load poll builder.');
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [eventId, pollId]);

  const updateQuestion = (qId: string, updater: (q: PollQuestion) => PollQuestion) => {
    if (isPublishedOrClosed) return;
    setQuestions((prev) => prev.map((q) => (q.id === qId ? updater(q) : q)));
  };

  const changeQuestionType = (qId: string, nextType: QuestionType) => {
    updateQuestion(qId, (q) => {
      if (nextType === 'yes_no') {
        return {
          ...q,
          type: nextType,
          options: [
            { id: makeId('opt'), label: 'Yes' },
            { id: makeId('opt'), label: 'No' },
          ],
        };
      }
      return {
        ...q,
        type: nextType,
        targetEmployeeRecordId: undefined,
        targetEmployeeId: undefined,
        targetCorporateEmail: undefined,
        options:
          q.type === 'yes_no'
            ? [
                { id: makeId('opt'), label: '' },
                { id: makeId('opt'), label: '' },
              ]
            : q.options,
      };
    });
  };

  const addCustomOption = (qId: string) => {
    updateQuestion(qId, (q) => ({
      ...q,
      options: [...q.options, { id: makeId('opt'), label: '' }],
    }));
  };

  const addEmployeeOption = (qId: string, emp: EmployeeRecord) => {
    updateQuestion(qId, (q) => {
      // Replace an empty placeholder option first so the user doesn't have to clean up blanks
      const blankIdx = q.options.findIndex((o) => !o.label.trim());
      const newOpt: PollOption = {
        id: makeId('opt'),
        label: emp.employeeName,
        linkedEmployeeRecordId: emp.id,
        linkedEmployeeId: emp.employeeId,
        linkedCorporateEmail: emp.corporateEmail,
        linkedEntraObjectId: emp.entraObjectId,
      };
      if (blankIdx >= 0) {
        const copy = [...q.options];
        copy[blankIdx] = newOpt;
        return { ...q, options: copy };
      }
      return { ...q, options: [...q.options, newOpt] };
    });
  };

  const moveOption = (qId: string, idx: number, dir: -1 | 1) => {
    updateQuestion(qId, (q) => {
      const target = idx + dir;
      if (target < 0 || target >= q.options.length) return q;
      const copy = [...q.options];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return { ...q, options: copy };
    });
  };

  const handleSave = async (shouldPublish: boolean) => {
    setError(null);
    setSaving(true);
    try {
      const derivedTitle = title.trim() || questions[0]?.prompt.trim() || 'Untitled Poll';
      const deadlineIso = fromLocalDateTimeInputValue(deadline);

      let savedPoll: PollRecord;
      if (isEditing && existingPoll) {
        const payload = isPublishedOrClosed
          ? { title: derivedTitle, description: description.trim() || undefined, deadline: deadlineIso }
          : {
              title: derivedTitle,
              description: description.trim() || undefined,
              deadline: deadlineIso,
              questions,
            };
        const res = await api.updatePoll(eventId, existingPoll.id, payload);
        savedPoll = res.poll;
      } else {
        const res = await api.createPoll(eventId, {
          title: derivedTitle,
          description: description.trim() || undefined,
          deadline: deadlineIso,
          questions,
        });
        savedPoll = res.poll;
      }

      if (shouldPublish && savedPoll.status === 'draft') {
        await api.publishPoll(eventId, savedPoll.id, {
          channels,
          scheduledReminderAt: scheduledReminderAt
            ? fromLocalDateTimeInputValue(scheduledReminderAt)
            : undefined,
        });
        navigate(`/events/${eventId}/polls/${savedPoll.id}/results`);
      } else {
        navigate(`/events/${eventId}?tab=polls`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save poll.');
    } finally {
      setSaving(false);
    }
  };

  const pickerEmployees = employees.filter((emp) => {
    if (!employeeSearch.trim()) return true;
    const q = employeeSearch.toLowerCase();
    return (
      emp.employeeName.toLowerCase().includes(q) ||
      (emp.corporateEmail ?? '').toLowerCase().includes(q) ||
      (emp.employeeId ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <AppShell>
      {loading || !event ? (
        <div className="py-16 text-center text-sm text-slate-500">Loading poll builder...</div>
      ) : (
        <div className="max-w-2xl space-y-5">
          {/* Breadcrumb matching Image 2 left panel */}
          <nav className="flex items-center gap-1.5 text-sm text-slate-500">
            <Link to="/events" className="text-[#1D6CF2] hover:underline">
              Events
            </Link>
            <span>/</span>
            <Link to={`/events/${event.id}?tab=polls`} className="text-[#1D6CF2] hover:underline">
              {event.title}
            </Link>
            <span>/</span>
            <span className="text-slate-800 font-medium">
              {isEditing ? (isPublishedOrClosed ? 'Poll settings' : 'Edit poll') : 'Create poll'}
            </span>
          </nav>

          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {isEditing ? (isPublishedOrClosed ? existingPoll?.title : 'Edit poll') : 'Create poll'}
          </h1>

          {isPublishedOrClosed && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Lock className="h-4 w-4 mt-0.5 shrink-0 text-amber-700" />
              <div>
                <p className="font-medium">Questions are locked after publishing</p>
                <p className="text-xs text-amber-800 mt-0.5">
                  To protect ballot integrity, question prompts, types, and options cannot be changed
                  once a poll is published. You can still update the title or deadline (up to the event
                  closing time).
                </p>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          )}

          <Card>
            <CardContent className="p-6 space-y-6">
              {/* Poll Title */}
              <div className="space-y-1.5">
                <Label htmlFor="poll-title">Poll title *</Label>
                <Input
                  id="poll-title"
                  placeholder="e.g. Employee of the Year"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={existingPoll?.status === 'closed'}
                />
              </div>

              {/* Questions list */}
              <div className="space-y-6">
                {questions.map((question, qIndex) => (
                  <div
                    key={question.id}
                    className={cn(
                      'space-y-4',
                      qIndex > 0 && 'pt-6 border-t border-slate-200'
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <Label htmlFor={`q-prompt-${question.id}`}>
                        {questions.length > 1 ? `Question ${qIndex + 1} *` : 'Question *'}
                      </Label>
                      {questions.length > 1 && !isPublishedOrClosed && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-rose-600 h-7 px-2"
                          onClick={() =>
                            setQuestions((prev) => prev.filter((item) => item.id !== question.id))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove question
                        </Button>
                      )}
                    </div>

                    <Input
                      id={`q-prompt-${question.id}`}
                      placeholder="Who should receive the Employee of the Year award?"
                      value={question.prompt}
                      disabled={isPublishedOrClosed}
                      onChange={(e) =>
                        updateQuestion(question.id, (q) => ({ ...q, prompt: e.target.value }))
                      }
                    />

                    {/* Question type segmented control matching Image 2 */}
                    <div className="space-y-1.5">
                      <Label>Question type *</Label>
                      <div className="grid grid-cols-3 rounded-lg border border-slate-200 overflow-hidden">
                        {(
                          [
                            { value: 'yes_no', label: 'Yes/No' },
                            { value: 'single_choice', label: 'Pick one' },
                            { value: 'multiple_choice', label: 'Pick several' },
                          ] as const
                        ).map((opt) => {
                          const active = question.type === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={isPublishedOrClosed}
                              onClick={() => changeQuestionType(question.id, opt.value)}
                              className={cn(
                                'py-2 text-sm font-medium transition-colors cursor-pointer disabled:cursor-not-allowed',
                                active
                                  ? 'bg-[#1D6CF2] text-white'
                                  : 'bg-white text-slate-700 hover:bg-slate-50'
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Optional target employee for Yes/No self-vote safeguard */}
                    {question.type === 'yes_no' && employees.length > 0 && (
                      <div className="space-y-1.5">
                        <Label className="text-xs text-slate-600">
                          Optional: Employee subject of this Yes/No question (prevents self-voting)
                        </Label>
                        <select
                          disabled={isPublishedOrClosed}
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700"
                          value={question.targetEmployeeRecordId ?? ''}
                          onChange={(e) => {
                            const emp = employees.find((item) => item.id === e.target.value);
                            updateQuestion(question.id, (q) => ({
                              ...q,
                              targetEmployeeRecordId: emp?.id,
                              targetEmployeeId: emp?.employeeId,
                              targetCorporateEmail: emp?.corporateEmail,
                              targetEntraObjectId: emp?.entraObjectId,
                            }));
                          }}
                        >
                          <option value="">None (general Yes/No question)</option>
                          {employees.map((emp) => (
                            <option key={emp.id} value={emp.id}>
                              {emp.employeeName} ({emp.corporateEmail ?? emp.employeeId})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Options editor matching Image 2 */}
                    <div className="space-y-2">
                      <Label>Options *</Label>
                      <div className="space-y-2.5">
                        {question.options.map((option, optIdx) => (
                          <div key={option.id} className="space-y-1.5">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isPublishedOrClosed}
                                onClick={() => moveOption(question.id, optIdx, optIdx === 0 ? 1 : -1)}
                                title="Reorder option"
                                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-40"
                              >
                                <GripVertical className="h-4 w-4" />
                              </button>
                              <div className="relative flex-1">
                                <Input
                                  placeholder={`Option ${optIdx + 1}`}
                                  value={option.label}
                                  disabled={isPublishedOrClosed || question.type === 'yes_no'}
                                  onChange={(e) =>
                                    updateQuestion(question.id, (q) => ({
                                      ...q,
                                      options: q.options.map((o) =>
                                        o.id === option.id ? { ...o, label: e.target.value } : o
                                      ),
                                    }))
                                  }
                                />
                                {option.linkedEmployeeRecordId && (
                                  <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-[#1D6CF2]">
                                    Linked employee
                                  </span>
                                )}
                              </div>
                              {question.type !== 'yes_no' && !isPublishedOrClosed && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  disabled={question.options.length <= 2}
                                  aria-label="Remove option"
                                  onClick={() =>
                                    updateQuestion(question.id, (q) => ({
                                      ...q,
                                      options: q.options.filter((o) => o.id !== option.id),
                                    }))
                                  }
                                >
                                  <Trash2 className="h-4 w-4 text-slate-400 hover:text-rose-600" />
                                </Button>
                              )}
                            </div>
                            {question.type !== 'yes_no' && (
                              <div className="pl-8 pr-10">
                                <Input
                                  className="h-8 text-xs text-slate-600"
                                  placeholder="Optional nominee description visible to voters (e.g. role or achievement)"
                                  maxLength={300}
                                  value={option.description ?? ''}
                                  disabled={isPublishedOrClosed}
                                  onChange={(e) =>
                                    updateQuestion(question.id, (q) => ({
                                      ...q,
                                      options: q.options.map((o) =>
                                        o.id === option.id
                                          ? { ...o, description: e.target.value || undefined }
                                          : o
                                      ),
                                    }))
                                  }
                                />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {question.type !== 'yes_no' && !isPublishedOrClosed && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="outline" size="sm" className="mt-1">
                              <Plus className="h-3.5 w-3.5" />
                              Add option
                              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start">
                            <DropdownMenuItem onSelect={() => addCustomOption(question.id)}>
                              <Plus className="h-4 w-4" />
                              <span>Add custom option</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                setEmployeeSearch('');
                                setEmployeePickerQuestionId(question.id);
                              }}
                            >
                              <UserPlus className="h-4 w-4" />
                              <span>Add from employee list ({employees.length})</span>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>

                    {/* Nomination note toggle */}
                    <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
                      <div>
                        <p className="text-sm font-medium text-slate-800">
                          Allow optional nomination note
                        </p>
                        <p className="text-xs text-slate-500">
                          Voters can attach a short anonymous comment explaining their selection.
                        </p>
                      </div>
                      <Switch
                        checked={question.allowNominationNote}
                        disabled={isPublishedOrClosed}
                        onCheckedChange={(checked) =>
                          updateQuestion(question.id, (q) => ({
                            ...q,
                            allowNominationNote: checked,
                          }))
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>

              {!isPublishedOrClosed && (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className="text-[#1D6CF2] border-blue-200 hover:bg-blue-50/60"
                    onClick={() => setQuestions((prev) => [...prev, createDefaultQuestion()])}
                  >
                    <Plus className="h-4 w-4" />
                    Add another question
                  </Button>
                </div>
              )}

              {/* Voting deadline */}
              <div className="pt-4 border-t border-slate-200 space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="poll-deadline">Voting deadline *</Label>
                  <Input
                    id="poll-deadline"
                    type="datetime-local"
                    required
                    max={toLocalDateTimeInputValue(event.closingTime)}
                    value={deadline}
                    disabled={existingPoll?.status === 'closed'}
                    onChange={(e) => setDeadline(e.target.value)}
                    className="max-w-xs"
                  />
                  <p className="text-xs text-slate-500">
                    Must not be later than event closing time ({formatDateTime(event.closingTime)}).
                  </p>
                </div>

                {/* Publish channel selection (for draft/new polls) */}
                {!isPublishedOrClosed && (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                    <div>
                      <Label>Notification channels at publish time</Label>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Both channels deliver the exact same poll link. WhatsApp requires opt-in and
                        approved templates; Teams requires tenant app authorization and Entra OID.
                      </p>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          { id: 'both', label: 'WhatsApp + Teams' },
                          { id: 'whatsapp', label: 'WhatsApp only' },
                          { id: 'teams', label: 'Teams only' },
                          { id: 'none', label: 'Share link only' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setChannels(opt.id)}
                          className={cn(
                            'rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer',
                            channels === opt.id
                              ? 'border-[#1D6CF2] bg-[#E8F1FD] text-[#1D6CF2]'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {channels !== 'none' && (
                      <div className="space-y-1">
                        <Label htmlFor="sched-rem" className="text-xs text-slate-600">
                          Optional scheduled reminder for non-voters
                        </Label>
                        <Input
                          id="sched-rem"
                          type="datetime-local"
                          max={deadline}
                          value={scheduledReminderAt}
                          onChange={(e) => setScheduledReminderAt(e.target.value)}
                          className="max-w-xs h-8 text-xs"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Footer buttons matching Image 2 */}
              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                <Button type="button" variant="outline" onClick={() => setPreviewOpen(true)}>
                  <Eye className="h-4 w-4" />
                  Preview
                </Button>
                {!isPublishedOrClosed ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={() => void handleSave(false)}
                    >
                      Save draft
                    </Button>
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave(true)}
                    >
                      {saving ? 'Publishing...' : 'Publish'}
                    </Button>
                  </>
                ) : (
                  existingPoll?.status === 'active' && (
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave(false)}
                    >
                      {saving ? 'Saving...' : 'Save settings'}
                    </Button>
                  )
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Mobile Voting Preview Modal (matches Image 2 phone frame) */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-md bg-[#F6F8FB]">
          <DialogHeader>
            <DialogTitle className="text-center text-sm font-medium text-slate-500">
              Mobile voting preview
            </DialogTitle>
          </DialogHeader>
          <MobileVoteCard
            eventTitle={event?.title ?? 'Event'}
            pollTitle={title || questions[0]?.prompt || 'Poll'}
            pollDescription={description}
            deadline={fromLocalDateTimeInputValue(deadline) || new Date().toISOString()}
            questions={questions}
            answers={previewAnswers}
            onChangeAnswer={(qId, next) =>
              setPreviewAnswers((prev) => ({ ...prev, [qId]: next }))
            }
            previewMode
          />
        </DialogContent>
      </Dialog>

      {/* Employee Option Picker Modal */}
      <Dialog
        open={employeePickerQuestionId !== null}
        onOpenChange={(open) => {
          if (!open) setEmployeePickerQuestionId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add option from employee list</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              placeholder="Search event employees..."
              value={employeeSearch}
              onChange={(e) => setEmployeeSearch(e.target.value)}
            />
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
              {pickerEmployees.length === 0 ? (
                <p className="p-4 text-center text-sm text-slate-500">
                  No matching employees found. Upload employees in the Employees tab first.
                </p>
              ) : (
                pickerEmployees.map((emp) => (
                  <button
                    key={emp.id}
                    type="button"
                    onClick={() => {
                      if (employeePickerQuestionId) {
                        addEmployeeOption(employeePickerQuestionId, emp);
                      }
                      setEmployeePickerQuestionId(null);
                    }}
                    className="w-full flex items-center justify-between px-3.5 py-2.5 text-left hover:bg-slate-50 cursor-pointer"
                  >
                    <div>
                      <div className="text-sm font-medium text-slate-900">{emp.employeeName}</div>
                      <div className="text-xs text-slate-500">
                        {emp.corporateEmail ?? emp.employeeId}
                      </div>
                    </div>
                    <span className="text-xs font-medium text-[#1D6CF2]">Add</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
