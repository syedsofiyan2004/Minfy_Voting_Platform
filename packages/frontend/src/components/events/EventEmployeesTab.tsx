import React, { useRef, useState } from 'react';
import type { CsvImportPreviewResult, EmployeeRecord } from '@eventvote/shared';
import { AlertCircle, CheckCircle2, Plus, Trash2, Upload } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/dropdown-menu';

interface EventEmployeesTabProps {
  eventId: string;
  employees: EmployeeRecord[];
  onChanged: () => void;
}

export function EventEmployeesTab({ eventId, employees, onChanged }: EventEmployeesTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+1');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [preview, setPreview] = useState<CsvImportPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual employee form
  const [empName, setEmpName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [empId, setEmpId] = useState('');
  const [entraOid, setEntraOid] = useState('');
  const [waOptIn, setWaOptIn] = useState(false);
  const [teamsAuth, setTeamsAuth] = useState(false);

  const filtered = employees.filter((e) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      e.employeeName.toLowerCase().includes(q) ||
      (e.corporateEmail ?? '').toLowerCase().includes(q) ||
      (e.employeeId ?? '').toLowerCase().includes(q) ||
      e.mobileNumber.includes(q)
    );
  });

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setPreview(null);
  };

  const handlePreviewCsv = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await api.previewEmployeeCsv(eventId, {
        csvText,
        defaultCountryCode,
        replaceExisting,
      });
      setPreview(res.preview);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to parse CSV.');
    } finally {
      setBusy(false);
    }
  };

  const handleCommitCsv = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.importEmployeeCsv(eventId, {
        csvText,
        defaultCountryCode,
        replaceExisting,
      });
      setImportOpen(false);
      setCsvText('');
      setPreview(null);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to import employees.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.addEmployee(eventId, {
        employeeName: empName.trim(),
        mobileNumber: mobile.trim(),
        corporateEmail: email.trim() || undefined,
        employeeId: empId.trim() || undefined,
        entraObjectId: entraOid.trim() || undefined,
        whatsappOptIn: waOptIn,
        teamsAuthorized: teamsAuth,
      });
      setEmpName('');
      setMobile('');
      setEmail('');
      setEmpId('');
      setEntraOid('');
      setWaOptIn(false);
      setTeamsAuth(false);
      setAddOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to add employee.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleFlag = async (
    emp: EmployeeRecord,
    field: 'whatsappOptIn' | 'teamsAuthorized',
    checked: boolean
  ) => {
    try {
      await api.updateEmployee(eventId, emp.id, { [field]: checked });
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to update employee.');
    }
  };

  const handleDelete = async (empIdToRemove: string) => {
    try {
      await api.deleteEmployee(eventId, empIdToRemove);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to remove employee.');
    }
  };

  return (
    <Card>
      <CardHeader className="flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <CardTitle>Eligible employees</CardTitle>
          <CardDescription>
            Upload the event roster once. Voters are matched strictly by corporate email, employee ID,
            or verified Entra ID — never by name or phone alone.
          </CardDescription>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            Add employee
          </Button>
          <Button onClick={() => setImportOpen(true)}>
            <Upload className="h-4 w-4" />
            Import CSV
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <Input
            placeholder="Search by name, email, employee ID, or mobile..."
            className="sm:max-w-xs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <p className="text-xs text-slate-500">
            Showing {filtered.length} of {employees.length} employees
          </p>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/80 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Employee</th>
                <th className="px-4 py-2.5">Corporate Identity</th>
                <th className="px-4 py-2.5">Mobile (E.164)</th>
                <th className="px-4 py-2.5">WhatsApp Opt-In</th>
                <th className="px-4 py-2.5">Teams Ready</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    No employees uploaded yet. Import a CSV or add employees manually.
                  </td>
                </tr>
              ) : (
                filtered.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-medium text-slate-900">{emp.employeeName}</td>
                    <td className="px-4 py-3 text-slate-600">
                      <div>{emp.corporateEmail ?? '—'}</div>
                      {emp.employeeId && (
                        <div className="text-xs text-slate-400">{emp.employeeId}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{emp.mobileNumber}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={emp.whatsappOptIn}
                          onCheckedChange={(v) => void handleToggleFlag(emp, 'whatsappOptIn', v)}
                          aria-label={`WhatsApp opt-in for ${emp.employeeName}`}
                        />
                        <span className="text-xs text-slate-500">
                          {emp.whatsappOptIn ? 'Opted in' : 'Opted out'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={emp.teamsAuthorized}
                          onCheckedChange={(v) => void handleToggleFlag(emp, 'teamsAuthorized', v)}
                          aria-label={`Teams authorization for ${emp.employeeName}`}
                        />
                        <span className="text-xs text-slate-500">
                          {emp.teamsAuthorized && emp.entraObjectId
                            ? 'Verified OID'
                            : emp.teamsAuthorized
                              ? 'Missing OID'
                              : 'Not authorized'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${emp.employeeName}`}
                        onClick={() => void handleDelete(emp.id)}
                      >
                        <Trash2 className="h-4 w-4 text-slate-400 hover:text-rose-600" />
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>

      {/* CSV Import & Preview Dialog */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import employees from CSV</DialogTitle>
            <DialogDescription>
              Columns: <code>employee_name</code>, <code>mobile_number</code>, and{' '}
              <code>corporate_email</code> or <code>employee_id</code> (optional:{' '}
              <code>entra_object_id</code>, <code>whatsapp_opt_in</code>,{' '}
              <code>teams_authorized</code>).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => void handleFileSelected(e)}
              />
              <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
                <Upload className="h-4 w-4" />
                Choose CSV file
              </Button>
              <div className="flex items-center gap-2">
                <Label htmlFor="default-cc" className="text-xs text-slate-500">
                  Default country code
                </Label>
                <Input
                  id="default-cc"
                  className="w-20 h-8 text-xs"
                  value={defaultCountryCode}
                  onChange={(e) => setDefaultCountryCode(e.target.value)}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600 ml-auto">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                Replace existing list
              </label>
            </div>

            <Textarea
              rows={5}
              placeholder="employee_name,mobile_number,corporate_email,employee_id&#10;Example Employee A,+12025550101,employee.a@example.com,EMP-001"
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                setPreview(null);
              }}
              className="font-mono text-xs"
            />

            <div className="flex justify-end">
              <Button variant="secondary" disabled={!csvText.trim() || busy} onClick={() => void handlePreviewCsv()}>
                {busy ? 'Validating...' : 'Validate & preview'}
              </Button>
            </div>

            {preview && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="active">
                    <CheckCircle2 className="h-3 w-3 mr-1" />
                    {preview.validCount} valid
                  </Badge>
                  <Badge variant="warning">{preview.duplicateCount} duplicates</Badge>
                  <Badge variant="closed">
                    <AlertCircle className="h-3 w-3 mr-1" />
                    {preview.invalidCount} invalid
                  </Badge>
                </div>

                <div className="max-h-56 overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Row</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Normalized Mobile</th>
                        <th className="px-3 py-2">Corporate Identity</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preview.rows.map((row) => (
                        <tr key={row.rowNumber}>
                          <td className="px-3 py-2 text-slate-400">{row.rowNumber}</td>
                          <td className="px-3 py-2 font-medium text-slate-800">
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
                              <Badge variant="active">Valid</Badge>
                            ) : row.status === 'duplicate' ? (
                              <Badge variant="warning">Duplicate</Badge>
                            ) : (
                              <Badge variant="closed">Invalid</Badge>
                            )}
                            {row.issues.length > 0 && (
                              <div className="mt-1 text-[11px] text-rose-600">
                                {row.issues.map((i) => i.message).join(' ')}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!preview || preview.validCount === 0 || busy}
              onClick={() => void handleCommitCsv()}
            >
              {busy ? 'Importing...' : `Import ${preview?.validCount ?? 0} valid rows`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Manual Add Employee Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add employee</DialogTitle>
            <DialogDescription>
              Provide a corporate email or employee ID so votes map to an authoritative identity.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddEmployee} className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="emp-name">Full name *</Label>
              <Input id="emp-name" required value={empName} onChange={(e) => setEmpName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="emp-mobile">Mobile number (E.164) *</Label>
              <Input
                id="emp-mobile"
                required
                placeholder="+12025550101"
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="emp-email">Corporate email</Label>
                <Input
                  id="emp-email"
                  type="email"
                  placeholder="name@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-id">Employee ID</Label>
                <Input
                  id="emp-id"
                  placeholder="EMP-001"
                  value={empId}
                  onChange={(e) => setEmpId(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="emp-oid">Microsoft Entra Object ID (for Teams notifications)</Label>
              <Input
                id="emp-oid"
                placeholder="Optional verified Entra OID"
                value={entraOid}
                onChange={(e) => setEntraOid(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-between pt-1">
              <Label htmlFor="emp-wa">WhatsApp opt-in verified</Label>
              <Switch id="emp-wa" checked={waOptIn} onCheckedChange={setWaOptIn} />
            </div>
            <div className="flex items-center justify-between">
              <Label htmlFor="emp-teams">Teams app authorized for recipient</Label>
              <Switch id="emp-teams" checked={teamsAuth} onCheckedChange={setTeamsAuth} />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? 'Adding...' : 'Add employee'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
