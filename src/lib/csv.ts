/** Characters that make spreadsheet apps treat a cell as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/

function csvCell(value: unknown): string {
  let text = String(value ?? '')
  // Names and notes come from public forms; never let a cell run as a spreadsheet formula.
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Downloads rows as a CSV file that opens in Excel / Google Sheets.
 * Returns false (and downloads nothing) when there are no rows.
 */
export function exportToCsv(data: Record<string, unknown>[], filename: string): boolean {
  if (data.length === 0) return false
  const headers = Object.keys(data[0])
  const csvContent = [
    headers.map(csvCell).join(','),
    ...data.map(row => headers.map(h => csvCell(row[h])).join(',')),
  ].join('\r\n')

  const blob = new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${filename}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}
