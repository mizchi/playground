import { useRef, useState } from 'react'
import {
  downloadText, readLocal, readObservations, reviewStates, siteById, speciesById, storageKeys, weatherOptions, writeLocal,
} from '../shared/data.js'
import { formatDate, formatNumber, humanizeError } from '../shared/format.js'
import { defaults, preferenceErrors, preferenceOptions, readPreferences } from '../shared/preferences.js'
import { ConfirmAction, Notice, PageHeading, Panel, SelectField, StatGrid, TextField } from '../shared/ui.jsx'

const FORMAT = 'field-notes-workspace'
const FORMAT_VERSION = 1
const MAX_FILE_BYTES = 2_000_000
const MAX_RECORDS = 10_000
const SECTIONS = [
  { key: 'workspace', label: 'Workspace settings' },
  { key: 'backup', label: 'Backup and restore' },
  { key: 'storage', label: 'Local storage' },
]

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value, max, allowEmpty = true) {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0)
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function hasId(options, key) {
  return typeof key === 'string' && Object.hasOwn(options, key)
}

function restoreObservation(item) {
  if (!record(item) || !text(item.id, 100, false) || !date(item.date) || !hasId(siteById, item.site) ||
    !hasId(speciesById, item.species) || !Number.isInteger(item.count) || item.count < 0 || item.count > 100000 ||
    !Number.isInteger(item.effort) || item.effort < 0 || item.effort > 1440 ||
    !text(item.observer, 100, false) || !weatherOptions.includes(item.weather) ||
    !reviewStates.includes(item.review) || !text(item.notes, 10000)) {
    throw new Error('An observation has invalid dates, counts, or survey fields.')
  }
  const { id, date: surveyDate, site, species, count, effort, observer, weather, review, notes } = item
  return { id, date: surveyDate, site, species, count, effort, observer, weather, review, notes }
}

function restoreDraft(item) {
  if (!record(item) || !text(item.id, 100, false) || !text(item.title, 100, false) ||
      (item.site !== '' && !hasId(siteById, item.site)) || !date(item.date) || !text(item.body, 40000, false) ||
      typeof item.updated !== 'string' || !Number.isFinite(Date.parse(item.updated))) {
    throw new Error('A draft has invalid metadata or missing Markdown.')
  }
  const { id, title, site, date: surveyDate, body, updated } = item
  return { id, title, site, date: surveyDate, body, updated }
}

function restoreList(items, decode, label) {
  if (!Array.isArray(items) || items.length > MAX_RECORDS) throw new Error('Invalid ' + label + ' list.')
  const decoded = items.map(decode)
  if (new Set(decoded.map(item => item.id)).size !== decoded.length) throw new Error('Duplicate IDs in the ' + label + ' list.')
  return decoded
}

function validateBackup(value) {
  if (!record(value) || value.format !== FORMAT || value.version !== FORMAT_VERSION ||
      typeof value.created !== 'string' || !Number.isFinite(Date.parse(value.created))) {
    throw new Error('Choose a workspace backup exported from Field Notes.')
  }
  if (!record(value.preferences)) throw new Error('The backup does not contain workspace preferences.')
  const preferences = {}
  for (const [key, fallback] of Object.entries(defaults)) {
    const field = value.preferences[key] ?? fallback
    if (typeof field !== typeof fallback) throw new Error('Invalid preference: ' + key)
    preferences[key] = field
  }
  const issues = preferenceErrors(preferences)
  if (Object.keys(issues).length) throw new Error(Object.values(issues)[0])
  return {
    created: value.created,
    preferences,
    observations: restoreList(value.observations, restoreObservation, 'observation'),
    drafts: restoreList(value.drafts, restoreDraft, 'draft'),
  }
}

function storageInfo() {
  const count = new TextEncoder()
  return Object.entries(storageKeys).map(([label, key]) => {
    try {
      const value = localStorage.getItem(key)
      return { key, label, bytes: value === null ? 0 : count.encode(value).length, available: true }
    } catch {
      return { key, label, bytes: 0, available: false }
    }
  })
}

function restoreLocal(data) {
  const writes = Object.entries(storageKeys).map(([key, storageKey]) => ({
    storageKey, previous: localStorage.getItem(storageKey), next: JSON.stringify(data[key]),
  }))
  const completed = []
  try {
    for (const write of writes) {
      localStorage.setItem(write.storageKey, write.next)
      completed.push(write)
    }
  } catch (error) {
    for (const write of completed.reverse()) {
      if (write.previous === null) localStorage.removeItem(write.storageKey)
      else localStorage.setItem(write.storageKey, write.previous)
    }
    throw error
  }
}

function SettingsForm({ changes, errors, update, save, reset, dirty }) {
  function select(key, label, hint) {
    return <SelectField label={label} value={changes[key]} options={preferenceOptions[key]} hint={hint}
      error={errors[key]} onChange={value => update(key, value)} />
  }
  return <form onSubmit={event => { event.preventDefault(); save() }}>
    <Panel title="Workspace profile">
      <div className="field-grid">
        <TextField label="Workspace name" value={changes.workspace} error={errors.workspace} onChange={value => update('workspace', value)} />
        <TextField label="Contact email" value={changes.contact} error={errors.contact} onChange={value => update('contact', value)}
          type="email" hint="Optional contact for observation reports." />
      </div>
    </Panel>
    <Panel title="Default views" description="These settings apply the next time you open a section.">
      <div className="field-grid">
        {select('defaultSite', 'Survey site', 'Used in the observation register and new drafts.')}
        {select('dashboardPeriod', 'Dashboard date range')}
        {select('chartMetric', 'Chart metric')}
        {select('editorMode', 'Markdown editor layout')}
      </div>
    </Panel>
    <Panel title="Observation CSV" description="Choose optional fields for the dashboard export.">
      <div className="stack">
        <label><input type="checkbox" checked={changes.includeWeather}
          onChange={event => update('includeWeather', event.target.checked)} /> Include recorded weather</label>
        <TextField label="Report footer" value={changes.reportFooter} error={errors.reportFooter} onChange={value => update('reportFooter', value)}
          hint="Optional note appended to the exported report." />
      </div>
    </Panel>
    <div className="actions">
      <button className="primary" type="submit" disabled={!dirty}>Save settings</button>
      <button type="button" onClick={reset}>Load defaults</button>
    </div>
  </form>
}

