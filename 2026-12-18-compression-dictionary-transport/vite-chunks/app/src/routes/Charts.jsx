import { useEffect, useMemo, useRef, useState } from 'react'
import {
  csvText, dayOffset, downloadText, groupBy, readObservations, selectObservations, sites,
  species, speciesById, summarizeObservations, surveyEnd, surveyStart,
} from '../shared/data.js'
import { dateRange, formatDate, formatNumber, formatShortDate, formatSmallNumber } from '../shared/format.js'
import { preferenceOptions, readPreferences } from '../shared/preferences.js'
import { DataTable, EmptyState, PageHeading, Panel, Segmented, SelectField, StatGrid } from '../shared/ui.jsx'

const COLORS = ['#276650', '#963e63', '#275999', '#a0521d', '#5452a4', '#806319']
const METRIC_LABELS = {
  individuals: 'Individuals counted',
  observations: 'Observation records',
  species: 'Distinct species',
  rate: 'Individuals per survey hour',
}
const METRIC_HELP = {
  individuals: 'Sum of the individual counts on observation records.',
  observations: 'Number of detection records in each time bucket.',
  species: 'Count of distinct species within each time bucket.',
  rate: 'Individuals divided by the survey effort recorded in the bucket.',
}
const PERIODS = [
  { value: 'all', label: 'Entire survey' }, { value: '60', label: '60 days' }, { value: '30', label: '30 days' },
]
const GROUPINGS = [
  { value: 'total', label: 'All sites combined' }, { value: 'habitat', label: 'By habitat' }, { value: 'site', label: 'By site' },
]
const INTERVALS = [{ value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]
const SPECIES = [{ value: '', label: 'All species' }, ...species.map(item => ({ value: item.id, label: item.name }))]
const VIEWS = [{ value: 'line', label: 'Line' }, { value: 'bar', label: 'Bars' }]
const ANY = { key: 'total', label: 'All sites', includes: () => true }

function takeMetric(summary, metric) {
  return metric === 'rate' ? (summary.effort ? summary.individuals * 60 / summary.effort : null) : summary[metric]
}

function weekStart(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay()
  return dayOffset(date, -((day + 6) % 7))
}

function monthStart(date) {
  return date.slice(0, 7) + '-01'
}

function nextMonth(date) {
  const next = new Date(date + 'T00:00:00Z')
  next.setUTCMonth(next.getUTCMonth() + 1)
  return next.toISOString().slice(0, 10)
}

function makeTimeline(rows, interval, range, grouping, metric) {
  const bucketStart = interval === 'week' ? weekStart : monthStart
  const nextBucket = interval === 'week' ? date => dayOffset(date, 7) : nextMonth
  const byDate = groupBy(rows, row => bucketStart(row.date))
  const times = []
  for (let date = bucketStart(range.from); date <= range.to; date = nextBucket(date)) times.push(date)

  const groups = grouping === 'site' ? sites.map(site => ({
    key: site.id, label: site.name, includes: row => row.site === site.id,
  })) : grouping === 'habitat' ? [...groupBy(sites, site => site.habitat)].map(([habitat, places]) => ({
    key: habitat, label: habitat, includes: row => places.some(site => site.id === row.site),
  })) : [ANY]
  return {
    times,
    series: groups.map((group, index) => ({
      ...group,
      color: COLORS[index],
      values: times.map(date => {
        const selected = (byDate.get(date) || []).filter(group.includes)
        return takeMetric(summarizeObservations(selected), metric)
      }),
    })),
  }
}

function scaleMax(series) {
  const max = Math.max(0, ...series.flatMap(item => item.values))
  if (max <= 4) return 4
  const step = 10 ** Math.floor(Math.log10(max / 4))
  return Math.ceil(max / (step * 4)) * step * 4
}

function axes(context, chart, times, max, focus) {
  context.clearRect(0, 0, chart.width, chart.height)
  context.font = '12px system-ui'
  context.textBaseline = 'middle'
  context.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    const value = max * i / 4
    const y = chart.y(value)
    context.strokeStyle = '#dbe6de'
    context.lineWidth = 1
    context.beginPath()
    context.moveTo(chart.left, y)
    context.lineTo(chart.right, y)
    context.stroke()
    context.fillStyle = '#405b4e'
    context.fillText(formatSmallNumber(value), chart.left - 8, y)
  }
  context.textAlign = 'center'
  const frequency = Math.max(1, Math.ceil(times.length * 62 / chart.innerWidth))
  times.forEach((date, index) => {
    if (index % frequency === 0) context.fillText(formatShortDate(date), chart.x(index), chart.height - 13)
  })
  if (focus !== null) {
    context.fillStyle = 'rgba(49, 113, 80, .10)'
    context.fillRect(chart.x(focus) - chart.bucket / 2, chart.top, chart.bucket, chart.innerHeight)
  }
}

