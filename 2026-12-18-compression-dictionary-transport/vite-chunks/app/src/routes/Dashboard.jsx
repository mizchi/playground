import { useMemo, useState } from 'react'
import {
  csvText, downloadText, groupBy, observationStatus, readObservations, reviewStates, selectObservations,
  siteById, sites, species, speciesById, storageKeys, summarizeObservations, surveyEnd, surveyStart, writeLocal,
} from '../shared/data.js'
import { dateRange, formatDate, formatEffort, formatNumber, formatPercent } from '../shared/format.js'
import { readPreferences } from '../shared/preferences.js'
import {
  Badge, DataTable, EmptyState, Notice, PageHeading, Pagination, Panel, Segmented, SelectField, StatGrid, TextField,
} from '../shared/ui.jsx'

const PAGE_SIZE = 10
const PERIODS = [
  { value: 'all', label: 'Entire survey' },
  { value: '30', label: 'Last 30 days' },
  { value: '14', label: 'Last 14 days' },
  { value: 'custom', label: 'Custom dates' },
]
const EMPTY_FILTERS = { query: '', site: '', species: '', review: '', from: surveyStart, to: surveyEnd }
const SITE_OPTIONS = [{ value: '', label: 'All sites' }, ...sites.map(site => ({ value: site.id, label: site.name }))]
const SPECIES_OPTIONS = [{ value: '', label: 'All species' }, ...species.map(item => ({ value: item.id, label: item.name }))]
const REVIEW_OPTIONS = [{ value: '', label: 'All statuses' }, ...reviewStates.map(value => ({ value, label: value }))]

const SORT_KEYS = {
  date: row => row.date,
  site: row => siteById[row.site].name,
  species: row => speciesById[row.species].name,
  count: row => row.count,
  review: row => row.review,
}
const EXPORT_COLUMNS = [
  ['Date', row => row.date], ['Site', SORT_KEYS.site], ['Species', SORT_KEYS.species],
  ['Individuals', SORT_KEYS.count], ['Observer', row => row.observer],
  ['Effort (minutes)', row => row.effort], ['Conditions', row => row.weather],
  ['Review status', SORT_KEYS.review], ['Notes', row => row.notes],
].map(([label, value]) => ({ label, value }))

function sortRows(rows, sort) {
  const select = SORT_KEYS[sort.key]
  const direction = sort.direction === 'ascending' ? 1 : -1
  return rows.toSorted((left, right) => {
    const a = select(left)
    const b = select(right)
    const order = typeof a === 'number' ? a - b : a.localeCompare(b)
    return direction * order || right.date.localeCompare(left.date) || left.id.localeCompare(right.id)
  })
}

function effectiveFilters(filters, period) {
  if (period === 'all') return { ...filters, from: '', to: '' }
  if (period === 'custom') return filters
  return { ...filters, ...dateRange(surveyEnd, Number(period)) }
}

const tableColumns = [
  { key: 'date', label: 'Date', render: row => formatDate(row.date) },
  { key: 'site', label: 'Site', render: SORT_KEYS.site },
  { key: 'species', label: 'Species', render: SORT_KEYS.species },
  { key: 'count', label: 'Count', render: row => formatNumber(row.count) },
  { key: 'review', label: 'Review status', render: row => <Badge tone={observationStatus(row)}>{row.review}</Badge> },
].map(column => ({ ...column, sortable: true }))

function FilterBar({ filters, change, period, setPeriod, clear }) {
  return <>
    <div className="toolbar">
      <Segmented label="Survey period" options={PERIODS} value={period} onChange={setPeriod} />
      <button onClick={clear}>Reset filters</button>
    </div>
    <div className="field-grid">
      <TextField label="Search observations" value={filters.query} type="search"
        placeholder="Observer, notes, or species" onChange={value => change('query', value)} />
      <SelectField label="Site" value={filters.site} options={SITE_OPTIONS} onChange={value => change('site', value)} />
      <SelectField label="Species" value={filters.species} options={SPECIES_OPTIONS} onChange={value => change('species', value)} />
      <SelectField label="Review status" value={filters.review} options={REVIEW_OPTIONS} onChange={value => change('review', value)} />
      {period === 'custom' && <>
        <TextField label="From" type="date" value={filters.from} onChange={value => change('from', value)} />
        <TextField label="Through" type="date" value={filters.to} min={filters.from} onChange={value => change('to', value)} />
      </>}
    </div>
    {period === 'custom' && filters.from && filters.to && filters.from > filters.to &&
      <Notice tone="error">The end date must be on or after the start date.</Notice>}
  </>
}