export default function Settings() {
  const [saved, setSaved] = useState(readPreferences)
  const [changes, setChanges] = useState(saved)
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState(null)
  const [candidate, setCandidate] = useState(null)
  const [storage, setStorage] = useState(storageInfo)
  const [section, setSection] = useState('workspace')
  const input = useRef(null)
  const readId = useRef(0)
  const dirty = Object.keys(defaults).some(key => changes[key] !== saved[key])

  function show(text, tone = 'neutral') {
    setMessage({ text, tone })
  }

  function save() {
    const issues = preferenceErrors(changes)
    setErrors(issues)
    if (Object.keys(issues).length) return
    const clean = { ...changes, contact: changes.contact.trim(), workspace: changes.workspace.trim() }
    if (!writeLocal(storageKeys.preferences, clean)) {
      show('The browser could not save the workspace settings.', 'error')
      return
    }
    setSaved(clean)
    setChanges(clean)
    setStorage(storageInfo())
    show('Workspace settings saved.')
  }

  function update(key, value) {
    setChanges(previous => ({ ...previous, [key]: value }))
    setErrors(previous => ({ ...previous, [key]: undefined }))
  }

  function backup() {
    const payload = {
      format: FORMAT, version: FORMAT_VERSION, created: new Date().toISOString(),
      preferences: saved, observations: readObservations(), drafts: readLocal(storageKeys.drafts, []),
    }
    downloadText('field-notes-backup.json', JSON.stringify(payload, null, 2) + '\n', 'application/json')
    show('Backup prepared with saved workspace data.')
  }

  async function loadBackup(event) {
    const current = ++readId.current
    const [file] = event.target.files
    event.target.value = ''
    setCandidate(null)
    if (!file) return
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('The backup exceeds the 2 MB import limit.')
      const parsed = validateBackup(JSON.parse(await file.text()))
      if (readId.current === current) {
        setCandidate(parsed)
        show('Backup validated. Review the contents before restoring.')
      }
    } catch (error) {
      if (readId.current === current) show(humanizeError(error), 'error')
    }
  }

  function restore() {
    try {
      restoreLocal(candidate)
      setSaved(candidate.preferences)
      setChanges(candidate.preferences)
      setErrors({})
      setCandidate(null)
      setStorage(storageInfo())
      show('Workspace backup restored.')
    } catch (error) {
      show('Could not restore the backup: ' + humanizeError(error), 'error')
    }
  }

  function remove(key) {
    try {
      localStorage.removeItem(key)
      if (key === storageKeys.preferences) {
        setSaved(defaults)
        setChanges(defaults)
        setErrors({})
      }
      setStorage(storageInfo())
      show('Local data cleared.')
    } catch (error) {
      show(humanizeError(error), 'error')
    }
  }

  return <>
    <PageHeading title="Workspace settings" description="Manage default views, exports, and the survey data stored in this browser." />
    <nav className="actions toolbar" aria-label="Settings sections">{SECTIONS.map(item =>
      <button key={item.key} aria-pressed={section === item.key} onClick={() => { setSection(item.key); setMessage(null) }}>
        {item.label}</button>)}</nav>
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {section === 'workspace' && <SettingsForm changes={changes} errors={errors} update={update} save={save} dirty={dirty}
      reset={() => { setChanges(defaults); setErrors({}); show('Defaults loaded. Save to apply them.') }} />}
    {section === 'backup' && <>
      <Panel title="Export backup" description="The JSON backup contains saved settings, observation reviews, and Markdown drafts."
        actions={<button onClick={backup}>Download backup</button>} />
      <Panel title="Import backup" description="Restoring a backup replaces the workspace data in this browser."
        actions={<><input ref={input} hidden type="file" accept="application/json,.json" onChange={loadBackup} />
          <button onClick={() => input.current?.click()}>Choose JSON backup</button></>}>
        {candidate && <>
          <StatGrid items={[
            { label: 'Observations', value: formatNumber(candidate.observations.length) },
            { label: 'Drafts', value: formatNumber(candidate.drafts.length) },
            { label: 'Exported', value: formatDate(new Date(candidate.created).toISOString().slice(0, 10)) },
          ]} />
          <ConfirmAction label="Restore backup" prompt="Replace the saved settings, observations, and drafts?"
            confirm="Replace local data" onConfirm={restore} />
        </>}
      </Panel>
    </>}
    {section === 'storage' && <Panel title="Saved data in this browser"
      description="Clearing observations restores the sample survey. Clearing drafts removes local notes.">
      {storage.map(item => <div className="settings-row" key={item.key}>
        <div><h3>{item.label[0].toUpperCase() + item.label.slice(1)}</h3>
          <p className="meta">{item.available ? formatNumber(item.bytes) + ' bytes saved' : 'Storage unavailable'}</p></div>
        {item.bytes > 0 && <ConfirmAction label={'Clear ' + item.label} prompt={'Remove saved ' + item.label + ' from this browser?'}
          confirm="Clear data" onConfirm={() => remove(item.key)} />}
      </div>)}
    </Panel>}
  </>
}
