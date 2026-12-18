import { useId, useState } from 'react'

export function PageHeading({ eyebrow, title, description, actions }) {
  return <header className="page-heading">
    <div>
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {description && <p className="subtitle">{description}</p>}
    </div>
    {actions && <div className="actions">{actions}</div>}
  </header>
}

export function Panel({ title, description, actions, children, className = '' }) {
  return <section className={'panel ' + className}>
    {(title || actions) && <header className="panel-heading">
      <div>{title && <h2>{title}</h2>}{description && <p>{description}</p>}</div>
      {actions && <div className="actions">{actions}</div>}
    </header>}
    {children}
  </section>
}

export function Notice({ tone = 'neutral', children }) {
  return <div className={'notice ' + tone} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
}

export function EmptyState({ title, children, action }) {
  return <div className="empty">
    <strong>{title}</strong>
    {children && <p>{children}</p>}
    {action}
  </div>
}

export function Badge({ tone = 'neutral', children }) {
  return <span className={'badge ' + tone}>{children}</span>
}

export function StatGrid({ items }) {
  return <dl className="stats">
    {items.map(item => <div key={item.label}>
      <dt>{item.label}</dt><dd>{item.value}</dd>{item.detail && <p>{item.detail}</p>}
    </div>)}
  </dl>
}

export function Segmented({ label, value, options, onChange }) {
  return <div className="segmented" role="group" aria-label={label}>
    {options.map(option => <button key={option.value} type="button"
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}

export function Field({ label, hint, error, children }) {
  const id = useId()
  const description = error || hint
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': description ? id + '-hint' : undefined })}
    {description && <p id={id + '-hint'} className={error ? 'field-error' : 'field-hint'}>{description}</p>}
  </div>
}

export function SelectField({ label, options, value, onChange, hint, error }) {
  return <Field label={label} hint={hint} error={error}>{props =>
    <select {...props} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>}
  </Field>
}

export function TextField({ label, value, onChange, hint, error, ...inputProps }) {
  return <Field label={label} hint={hint} error={error}>{props =>
    <input {...inputProps} {...props} value={value} onChange={event => onChange(event.target.value)} />}
  </Field>
}

export function DataTable({ columns, rows, rowId, label, sort, onSort, onSelect }) {
  return <div className="table-scroll">
    <table aria-label={label}>
      <thead><tr>{columns.map(column => {
        const direction = sort?.key === column.key ? sort.direction : undefined
        return <th key={column.key} scope="col" aria-sort={direction}>
          {column.sortable ? <button type="button" onClick={() => onSort(column.key)}>
            {column.label}{direction && <span aria-hidden="true">{direction === 'ascending' ? ' ↑' : ' ↓'}</span>}
          </button> : column.label}
        </th>
      })}{onSelect && <th scope="col">Details</th>}</tr></thead>
      <tbody>{rows.map(row => <tr key={rowId(row)}>
        {columns.map(column => <td key={column.key}>{column.render(row)}</td>)}
        {onSelect && <td><button className="text-button" onClick={() => onSelect(row)}>View</button></td>}
      </tr>)}</tbody>
    </table>
  </div>
}

export function Pagination({ page, pages, onChange }) {
  return <nav className="pagination" aria-label="Table pages">
    <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
    <span>Page {page} of {pages}</span>
    <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button>
  </nav>
}

export function ConfirmAction({ label, prompt, confirm, cancel = 'Cancel', onConfirm }) {
  const [open, setOpen] = useState(false)
  return open ? <div className="confirmation">
    <p>{prompt}</p><div className="actions">
      <button type="button" className="danger" onClick={() => { onConfirm(); setOpen(false) }}>{confirm}</button>
      <button type="button" onClick={() => setOpen(false)}>{cancel}</button>
    </div>
  </div> : <button type="button" onClick={() => setOpen(true)}>{label}</button>
}