function ReviewDetails({ row, onClose, onReview }) {
  const site = siteById[row.site]
  return <Panel title={speciesById[row.species].name}
    description={site.name + ' · ' + formatDate(row.date)} actions={<button onClick={onClose}>Close details</button>}>
    <dl className="detail-list">
      <dt>Review status</dt><dd><Badge tone={observationStatus(row)}>{row.review}</Badge></dd>
      <dt>Individuals</dt><dd>{formatNumber(row.count)}</dd>
      <dt>Observer</dt><dd>{row.observer}</dd>
      <dt>Survey effort</dt><dd>{row.effort} minutes</dd>
      <dt>Conditions</dt><dd>{row.weather}</dd>
      <dt>Field notes</dt><dd>{row.notes || 'None recorded'}</dd>
      <dt>Survey instructions</dt><dd>{site.note}</dd>
    </dl>
    <div className="actions">{reviewStates.filter(state => state !== row.review).map(state =>
      <button className={state === 'Reviewed' ? 'primary' : ''} key={state} onClick={() => onReview(row.id, state)}>
        {state === 'Reviewed' ? 'Mark reviewed' : 'Move to ' + state.toLowerCase()}
      </button>)}</div>
  </Panel>
}

function Coverage({ rows, activeSite, onChoose }) {
  const grouped = groupBy(rows, row => row.site)
  const info = sites.map(site => {
    const records = grouped.get(site.id) || []
    const summary = summarizeObservations(records)
    const lastSeen = records.reduce((latest, row) => row.date > latest ? row.date : latest, '')
    return { ...site, ...summary, lastSeen }
  })
  const columns = [
    { key: 'name', label: 'Survey site', render: site => <button className="text-button"
      aria-pressed={activeSite === site.id} onClick={() => onChoose(activeSite === site.id ? '' : site.id)}>{site.name}</button> },
    { key: 'habitat', label: 'Habitat', render: site => site.habitat },
    { key: 'observations', label: 'Observations', render: site => formatNumber(site.observations) },
    { key: 'reviewed', label: 'Reviewed', render: site => site.observations ?
      formatPercent(1 - site.pending / site.observations) : '—' },
    { key: 'lastSeen', label: 'Most recent', render: site => formatDate(site.lastSeen) },
  ]
  return <Panel title="Survey site coverage" description="Select a site to filter the observation register.">
    <DataTable columns={columns} rows={info} rowId={site => site.id} label="Survey site coverage" />
  </Panel>
}

function observationStats(rows) {
  const summary = summarizeObservations(rows)
  return [
    { label: 'Observations', value: formatNumber(summary.observations), detail: formatNumber(summary.pending) + ' awaiting review' },
    { label: 'Individuals counted', value: formatNumber(summary.individuals), detail: formatNumber(summary.species) + ' species' },
    { label: 'Survey effort', value: formatEffort(summary.effort), detail: formatNumber(summary.sites) + ' sites with records' },
  ]
}

function ReviewQueue({ rows, onFilter }) {
  const pending = rows.filter(row => row.review !== 'Reviewed')
  const bySite = groupBy(pending, row => row.site)
  const queue = sites.flatMap(site => {
    const records = bySite.get(site.id) || []
    if (!records.length) return []
    return [{
      ...site,
      draftCount: records.filter(row => row.review === 'Draft').length,
      readyCount: records.filter(row => row.review === 'Needs review').length,
      oldest: records.reduce((date, row) => row.date < date ? row.date : date, records[0].date),
      conditions: [...new Set(records.map(row => row.weather))].sort().join(', '),
    }]
  }).sort((left, right) => left.oldest.localeCompare(right.oldest) || right.readyCount - left.readyCount)
  return <Panel title="Review queue" description="Pending observations by site, ordered by the oldest record.">
    {queue.length ? <DataTable label="Pending survey reviews" rows={queue} rowId={row => row.id} columns={[
      { key: 'site', label: 'Site', render: row => <button className="text-button"
        onClick={() => onFilter(row.id, row.readyCount ? 'Needs review' : 'Draft')}>{row.name}</button> },
      { key: 'lead', label: 'Survey lead', render: row => row.lead },
      { key: 'ready', label: 'Needs review', render: row => formatNumber(row.readyCount) },
      { key: 'drafts', label: 'Drafts', render: row => formatNumber(row.draftCount) },
      { key: 'oldest', label: 'Oldest observation', render: row => formatDate(row.oldest) },
      { key: 'conditions', label: 'Conditions', render: row => row.conditions },
    ]} /> : <EmptyState title="Review queue is clear">All observations in the selected period have been reviewed.</EmptyState>}
  </Panel>
}