function drawSeries(context, chart, series, view, focus) {
  const localWidth = chart.bucket * .76 / series.length
  for (const [seriesIndex, item] of series.entries()) {
    context.strokeStyle = item.color
    context.fillStyle = item.color
    context.lineWidth = 2
    if (view === 'bar') {
      item.values.forEach((value, index) => {
        if (value === null) return
        const position = chart.x(index) - chart.bucket * .38 + seriesIndex * localWidth
        context.fillRect(position, chart.y(value), Math.max(1, localWidth - 1), chart.y(0) - chart.y(value))
      })
      continue
    }
    context.beginPath()
    let start = true
    item.values.forEach((value, index) => {
      if (value === null) { start = true; return }
      if (start) context.moveTo(chart.x(index), chart.y(value))
      else context.lineTo(chart.x(index), chart.y(value))
      start = false
    })
    context.stroke()
    item.values.forEach((value, index) => {
      if (value === null) return
      context.beginPath()
      context.arc(chart.x(index), chart.y(value), focus === index ? 4 : 2, 0, Math.PI * 2)
      context.fill()
    })
  }
}

function chartDimensions(canvas, max, bucketCount) {
  const { width, height } = canvas.getBoundingClientRect()
  const left = 48, right = width - 12, top = 14
  const innerWidth = Math.max(1, right - left)
  const innerHeight = height - top - 31
  const bucket = innerWidth / bucketCount
  return {
    width, height, left, right, top, innerWidth, innerHeight, bucket,
    x: i => left + (i + .5) * bucket,
    y: value => top + innerHeight * (1 - value / max),
  }
}

function Plot({ times, series, view, metric }) {
  const canvasRef = useRef(null)
  const [focused, setFocused] = useState(null)
  const focus = focused === null ? null : Math.min(focused, times.length - 1)
  const max = scaleMax(series)
  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    function render() {
      const chart = chartDimensions(canvas, max, times.length)
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(chart.width * ratio)
      canvas.height = Math.round(chart.height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      axes(context, chart, times, max, focus)
      drawSeries(context, chart, series, view, focus)
    }
    const observer = new ResizeObserver(render)
    observer.observe(canvas)
    render()
    return () => observer.disconnect()
  }, [times, series, view, max, focus])

  function point(event) {
    const canvas = canvasRef.current
    const chart = chartDimensions(canvas, max, times.length)
    const x = event.clientX - canvas.getBoundingClientRect().left
    setFocused(x < chart.left || x >= chart.right ? null : Math.floor((x - chart.left) / chart.bucket))
  }

  function keydown(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Escape'].includes(event.key)) return
    event.preventDefault()
    if (event.key === 'Escape') setFocused(null)
    else setFocused(focus === null ? 0 : Math.max(0, Math.min(times.length - 1, focus + (event.key === 'ArrowRight' ? 1 : -1))))
  }

  return <>
    <ul className="chart-legend">{series.map(item =>
      <li key={item.key}><span style={{ background: item.color }} />{item.label}</li>)}</ul>
    <canvas className="chart" ref={canvasRef} tabIndex="0" aria-label={METRIC_LABELS[metric] + ' over time'}
      onPointerMove={point} onPointerLeave={() => setFocused(null)} onKeyDown={keydown}>
      View the time series in the table below.
    </canvas>
    <p className="meta" aria-live="polite">{focus === null ? 'Point to a bucket or use the arrow keys to inspect its counts.' :
      formatDate(times[focus]) + ' · ' + series.map(item => item.label + ': ' +
        (item.values[focus] === null ? 'no effort' : formatSmallNumber(item.values[focus]))).join(' · ')}</p>
  </>
}

function exportSeries(times, series, metric) {
  const columns = [
    { label: 'Bucket starting', value: row => row.date },
    ...series.map(item => ({ label: item.label, value: row => item.values[row.index] })),
  ]
  const rows = times.map((date, index) => ({ date, index }))
  downloadText('survey-' + metric + '.csv', csvText(columns, rows), 'text/csv;charset=utf-8')
}

