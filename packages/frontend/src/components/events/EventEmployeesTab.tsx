import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EmployeeRecord } from '@eventvote/shared';
import { Download, Plus, Search, Trash2, Upload, Users } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { pluralize } from '@/lib/utils';
import { downloadTextFile, EMPLOYEE_CSV_TEMPLATE } from '@/lib/download';
import { validateEmployeeForm, type EmployeeFormErrors } from '@/lib/validation';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/toast';
import { CsvImportDialog } from '@/components/events/CsvImportDialog';

const PAGE_SIZE = 25;

interface EventEmployeesTabProps {
  eventId: string;
  employees: EmployeeRecord[];
  onChanged: () => void;
}

function teamsStatus(emp: EmployeeRecord): string {
  if (emp.teamsAuthorized && emp.entraObjectId) return 'Verified Entra ID';
  if (emp.teamsAuthorized) return 'Missing Entra ID';
  return 'Not authorized';
}

export function EventEmployeesTab({ eventId, employees, onChanged }: EventEmployeesTabProps) {
  const toast = useToast();
  const addFormRef = useRef<HTMLFormElement>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [toRemove, setToRemove] = useState<EmployeeRecord | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manual employee form
  const [empName, setEmpName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [empId, setEmpId] = useState('');
  const [entraOid, setEntraOid] = useState('');
  const [waOptIn, setWaOptIn] = useState(false);
  const [teamsAuth, setTeamsAuth] = useState(false);
  const [formErrors, setFormErrors] = useState<EmployeeFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!addOpen) return;
    setEmpName('');
    setMobile('');
    setEmail('');
    setEmpId('');
    setEntraOid('');
    setWaOptIn(false);
    setTeamsAuth(false);
    setFormErrors({});
    setFormError(null);
  }, [addOpen]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      (e) =>
        e.employeeName.toLowerCase().includes(q) ||
        (e.corporateEmail ?? '').toLowerCase().includes(q) ||
        (e.employeeId ?? '').toLowerCase().includes(q) ||
        e.mobileNumber.includes(q)
    );
  }, [employees, search]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const normalizedPreview = useMemo(() => {
    if (!mobile.trim()) return null;
    const { errors, normalizedMobile } = validateEmployeeForm({
      employeeName: 'x',
      mobileNumber: mobile,
      corporateEmail: 'x@x.co',
      employeeId: '',
    });
    return errors.mobileNumber ? null : normalizedMobile;
  }, [mobile]);

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const { errors, normalizedMobile } = validateEmployeeForm({
      employeeName: empName,
      mobileNumber: mobile,
      corporateEmail: email,
      employeeId: empId,
    });
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) {
      requestAnimationFrame(() =>
        addFormRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      );
      return;
    }

    setAdding(true);
    try {
      await api.addEmployee(eventId, {
        employeeName: empName.trim(),
        mobileNumber: normalizedMobile,
        corporateEmail: email.trim() || undefined,
        employeeId: empId.trim() || undefined,
        entraObjectId: entraOid.trim() || undefined,
        whatsappOptIn: waOptIn,
        teamsAuthorized: teamsAuth,
      });
      setAddOpen(false);
      toast({ title: 'Employee added', description: empName.trim() });
      onChanged();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : 'Failed to add employee.');
    } finally {
      setAdding(false);
    }
  };

  const handleToggleFlag = async (
    emp: EmployeeRecord,
    field: 'whatsappOptIn' | 'teamsAuthorized',
    checked: boolean
  ) => {
    setError(null);
    setTogglingKey(`${emp.id}:${field}`);
    try {
      await api.updateEmployee(eventId, emp.id, { [field]: checked });
      onChanged();
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : 'Failed to update employee.';
      setError(message);
      toast({ title: 'Could not update employee', description: message, variant: 'error' });
    } finally {
      setTogglingKey(null);
    }
  };

  const handleRemove = async () => {
    if (!toRemove) return;
    await api.deleteEmployee(eventId, toRemove.id);
    toast({ title: 'Employee removed', description: toRemove.employeeName });
    onChanged();
  };

  const whatsappToggle = (emp: EmployeeRecord, prefix = false) => (
    <div className="flex items-center gap-2">
      <Switch
        checked={emp.whatsappOptIn}
        disabled={togglingKey === `${emp.id}:whatsappOptIn`}
        onCheckedChange={(v) => void handleToggleFlag(emp, 'whatsappOptIn', v)}
        aria-label={`WhatsApp opt-in for ${emp.employeeName}`}
      />
      <span className="text-xs text-slate-700">
        {prefix && 'WhatsApp: '}
        {emp.whatsappOptIn ? 'Opted in' : 'Opted out'}
      </span>
    </div>
  );

  const teamsToggle = (emp: EmployeeRecord, prefix = false) => (
    <div className="flex items-center gap-2">
      <Switch
        checked={emp.teamsAuthorized}
        disabled={togglingKey === `${emp.id}:teamsAuthorized`}
        onCheckedChange={(v) => void handleToggleFlag(emp, 'teamsAuthorized', v)}
        aria-label={`Teams authorization for ${emp.employeeName}`}
      />
      <span className="text-xs text-slate-700">
        {prefix && 'Teams: '}
        {teamsStatus(emp)}
      </span>
    </div>
  );

  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between sm:space-y-0">
        <div>
          <CardTitle>Eligible employees</CardTitle>
          <CardDescription className="mt-1 max-w-xl">
            Upload the roster once. Voters are matched by corporate email, employee ID or verified Entra ID,
            never by name or phone alone.
          </CardDescription>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add employee
          </Button>
          <Button onClick={() => setImportOpen(true)}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            Import CSV
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {error && <Alert variant="error">{error}</Alert>}

        {employees.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/50">
            <EmptyState
              icon={<Users className="h-5 w-5" aria-hidden="true" />}
              title="No employees yet"
              description="Import a CSV with name, mobile number and corporate email or employee ID. You will see a preview before anything is saved."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setImportOpen(true)}>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    Import CSV
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => downloadTextFile('employee-import-template.csv', EMPLOYEE_CSV_TEMPLATE)}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Download template
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <>
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div className="relative sm:w-80">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  aria-label="Search employees"
                  placeholder="Search name, email, ID or mobile"
                  className="pl-9"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <p className="text-xs text-slate-600" aria-live="polite">
                Showing {filtered.length} of {pluralize(employees.length, 'employee')}
              </p>
            </div>

            <div className="overflow-hidden rounded-lg border border-slate-200">
              {pageRows.length === 0 ? (
                <EmptyState
                  title="No employees match your search"
                  action={
                    <Button variant="outline" onClick={() => setSearch('')}>
                      Clear search
                    </Button>
                  }
                />
              ) : (
                <>
                  {/* Desktop table */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Eligible employees for this event</caption>
                      <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                        <tr>
                          <th scope="col" className="px-4 py-2.5 font-medium">Employee</th>
                          <th scope="col" className="px-4 py-2.5 font-medium">Corporate identity</th>
                          <th scope="col" className="px-4 py-2.5 font-medium">Mobile</th>
                          <th scope="col" className="px-4 py-2.5 font-medium">WhatsApp opt-in</th>
                          <th scope="col" className="px-4 py-2.5 font-medium">Teams</th>
                          <th scope="col" className="px-4 py-2.5 text-right font-medium">
                            <span className="sr-only">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pageRows.map((emp) => (
                          <tr key={emp.id} className="hover:bg-slate-50/60">
                            <th scope="row" className="px-4 py-3 font-medium text-slate-900">
                              {emp.employeeName}
                            </th>
                            <td className="px-4 py-3 text-slate-700">
                              <div>{emp.corporateEmail ?? '—'}</div>
                              {emp.employeeId && <div className="text-xs text-slate-600">{emp.employeeId}</div>}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-700">{emp.mobileNumber}</td>
                            <td className="px-4 py-3">{whatsappToggle(emp)}</td>
                            <td className="px-4 py-3">{teamsToggle(emp)}</td>
                            <td className="px-4 py-3 text-right">
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Remove ${emp.employeeName}`}
                                onClick={() => setToRemove(emp)}
                              >
                                <Trash2 className="h-4 w-4 text-slate-500 hover:text-rose-600" aria-hidden="true" />
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile cards */}
                  <ul className="divide-y divide-slate-100 md:hidden">
                    {pageRows.map((emp) => (
                      <li key={emp.id} className="space-y-3 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-900">{emp.employeeName}</p>
                            <p className="truncate text-xs text-slate-600">
                              {emp.corporateEmail ?? emp.employeeId}
                            </p>
                            <p className="font-mono text-xs text-slate-600">{emp.mobileNumber}</p>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove ${emp.employeeName}`}
                            onClick={() => setToRemove(emp)}
                          >
                            <Trash2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
                          </Button>
                        </div>
                        <div className="flex flex-col gap-2">
                          {whatsappToggle(emp, true)}
                          {teamsToggle(emp, true)}
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <Pagination
                page={currentPage}
                pageSize={PAGE_SIZE}
                total={filtered.length}
                onPageChange={setPage}
                noun="employees"
              />
            </div>
          </>
        )}
      </CardContent>

      <CsvImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        eventId={eventId}
        existingCount={employees.length}
        onImported={onChanged}
      />

      {/* Manual Add Employee Dialog */}
      <Dialog open={addOpen} onOpenChange={(o) => (adding ? undefined : setAddOpen(o))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add employee</DialogTitle>
            <DialogDescription>
              Provide a corporate email or employee ID so votes map to a verified identity.
            </DialogDescription>
          </DialogHeader>

          <form ref={addFormRef} onSubmit={handleAddEmployee} noValidate className="space-y-4">
            {formError && <Alert variant="error">{formError}</Alert>}
            <Field label="Full name" required error={formErrors.employeeName}>
              {(c) => (
                <Input {...c} autoFocus autoComplete="off" value={empName} onChange={(e) => setEmpName(e.target.value)} />
              )}
            </Field>
            <Field
              label="Mobile number"
              required
              error={formErrors.mobileNumber}
              hint={
                normalizedPreview
                  ? `Will be saved as ${normalizedPreview}`
                  : 'Include the country code, e.g. +12025550101. Bare 10-digit numbers are treated as +1.'
              }
            >
              {(c) => (
                <Input
                  {...c}
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  placeholder="+12025550101"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                />
              )}
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Corporate email" error={formErrors.corporateEmail}>
                {(c) => (
                  <Input
                    {...c}
                    type="email"
                    autoComplete="off"
                    placeholder="name@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Employee ID" error={formErrors.employeeId}>
                {(c) => (
                  <Input {...c} autoComplete="off" placeholder="EMP-001" value={empId} onChange={(e) => setEmpId(e.target.value)} />
                )}
              </Field>
            </div>
            <Field
              label="Microsoft Entra object ID"
              optional
              hint="Needed for Teams notifications."
            >
              {(c) => (
                <Input {...c} autoComplete="off" value={entraOid} onChange={(e) => setEntraOid(e.target.value)} />
              )}
            </Field>
            <div className="space-y-3 rounded-lg border border-slate-200 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="emp-wa">WhatsApp opt-in verified</Label>
                <Switch id="emp-wa" checked={waOptIn} onCheckedChange={setWaOptIn} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="emp-teams">Teams app authorized for recipient</Label>
                <Switch id="emp-teams" checked={teamsAuth} onCheckedChange={setTeamsAuth} />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)} disabled={adding}>
                Cancel
              </Button>
              <Button type="submit" loading={adding}>
                {adding ? 'Adding…' : 'Add employee'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toRemove !== null}
        onOpenChange={(o) => !o && setToRemove(null)}
        title={`Remove ${toRemove?.employeeName ?? 'employee'}?`}
        description="They will no longer be able to vote in this event's polls and will not receive reminders."
        confirmLabel="Remove employee"
        variant="destructive"
        onConfirm={handleRemove}
      />
    </Card>
  );
}