export default function Dashboard() {
  const [rows, setRows] = useState(readObservations)
  const [period, setPeriod] = useState(() => readPreferences().dashboardPeriod)
  const [filters, setFilters] = useState(() => ({ ...EMPTY_FILTERS, site: readPreferences().defaultSite }))
  const [sort, setSort] = useState({ key: 'date', direction: 'descending' })
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState('')
  const [message, setMessage] = useState('')
  const filtered = useMemo(() => sortRows(selectObservations(rows, effectiveFilters(filters, period)), sort),
    [rows, filters, period, sort])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const activePage = Math.min(page, pageCount)
  const pageRows = filtered.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE)
  const detail = rows.find(row => row.id === selected)

  function changeFilter(key, value) {
    setFilters(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }

  function clearFilters() {
    setFilters(EMPTY_FILTERS)
    setPeriod('all')
    setPage(1)
  }

  function changeSort(key) {
    setSort(previous => ({
      key,
      direction: previous.key === key && previous.direction === 'ascending' ? 'descending' : 'ascending',
    }))
    setPage(1)
  }

  function reviewObservation(id, state) {
    const next = rows.map(row => row.id === id ? { ...row, review: state } : row)
    if (writeLocal(storageKeys.observations, next)) {
      setRows(next)
      setMessage('Review status updated.')
    } else {
      setMessage('Could not save the review status to this browser.')
    }
  }

  function exportObservations() {
    const preferences = readPreferences()
    const columns = EXPORT_COLUMNS.filter(column => preferences.includeWeather || column.label !== 'Conditions')
    const footer = [preferences.reportFooter, preferences.contact].filter(Boolean).join(' · ')
    const report = csvText(columns, filtered)
    const note = footer ? '\r\n\r\n' + csvText([{ label: 'Report note', value: () => footer }], [{}]) : ''
    downloadText('survey-observations.csv', report + note, 'text/csv;charset=utf-8')
  }

  return <>
    <PageHeading eyebrow="Survey register" title="Observation dashboard"
      description="Filter detections, check field notes, and review the survey records."
      actions={<button disabled={!filtered.length} onClick={exportObservations}>Download filtered CSV</button>} />
    {message && <Notice>{message}</Notice>}
    <StatGrid items={observationStats(filtered)} />
    <Panel title="Observations">
      <FilterBar filters={filters} change={changeFilter} period={period} setPeriod={value => { setPeriod(value); setPage(1) }}
        clear={clearFilters} />
      {pageRows.length ? <>
        <div className="toolbar"><p className="meta" aria-live="polite">
          Showing {formatNumber((activePage - 1) * PAGE_SIZE + 1)}–{formatNumber((activePage - 1) * PAGE_SIZE + pageRows.length)}
          {' of '}{formatNumber(filtered.length)} observations
        </p></div>
        <DataTable columns={tableColumns} rows={pageRows} rowId={row => row.id} label="Observation register"
          sort={sort} onSort={changeSort} onSelect={row => setSelected(row.id)} />
        <Pagination page={activePage} pages={pageCount} onChange={setPage} />
      </> : <EmptyState title="No observations match" action={<button onClick={clearFilters}>Reset filters</button>}>
        Choose a wider date range or clear a filter.
      </EmptyState>}
    </Panel>
    {detail && <ReviewDetails row={detail} onClose={() => setSelected('')} onReview={reviewObservation} />}
    <Coverage rows={selectObservations(rows, { ...effectiveFilters(filters, period), site: '' })}
      activeSite={filters.site} onChoose={value => changeFilter('site', value)} />
    <ReviewQueue rows={selectObservations(rows, { ...effectiveFilters(filters, period), site: '', review: '' })}
      onFilter={(site, review) => {
        setFilters(previous => ({ ...previous, site, review }))
        setSelected('')
        setPage(1)
      }} />
  </>
}
