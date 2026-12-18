import { useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import { downloadText, readLocal, siteById, sites, storageKeys, weatherOptions, writeLocal } from '../shared/data.js'
import { formatDate, formatNumber, humanizeError, maxLength, required, safeUrl, validateFields } from '../shared/format.js'
import {
  ConfirmAction, EmptyState, Field, Notice, PageHeading, Panel, Segmented, SelectField, TextField,
} from '../shared/ui.jsx'
import { readPreferences } from '../shared/preferences.js'

const MAX_BODY = 40000
const MODES = [
  { value: 'split', label: 'Split view' },
  { value: 'write', label: 'Write' },
  { value: 'preview', label: 'Preview' },
]

function newDraft() {
  return {
    id: '', title: '', site: readPreferences().defaultSite, date: new Date().toISOString().slice(0, 10), body: '',
  }
}

function templates(site) {
  return [
    { name: 'Standard survey', body: '## Conditions\n\n- Visibility: \n- Weather: ' + weatherOptions[0] +
      '\n\n## Count results\n\n| Species | Count | Confidence |\n| --- | ---: | --- |\n| | | |\n\n## Follow-up\n\n- [ ] Check uncertain detections\n' },
    { name: 'Access and safety', body: '## Access at ' + (siteById[site]?.name || 'the survey site') +
      '\n\n' + (siteById[site]?.note || 'Record the route and any closures.') +
      '\n\n## Trail conditions\n\n- Entry point: \n- Alternate count point: \n\n## Actions\n\n- [ ] Share update with survey lead\n' },
    { name: 'Incidental sighting', body: '## Sighting\n\n- Species: \n- Count: \n- Time and location: \n\n## Identification notes\n\nDescribe field marks, behavior, and confidence.\n' },
  ]
}

function renderInline(tokens = []) {
  return tokens.map((token, index) => {
    const content = () => token.tokens ? renderInline(token.tokens) : token.text
    switch (token.type) {
      case 'strong': return <strong key={index}>{content()}</strong>
      case 'em': return <em key={index}>{content()}</em>
      case 'del': return <del key={index}>{content()}</del>
      case 'codespan': return <code key={index}>{token.text}</code>
      case 'br': return <br key={index} />
      case 'link': {
        const href = safeUrl(token.href)
        return href ? <a key={index} href={href} rel="noreferrer">{content()}</a> : content()
      }
      case 'image': return <span key={index}>{token.text}</span>
      case 'html': return token.raw
      default: return content()
    }
  })
}

function renderBlocks(tokens) {
  return tokens.map((token, index) => {
    switch (token.type) {
      case 'space': return null
      case 'heading': {
        const Heading = ['h2', 'h3', 'h4', 'h5', 'h6'][Math.min(token.depth - 1, 4)]
        return <Heading key={index}>{renderInline(token.tokens)}</Heading>
      }
      case 'code': return <pre key={index}><code>{token.text}</code></pre>
      case 'blockquote': return <blockquote key={index}>{renderBlocks(token.tokens)}</blockquote>
      case 'hr': return <hr key={index} />
      case 'list': {
        const List = token.ordered ? 'ol' : 'ul'
        return <List key={index} start={token.ordered ? token.start : undefined}>{token.items.map((item, itemIndex) =>
          <li key={itemIndex}>{item.task && <input type="checkbox" checked={item.checked} disabled
            aria-label={item.checked ? 'Completed task' : 'Pending task'} />}{renderBlocks(item.tokens)}</li>)}</List>
      }
      case 'table': return <div className="table-scroll" key={index}><table>
        <thead><tr>{token.header.map((cell, cellIndex) =>
          <th key={cellIndex} scope="col" style={{ textAlign: token.align[cellIndex] || undefined }}>{renderInline(cell.tokens)}</th>)}</tr></thead>
        <tbody>{token.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) =>
          <td key={cellIndex} style={{ textAlign: token.align[cellIndex] || undefined }}>{renderInline(cell.tokens)}</td>)}</tr>)}</tbody>
      </table></div>
      case 'html': return <p key={index}>{token.raw}</p>
      default: return <p key={index}>{token.tokens ? renderInline(token.tokens) : token.text}</p>
    }
  })
}

const tools = [
  { label: 'Bold', before: '**', after: '**', example: 'emphasis' },
  { label: 'Italic', before: '*', after: '*', example: 'emphasis' },
  { label: 'Heading', before: '\n## ', after: '\n', example: 'Heading' },
  { label: 'Checklist', before: '\n- [ ] ', after: '\n', example: 'Follow-up task' },
  { label: 'Code', before: '\x60', after: '\x60', example: 'code' },
]

function DraftLibrary({ drafts, selected, onOpen }) {
  return <Panel title="Saved drafts" description="Drafts are stored in this browser.">
    {drafts.length ? <div className="stack">{drafts.toSorted((a, b) => b.updated.localeCompare(a.updated)).map(draft =>
      <div className="settings-row" key={draft.id}>
        <div><h3>{draft.title}</h3><p className="meta">{siteById[draft.site]?.name || 'No survey site'} · {formatDate(draft.date)}</p></div>
        <button disabled={draft.id === selected} onClick={() => onOpen(draft)}>{draft.id === selected ? 'Open' : 'Open draft'}</button>
      </div>)}</div> : <EmptyState title="No drafts yet">Save a survey note to add it to your draft library.</EmptyState>}
  </Panel>
}

