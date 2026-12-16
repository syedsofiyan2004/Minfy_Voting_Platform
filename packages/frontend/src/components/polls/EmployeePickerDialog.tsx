import React, { useEffect, useMemo, useState } from 'react';
import type { EmployeeRecord } from '@eventvote/shared';
import { Search } from 'lucide-react';
import { pluralize } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

const MAX_VISIBLE = 100;

interface EmployeePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employees: EmployeeRecord[];
  /** Employee record IDs already used as options in this question. */
  alreadyAddedIds: Set<string>;
  onAdd: (selected: EmployeeRecord[]) => void;
}

/** Multi-select roster picker so handlers can build a nominee list in one pass. */
export function EmployeePickerDialog({
  open,
  onOpenChange,
  employees,
  alreadyAddedIds,
  onAdd,
}: EmployeePickerDialogProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) {
      setSearch('');
      setSelected(new Set());
    }
  }, [open]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      (emp) =>
        emp.employeeName.toLowerCase().includes(q) ||
        (emp.corporateEmail ?? '').toLowerCase().includes(q) ||
        (emp.employeeId ?? '').toLowerCase().includes(q)
    );
  }, [employees, search]);

  const visible = matches.slice(0, MAX_VISIBLE);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleAdd = () => {
    onAdd(employees.filter((emp) => selected.has(emp.id)));
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add options from the employee list</DialogTitle>
          <DialogDescription>
            Select one or more employees. They cannot vote for themselves on this question.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search event employees"
              placeholder="Search by name, email or ID"
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {visible.length === 0 ? (
              <li className="p-4 text-center text-sm text-slate-600">
                No matching employees. Upload employees in the Employees tab first.
              </li>
            ) : (
              visible.map((emp) => {
                const added = alreadyAddedIds.has(emp.id);
                const inputId = `pick-${emp.id}`;
                return (
                  <li key={emp.id}>
                    <label
                      htmlFor={inputId}
                      className="flex min-h-12 items-center gap-3 px-3.5 py-2 hover:bg-slate-50 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[:focus-visible]:bg-brand-soft/50"
                    >
                      <input
                        id={inputId}
                        type="checkbox"
                        className="h-4 w-4 shrink-0 accent-brand"
                        checked={added || selected.has(emp.id)}
                        disabled={added}
                        onChange={() => toggle(emp.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">
                          {emp.employeeName}
                        </span>
                        <span className="block truncate text-xs text-slate-600">
                          {emp.corporateEmail ?? emp.employeeId}
                        </span>
                      </span>
                      {added && <span className="text-xs font-medium text-slate-600">Added</span>}
                    </label>
                  </li>
                );
              })
            )}
          </ul>
          {matches.length > MAX_VISIBLE && (
            <p className="text-xs text-slate-600">
              Showing the first {MAX_VISIBLE} of {matches.length}. Search to narrow the list.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={selected.size === 0} onClick={handleAdd}>
            {selected.size === 0 ? 'Add selected' : `Add ${pluralize(selected.size, 'employee')}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
