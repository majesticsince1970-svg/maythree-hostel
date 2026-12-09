import { forwardRef } from 'react'
import { BRAND } from '@/lib/brandConfig'

export interface PrintRow {
  cells: string[]
  /** heading = a group title across the row; total = a bold line; normal otherwise. */
  kind?: 'heading' | 'total' | 'normal'
  /** Indents the first cell by this many steps. */
  indent?: number
}

interface LedgerPrintSheetProps {
  title: string
  subtitle: string
  columns: { label: string; align?: 'left' | 'right'; width?: string }[]
  rows: PrintRow[]
  footnote?: string
}

/**
 * A plain A4 table for the account books. It is kept off screen; its HTML is handed to
 * printIsolatedReceipt so nothing else on the page is printed.
 */
export const LedgerPrintSheet = forwardRef<HTMLDivElement, LedgerPrintSheetProps>(
  ({ title, subtitle, columns, rows, footnote }, ref) => (
    <div className="hidden" aria-hidden="true">
      <div ref={ref}>
        <div style={{ borderBottom: '2px solid #10375C', paddingBottom: 8, marginBottom: 10 }}>
          <div style={{ fontSize: '14pt', fontWeight: 800, color: '#10375C' }}>{BRAND.name}</div>
          <div style={{ fontSize: '8.5pt', color: '#4b5563' }}>{BRAND.address.full}</div>
        </div>
        <div style={{ fontSize: '12pt', fontWeight: 700 }}>{title}</div>
        <div style={{ fontSize: '9pt', color: '#4b5563', marginBottom: 8 }}>{subtitle}</div>
        <table style={{ fontSize: '9pt' }}>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} style={{ textAlign: c.align || 'left', width: c.width }}>{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              row.kind === 'heading' ? (
                <tr key={r}>
                  <td colSpan={columns.length} style={{ fontWeight: 700, background: '#f3f4f6' }}>{row.cells[0]}</td>
                </tr>
              ) : (
                <tr key={r}>
                  {columns.map((c, i) => (
                    <td
                      key={i}
                      style={{
                        textAlign: c.align || 'left',
                        fontWeight: row.kind === 'total' ? 700 : 400,
                        paddingLeft: i === 0 && row.indent ? 10 + row.indent * 12 : undefined,
                        whiteSpace: c.align === 'right' ? 'nowrap' : undefined,
                      }}
                    >
                      {row.cells[i] ?? ''}
                    </td>
                  ))}
                </tr>
              )
            ))}
          </tbody>
        </table>
        {footnote && <div style={{ fontSize: '8pt', color: '#6b7280', marginTop: 8 }}>{footnote}</div>}
      </div>
    </div>
  )
)
LedgerPrintSheet.displayName = 'LedgerPrintSheet'