export default function Editor() {
  const [drafts, setDrafts] = useState(() => readLocal(storageKeys.drafts, []))
  const [draft, setDraft] = useState(newDraft)
  const [mode, setMode] = useState(() => readPreferences().editorMode)
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState(null)
  const [dirty, setDirty] = useState(false)
  const input = useRef(null)
  const stats = useMemo(() => {
    const text = draft.body.trim()
    return { words: text ? text.split(/\s+/).length : 0, lines: draft.body ? draft.body.split('\n').length : 0 }
  }, [draft.body])
  const preview = useMemo(() => {
    try {
      return { tokens: marked.lexer(draft.body, { gfm: true }) }
    } catch (error) {
      return { error: humanizeError(error) }
    }
  }, [draft.body])

  function update(key, value) {
    setDraft(previous => ({ ...previous, [key]: value }))
    setErrors(previous => ({ ...previous, [key]: undefined }))
    setDirty(true)
  }

  function open(next) {
    if (dirty && !window.confirm('Discard the unsaved changes to this note?')) return
    setDraft(next)
    setErrors({})
    setNotice(null)
    setDirty(false)
  }

  function persist(next, message) {
    if (!writeLocal(storageKeys.drafts, next)) {
      setNotice({ tone: 'error', text: 'The browser could not save your drafts.' })
      return false
    }
    setDrafts(next)
    setNotice({ tone: 'neutral', text: message })
    setDirty(false)
    return true
  }

  function save() {
    const issues = validateFields(draft, {
      title: [required('a title'), maxLength(100)],
      date: [required('a survey date')],
      body: [required('the survey notes'), maxLength(MAX_BODY)],
    })
    setErrors(issues)
    if (Object.keys(issues).length) return
    const item = { ...draft, id: draft.id || crypto.randomUUID(), title: draft.title.trim(), updated: new Date().toISOString() }
    if (persist([...drafts.filter(existing => existing.id !== item.id), item], 'Draft saved.')) setDraft(item)
  }

  function exportDraft() {
    const filename = draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'survey-note'
    downloadText(filename + '.md', '# ' + (draft.title || 'Survey note') + '\n\n' + draft.body, 'text/markdown;charset=utf-8')
  }

  function insert(before, after = '', example = '') {
    const start = input.current?.selectionStart ?? draft.body.length
    const end = input.current?.selectionEnd ?? start
    const selection = draft.body.slice(start, end) || example
    const prefix = draft.body.slice(0, start) + before
    update('body', (prefix + selection + after + draft.body.slice(end)).slice(0, MAX_BODY))
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(prefix.length, prefix.length + selection.length)
    })
  }

  return <>
    <PageHeading eyebrow="Survey notes" title="Markdown editor" description="Write field notes and keep a local draft for follow-up."
      actions={<><button onClick={() => open(newDraft())}>New draft</button>
        <button disabled={!draft.body} onClick={exportDraft}>Download Markdown</button>
        <button className="primary" onClick={save}>Save draft</button></>} />
    {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
    <Panel title="Note details"><div className="field-grid">
      <TextField label="Title" value={draft.title} error={errors.title} onChange={value => update('title', value)} />
      <TextField label="Survey date" type="date" value={draft.date} error={errors.date} onChange={value => update('date', value)} />
      <SelectField label="Survey site" value={draft.site} onChange={value => update('site', value)}
        options={[{ value: '', label: 'No site selected' }, ...sites.map(site => ({ value: site.id, label: site.name }))]} />
    </div></Panel>
    <div className="toolbar">
      <Segmented label="Editor view" options={MODES} value={mode} onChange={setMode} />
      <p className="meta">{formatNumber(stats.words)} words · {formatNumber(stats.lines)} lines{dirty && ' · Unsaved changes'}</p>
    </div>
    <div className="grid">
      {mode !== 'preview' && <Panel title="Write">
        <div className="actions">{tools.map(tool => <button key={tool.label}
          onMouseDown={event => event.preventDefault()} onClick={() => insert(tool.before, tool.after, tool.example)}>{tool.label}</button>)}</div>
        <Field label="Markdown" error={errors.body}>{props =>
          <textarea {...props} className="editor" ref={input} value={draft.body} maxLength={MAX_BODY}
            onChange={event => update('body', event.target.value)} />}</Field>
        <div className="actions">{templates(draft.site).map(template => <button key={template.name}
          onClick={() => insert('\n\n' + template.body)}>{template.name}</button>)}</div>
      </Panel>}
      {mode !== 'write' && <Panel title="Preview" className="preview">
        {preview.error ? <Notice tone="error">{preview.error}</Notice> : draft.body.trim() ? renderBlocks(preview.tokens) :
          <EmptyState title="Nothing to preview">Write a note or insert a survey template.</EmptyState>}
      </Panel>}
    </div>
    <DraftLibrary drafts={drafts} selected={draft.id} onOpen={open} />
    {draft.id && <ConfirmAction label="Delete this draft" prompt={'Delete “' + draft.title + '” from this browser?'}
      confirm="Delete draft" onConfirm={() => { if (persist(drafts.filter(item => item.id !== draft.id), 'Draft deleted.')) setDraft(newDraft()) }} />}
  </>
}
