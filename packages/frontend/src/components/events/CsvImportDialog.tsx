import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CsvImportPreviewResult } from '@eventvote/shared';
import { AlertCircle, CheckCircle2, Download, FileText, Upload } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { cn, pluralize } from '@/lib/utils';
import { downloadTextFile, EMPLOYEE_CSV_TEMPLATE } from '@/lib/download';
import { isValidCountryCode, validateCsvFile } from '@/lib/validation';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChoiceGroup } from '@/components/ui/choice-group';
import { Field } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';

interface CsvImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: string;
  existingCount: number;
  onImported: () => void;
}

type RowFilter = 'all' | 'issues';

export function CsvImportDialog({
  open,
  onOpenChange,
  eventId,
  existingCount,
  onImported,
}: CsvImportDialogProps) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [defaultCountryCode, setDefaultCountryCode] = useState('+1');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [preview, setPreview] = useState<CsvImportPreviewResult | null>(null);
  const [rowFilter, setRowFilter] = useState<RowFilter>('all');
  const [validating, setValidating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const countryCodeValid = isValidCountryCode(defaultCountryCode);

  useEffect(() => {
    if (!open) return;
    setCsvText('');
    setFileName(null);
    setDefaultCountryCode('+1');
    setReplaceExisting(false);
    setPreview(null);
    setRowFilter('all');
    setError(null);
    setValidating(false);
    setImporting(false);
    setDragActive(false);
  }, [open]);

  const runPreview = useCallback(
    async (text: string, cc: string, replace: boolean) => {
      setError(null);
      setValidating(true);
      try {
        const res = await api.previewEmployeeCsv(eventId, {
          csvText: text,
          defaultCountryCode: cc.trim(),
          replaceExisting: replace,
        });
        setPreview(res.preview);
        setRowFilter(res.preview.invalidCount + res.preview.duplicateCount > 0 ? 'issues' : 'all');
      } catch (err) {
        setPreview(null);
        setError(err instanceof ApiClientError ? err.message : 'Unable to read this CSV.');
      } finally {
        setValidating(false);
      }
    },
    [eventId]
  );

  // Once a file has been validated, changing the import options re-validates automatically.
  const hasPreview = preview !== null;
  useEffect(() => {
    if (!open || !hasPreview || !csvText.trim() || !countryCodeValid) return;
    const timer = setTimeout(() => void runPreview(csvText, defaultCountryCode, replaceExisting), 350);
    return () => clearTimeout(timer);
    // Deliberately limited to the option values; csvText changes reset the preview elsewhere.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaceExisting, defaultCountryCode]);

  const loadFile = async (file: File) => {
    const problem = validateCsvFile(file);
    if (problem) {
      setError(problem);
      return;
    }
    if (!countryCodeValid) {
      setError('Fix the default country code first (for example +1 or +91).');
      return;
    }
    const text = await file.text();
    setCsvText(text);
    setFileName(file.name);
    await runPreview(text, defaultCountryCode, replaceExisting);
  };

  const handleCommit = async () => {
    if (!preview) return;
    setError(null);
    setImporting(true);
    try {
      const res = await api.importEmployeeCsv(eventId, {
        csvText,
        defaultCountryCode: defaultCountryCode.trim(),
        replaceExisting,
      });
      toast({
        title: `${pluralize(res.importedCount, 'employee')} ${replaceExisting ? 'now on the list' : 'imported'}`,
        description: res.skippedCount > 0 ? `${pluralize(res.skippedCount, 'row')} skipped.` : undefined,
      });
      onOpenChange(false);
      onImported();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to import employees.');
    } finally {
      setImporting(false);
    }
  };

  const visibleRows =
    preview?.rows.filter((r) => rowFilter === 'all' || r.status !== 'valid') ?? [];
  const busy = validating || importing;

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import employees from CSV</DialogTitle>
          <DialogDescription>
            Required columns: <code>employee_name</code>, <code>mobile_number</code> and{' '}
            <code>corporate_email</code> or <code>employee_id</code>. Optional: <code>entra_object_id</code>,{' '}
            <code>whatsapp_opt_in</code>, <code>teams_authorized</code>.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {error && <Alert variant="error">{error}</Alert>}

          {/* Step 1: file */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void loadFile(file);
            }}
            className={cn(
              'flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors',
              dragActive ? 'border-brand bg-brand-soft/60' : 'border-slate-300 bg-slate-50/60'
            )}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              tabIndex={-1}
              aria-label="CSV file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void loadFile(file);
              }}
            />
            {fileName ? (
              <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                <FileText className="h-4 w-4 text-brand" aria-hidden="true" />
                {fileName}
              </p>
            ) : (
              <p className="text-sm text-slate-700">Drag a CSV file here, or</p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                {fileName ? 'Choose a different file' : 'Choose CSV file'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => downloadTextFile('employee-import-template.csv', EMPLOYEE_CSV_TEMPLATE)}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Download template
              </Button>
            </div>
            <p className="text-xs text-slate-600">.csv up to 2 MB. Your file is checked before anything is saved.</p>
          </div>

          <details className="rounded-lg border border-slate-200 px-3.5 py-2.5">
            <summary className="select-none text-sm font-medium text-slate-700">Paste CSV text instead</summary>
            <div className="space-y-2 pt-3">
              <Textarea
                rows={5}
                aria-label="CSV text"
                placeholder={'employee_name,mobile_number,corporate_email,employee_id\nExample Employee A,+12025550101,employee.a@example.com,EMP-001'}
                value={csvText}
                onChange={(e) => {
                  setCsvText(e.target.value);
                  setFileName(null);
                  setPreview(null);
                }}
                className="font-mono text-xs"
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!csvText.trim() || !countryCodeValid}
                  loading={validating}
                  onClick={() => void runPreview(csvText, defaultCountryCode, replaceExisting)}
                >
                  Validate &amp; preview
                </Button>
              </div>
            </div>
          </details>

          {/* Options */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label="Default country code"
              hint="Applied to numbers written without one."
              error={countryCodeValid ? null : 'Use a + followed by 1–4 digits, e.g. +1 or +91.'}
            >
              {(c) => (
                <Input
                  {...c}
                  className="max-w-[8rem]"
                  inputMode="tel"
                  value={defaultCountryCode}
                  onChange={(e) => setDefaultCountryCode(e.target.value)}
                />
              )}
            </Field>
            <ChoiceGroup
              legend="When employees already exist"
              name="csv-mode"
              variant="cards"
              value={replaceExisting ? 'replace' : 'add'}
              onChange={(v) => setReplaceExisting(v === 'replace')}
              options={[
                { value: 'add', label: 'Add to the current list', description: 'Duplicates are flagged and skipped.' },
                {
                  value: 'replace',
                  label: 'Replace the current list',
                  description: `Employees missing from this file are removed${existingCount ? ` (${existingCount} today)` : ''}.`,
                },
              ]}
            />
          </div>

          {/* Step 2: review */}
          {validating && !preview && (
            <p role="status" className="text-sm text-slate-600">
              Checking rows…
            </p>
          )}

          {preview && (
            <section aria-label="Import preview" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="active">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    {preview.validCount} ready
                  </Badge>
                  <Badge variant="warning">{preview.duplicateCount} duplicate</Badge>
                  <Badge variant="closed">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    {preview.invalidCount} invalid
                  </Badge>
                  {validating && <span className="text-slate-600">Re-checking…</span>}
                </div>
                {preview.invalidCount + preview.duplicateCount > 0 && (
                  <div className="w-52">
                    <ChoiceGroup
                      legend={<span className="sr-only">Rows to show</span>}
                      name="csv-row-filter"
                      value={rowFilter}
                      onChange={setRowFilter}
                      options={[
                        { value: 'issues', label: 'Needs attention' },
                        { value: 'all', label: 'All rows' },
                      ]}
                    />
                  </div>
                )}
              </div>

              {preview.invalidCount + preview.duplicateCount > 0 && (
                <Alert variant="warning">
                  Duplicate and invalid rows are skipped. Fix them in your file and re-upload, or continue
                  with the {pluralize(preview.validCount, 'ready row')}.
                </Alert>
              )}

              <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[34rem] text-left text-xs">
                  <caption className="sr-only">CSV rows and their validation status</caption>
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Row</th>
                      <th scope="col" className="px-3 py-2 font-medium">Name</th>
                      <th scope="col" className="px-3 py-2 font-medium">Mobile</th>
                      <th scope="col" className="px-3 py-2 font-medium">Identity</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-6 text-center text-slate-600">
                          No rows to show.
                        </td>
                      </tr>
                    ) : (
                      visibleRows.map((row) => (
                        <tr key={row.rowNumber} className="align-top">
                          <td className="px-3 py-2 text-slate-600">{row.rowNumber}</td>
                          <td className="px-3 py-2 font-medium text-slate-900">
                            {row.normalized?.employeeName ?? row.raw.employee_name ?? '—'}
                          </td>
                          <td className="px-3 py-2 font-mono">
                            {row.normalized?.mobileNumber ?? row.raw.mobile_number ?? '—'}
                          </td>
                          <td className="px-3 py-2">
                            {row.normalized?.corporateEmail ??
                              row.normalized?.employeeId ??
                              row.raw.corporate_email ??
                              row.raw.employee_id ??
                              '—'}
                          </td>
                          <td className="px-3 py-2">
                            {row.status === 'valid' ? (
                              <Badge variant="active">Ready</Badge>
                            ) : row.status === 'duplicate' ? (
                              <Badge variant="warning">Duplicate</Badge>
                            ) : (
                              <Badge variant="closed">Invalid</Badge>
                            )}
                            {row.issues.length > 0 && (
                              <div className="mt-1 text-[11px] text-rose-700">
                                {row.issues.map((i) => i.message).join(' ')}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {replaceExisting && preview && (
            <Alert variant="warning" title="This replaces the current employee list">
              {existingCount > 0
                ? `${pluralize(existingCount, 'current employee')} not present in this file will be removed.`
                : 'There are no employees yet, so nothing will be removed.'}
            </Alert>
          )}
        </div>

        {/* Step 3: import */}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!preview || preview.validCount === 0 || validating}
            loading={importing}
            onClick={() => void handleCommit()}
          >
            {importing
              ? 'Importing…'
              : replaceExisting
                ? `Replace list with ${pluralize(preview?.validCount ?? 0, 'employee')}`
                : `Import ${pluralize(preview?.validCount ?? 0, 'employee')}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
