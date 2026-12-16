import React, { useEffect, useState } from 'react';
import type { EmployeeRecord, PollQuestion, QuestionType } from '@eventvote/shared';
import { ChevronDown, ChevronUp, Plus, Trash2, UserPlus } from 'lucide-react';
import { cn, makeId } from '@/lib/utils';
import type { QuestionErrors } from '@/lib/validation';
import { Button } from '@/components/ui/button';
import { ChoiceGroup } from '@/components/ui/choice-group';
import { Field } from '@/components/ui/field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const MAX_OPTIONS = 50;

interface QuestionEditorProps {
  question: PollQuestion;
  index: number;
  total: number;
  /** Published/closed polls: ballot-affecting fields are read-only. */
  locked: boolean;
  employees: EmployeeRecord[];
  errors?: QuestionErrors;
  onChange: (updater: (q: PollQuestion) => PollQuestion) => void;
  onRemove: () => void;
  onPickEmployees: () => void;
}

export function QuestionEditor({
  question,
  index,
  total,
  locked,
  employees,
  errors,
  onChange,
  onRemove,
  onPickEmployees,
}: QuestionEditorProps) {
  const [focusOptionId, setFocusOptionId] = useState<string | null>(null);
  const [openDescriptions, setOpenDescriptions] = useState<Set<string>>(
    () => new Set(question.options.filter((o) => o.description).map((o) => o.id))
  );
  const isYesNo = question.type === 'yes_no';
  const heading = total > 1 ? `Question ${index + 1}` : 'Question';
  const hasLinked = question.options.some((o) => o.linkedEmployeeRecordId);
  const noteLabelId = `note-label-${question.id}`;

  // Move focus into a freshly added option so people can keep typing (Enter adds the next one).
  useEffect(() => {
    if (!focusOptionId) return;
    document.getElementById(`opt-${focusOptionId}`)?.focus();
    setFocusOptionId(null);
  }, [focusOptionId, question.options]);

  const changeType = (nextType: QuestionType) => {
    onChange((q) => {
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
        targetEntraObjectId: undefined,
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

  const addOptionAfter = (afterIndex: number | null) => {
    const id = makeId('opt');
    onChange((q) => {
      if (q.options.length >= MAX_OPTIONS) return q;
      const next = [...q.options];
      next.splice(afterIndex === null ? next.length : afterIndex + 1, 0, { id, label: '' });
      return { ...q, options: next };
    });
    setFocusOptionId(id);
  };

  const moveOption = (idx: number, dir: -1 | 1) => {
    onChange((q) => {
      const target = idx + dir;
      if (target < 0 || target >= q.options.length) return q;
      const copy = [...q.options];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return { ...q, options: copy };
    });
  };

  const updateOption = (optionId: string, patch: Partial<PollQuestion['options'][number]>) => {
    onChange((q) => ({
      ...q,
      options: q.options.map((o) => (o.id === optionId ? { ...o, ...patch } : o)),
    }));
  };

  return (
    <div className="space-y-5">
      <Field
        label={heading}
        required
        error={errors?.prompt}
        aside={
          <span className="flex items-center gap-3">
            <span>{question.prompt.length}/400</span>
            {total > 1 && !locked && (
              <button
                type="button"
                onClick={onRemove}
                className="inline-flex items-center gap-1 rounded font-medium text-rose-700 hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Remove<span className="sr-only"> question {index + 1}</span>
              </button>
            )}
          </span>
        }
      >
        {(c) => (
          <Input
            {...c}
            maxLength={400}
            placeholder="Who should receive the Employee of the Year award?"
            value={question.prompt}
            disabled={locked}
            onChange={(e) => onChange((q) => ({ ...q, prompt: e.target.value }))}
          />
        )}
      </Field>

      <ChoiceGroup
        legend="Question type"
        required
        name={`qtype-${question.id}`}
        value={question.type}
        disabled={locked}
        onChange={changeType}
        options={[
          { value: 'yes_no', label: 'Yes/No' },
          { value: 'single_choice', label: 'Pick one' },
          { value: 'multiple_choice', label: 'Pick several' },
        ]}
      />

      {isYesNo ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-700">Options</p>
          <div className="flex gap-2">
            {['Yes', 'No'].map((label) => (
              <span
                key={label}
                className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-700"
              >
                {label}
              </span>
            ))}
          </div>
          {employees.length > 0 && (
            <details className="rounded-lg border border-slate-200 px-3.5 py-2.5">
              <summary className="select-none text-sm font-medium text-slate-700">
                Question is about a specific employee
              </summary>
              <div className="pt-3">
                <Field
                  label="Employee this question is about"
                  optional
                  hint="That employee will not be able to answer, which prevents voting on themselves."
                >
                  {(c) => (
                    <NativeSelect
                      {...c}
                      disabled={locked}
                      value={question.targetEmployeeRecordId ?? ''}
                      onChange={(e) => {
                        const emp = employees.find((item) => item.id === e.target.value);
                        onChange((q) => ({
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
                    </NativeSelect>
                  )}
                </Field>
              </div>
            </details>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <p id={`opts-label-${question.id}`} className="text-sm font-medium text-slate-700">
            Options
            <span aria-hidden="true" className="ml-0.5 text-rose-600">
              *
            </span>
            <span className="sr-only"> (required, at least two)</span>
          </p>
          <ul aria-labelledby={`opts-label-${question.id}`} className="space-y-3">
            {question.options.map((option, optIdx) => {
              const optionError = errors?.optionLabels[option.id];
              const descOpen = openDescriptions.has(option.id) || Boolean(option.description);
              const errorId = `opt-err-${option.id}`;
              return (
                <li key={option.id} className="space-y-1.5">
                  <div className="flex items-start gap-1.5 sm:gap-2">
                    {!locked && (
                      <div className="flex flex-col pt-0.5">
                        <button
                          type="button"
                          onClick={() => moveOption(optIdx, -1)}
                          disabled={optIdx === 0}
                          aria-label={`Move option ${optIdx + 1} up`}
                          className="flex h-6 w-8 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30"
                        >
                          <ChevronUp className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveOption(optIdx, 1)}
                          disabled={optIdx === question.options.length - 1}
                          aria-label={`Move option ${optIdx + 1} down`}
                          className="flex h-6 w-8 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30"
                        >
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <Input
                        id={`opt-${option.id}`}
                        aria-label={`Option ${optIdx + 1}`}
                        aria-invalid={optionError ? true : undefined}
                        aria-describedby={optionError ? errorId : undefined}
                        maxLength={180}
                        placeholder={`Option ${optIdx + 1}`}
                        value={option.label}
                        disabled={locked}
                        onChange={(e) => updateOption(option.id, { label: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (!locked && option.label.trim()) addOptionAfter(optIdx);
                          }
                        }}
                      />
                      {optionError && (
                        <p id={errorId} className="text-xs font-medium text-rose-700">
                          {optionError}
                        </p>
                      )}
                      {option.linkedEmployeeRecordId && (
                        <p className="text-xs text-brand-strong">Linked employee · cannot vote for themselves</p>
                      )}
                      {descOpen ? (
                        <Input
                          className="h-9 text-sm sm:h-8 sm:text-xs"
                          aria-label={`Description for option ${optIdx + 1}`}
                          placeholder="Short description voters will see (e.g. role or achievement)"
                          maxLength={300}
                          value={option.description ?? ''}
                          disabled={locked}
                          onChange={(e) => updateOption(option.id, { description: e.target.value || undefined })}
                        />
                      ) : (
                        !locked && (
                          <button
                            type="button"
                            className="inline-flex min-h-6 items-center rounded text-xs font-medium text-brand-strong hover:underline"
                            onClick={() => setOpenDescriptions((prev) => new Set(prev).add(option.id))}
                          >
                            + Add description
                          </button>
                        )
                      )}
                    </div>
                    {!locked && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={question.options.length <= 2}
                        aria-label={`Remove option ${optIdx + 1}`}
                        onClick={() =>
                          onChange((q) => ({ ...q, options: q.options.filter((o) => o.id !== option.id) }))
                        }
                      >
                        <Trash2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {errors?.options && <p className="text-xs font-medium text-rose-700">{errors.options}</p>}
          {hasLinked && (
            <p className="text-xs text-slate-600">
              Employees linked from the roster cannot choose themselves, both in the form and on the server.
            </p>
          )}

          {!locked && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  disabled={question.options.length >= MAX_OPTIONS}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add option
                  <ChevronDown className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => addOptionAfter(null)}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Custom option</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onPickEmployees} disabled={employees.length === 0}>
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {employees.length === 0 ? 'From employee list (none uploaded)' : `From employee list (${employees.length})`}
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}

      <div
        className={cn(
          'flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-3'
        )}
      >
        <div className="min-w-0">
          <p id={noteLabelId} className="text-sm font-medium text-slate-800">
            Allow optional nomination note
          </p>
          <p className="text-xs text-slate-600">Voters can add a short anonymous reason with their choice.</p>
        </div>
        <Switch
          aria-labelledby={noteLabelId}
          checked={question.allowNominationNote}
          disabled={locked}
          onCheckedChange={(checked) => onChange((q) => ({ ...q, allowNominationNote: checked }))}
        />
      </div>
    </div>
  );
}
