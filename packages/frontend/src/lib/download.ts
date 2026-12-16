/** Triggers a client-side download of text content (e.g. a CSV export or template). */
export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const EMPLOYEE_CSV_TEMPLATE =
  'employee_name,mobile_number,corporate_email,employee_id\n' +
  'Example Employee A,+12025550101,employee.a@example.com,EMP-001\n' +
  'Example Employee B,+12025550102,employee.b@example.com,EMP-002\n';