function SeriesSummary({ times, series }) {
  const rows = series.map(item => {
    const buckets = item.values.flatMap((value, index) => value === null ? [] : [{ value, date: times[index] }])
    const peak = buckets.reduce((best, current) => !best || current.value > best.value ? current : best, null)
    const first = buckets[0]
    const last = buckets.at(-1)
    return { ...item, peak, first, last, change: first && last ? last.value - first.value : null }
  })
  const display = bucket => bucket ? formatSmallNumber(bucket.value) + ' · ' + formatShortDate(bucket.date) : '—'
  return <Panel title="Series summary" description="Compare the first, last, and highest available buckets.">
    <DataTable label="Series summary" rows={rows} rowId={row => row.key} columns={[
      { key: 'label', label: 'Series', render: row => row.label },
      { key: 'first', label: 'First bucket', render: row => display(row.first) },
      { key: 'last', label: 'Last bucket', render: row => display(row.last) },
      { key: 'peak', label: 'Peak bucket', render: row => display(row.peak) },
      { key: 'change', label: 'First to last', render: row => row.change === null ? '—' :
        (row.change > 0 ? '+' : '') + formatSmallNumber(row.change) },
    ]} />
  </Panel>
}

function TimesTable({ times, series }) {
  const columns = [
    { key: 'date', label: 'Bucket starting', render: row => formatDate(row.date) },
    ...series.map(item => ({ key: item.key, label: item.label, render: row =>
      item.values[row.index] === null ? '—' : formatSmallNumber(item.values[row.index]) })),
  ]
  return <DataTable columns={columns} rows={times.map((date, index) => ({ date, index }))} rowId={row => row.date}
    label="Data used in the chart" />
}

function topSpecies(rows) {
  const ordered = [...groupBy(rows, row => row.species)].map(([id, detections]) => ({
    id, name: speciesById[id].name, ...summarizeObservations(detections),
  })).sort((left, right) => right.individuals - left.individuals || left.name.localeCompare(right.name))
  const top = ordered[0]
  return top ? { label: 'Most counted species', value: top.name, detail: formatNumber(top.individuals) + ' individuals' } :
    { label: 'Most counted species', value: '—' }
}

export default function Charts() {
  const [rows] = useState(readObservations)
  const [metric, setMetric] = useState(() => readPreferences().chartMetric)
  const [grouping, setGrouping] = useState('total')
  const [period, setPeriod] = useState('all')
  const [interval, setInterval] = useState('week')
  const [speciesId, setSpeciesId] = useState('')
  const [view, setView] = useState('line')
  const range = useMemo(() => period === 'all' ? { from: surveyStart, to: surveyEnd } : dateRange(surveyEnd, Number(period)), [period])
  const filtered = useMemo(() => selectObservations(rows, { ...range, species: speciesId }), [rows, range, speciesId])
  const timeline = useMemo(() => makeTimeline(filtered, interval, range, grouping, metric), [filtered, interval, range, grouping, metric])
  const summary = summarizeObservations(filtered)
  const rate = takeMetric(summary, 'rate')
  return <>
    <PageHeading eyebrow="Survey analysis" title="Observation trends"
      description="Compare counts, coverage, and effort across time and survey sites."
      actions={<button disabled={!filtered.length} onClick={() => exportSeries(timeline.times, timeline.series, metric)}>Download series CSV</button>} />
    <StatGrid items={[
      { label: 'Survey records', value: formatNumber(summary.observations), detail: formatNumber(summary.sites) + ' survey sites' },
      { label: 'Individuals per hour', value: rate === null ? '—' : formatSmallNumber(rate), detail: 'Across the selected observations' },
      topSpecies(filtered),
    ]} />
    <Panel title="Time series" description={METRIC_HELP[metric]}>
      <div className="field-grid">
        <SelectField label="Metric" options={preferenceOptions.chartMetric} value={metric} onChange={setMetric} />
        <SelectField label="Group by" options={GROUPINGS} value={grouping} onChange={setGrouping} />
        <SelectField label="Species" options={SPECIES} value={speciesId} onChange={setSpeciesId} />
        <SelectField label="Bucket" options={INTERVALS} value={interval} onChange={setInterval} />
      </div>
      <div className="toolbar">
        <Segmented label="Period" value={period} options={PERIODS} onChange={setPeriod} />
        <Segmented label="Chart style" value={view} options={VIEWS} onChange={setView} />
      </div>
      {filtered.length ? <Plot {...timeline} view={view} metric={metric} /> :
        <EmptyState title="No detections in this period">Select another species or a wider survey period.</EmptyState>}
    </Panel>
    {filtered.length > 0 && <SeriesSummary {...timeline} />}
    {filtered.length > 0 && <Panel title="Bucket values" description={'Values for ' + METRIC_LABELS[metric].toLowerCase() + '.'}>
      <TimesTable {...timeline} />
    </Panel>}
  </>
}
