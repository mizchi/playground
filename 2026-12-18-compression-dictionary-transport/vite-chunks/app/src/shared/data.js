export const sites = [
  { id: 'north-marsh', name: 'North Marsh', habitat: 'Wetland', lead: 'Mina Park', region: 'Estuary', note: 'Follow the boardwalk to the north blind. The lower platform floods on spring tides.' },
  { id: 'reed-bank', name: 'Reed Bank', habitat: 'Wetland', lead: 'Jo Ford', region: 'Estuary', note: 'Survey from the marked pullout before crossing the drainage channel.' },
  { id: 'dune-trail', name: 'Dune Trail', habitat: 'Coast', lead: 'Cam Patel', region: 'Outer Coast', note: 'Stay on the landward trail when the nesting enclosure is closed.' },
  { id: 'west-bluff', name: 'West Bluff', habitat: 'Coast', lead: 'Leah Sato', region: 'Outer Coast', note: 'Record visibility from the bench above the coastal footpath.' },
  { id: 'alder-grove', name: 'Alder Grove', habitat: 'Woodland', lead: 'Ari Bell', region: 'Upper Valley', note: 'Take counts at the bridge and the clearing without combining the stations.' },
  { id: 'ridge-loop', name: 'Ridge Loop', habitat: 'Woodland', lead: 'Mina Park', region: 'Upper Valley', note: 'Log the uphill and downhill passes separately when the trail is busy.' },
]

export const species = [
  { id: 'heron', name: 'Great blue heron', habitats: ['Wetland'] },
  { id: 'egret', name: 'Snowy egret', habitats: ['Wetland', 'Coast'] },
  { id: 'harrier', name: 'Northern harrier', habitats: ['Wetland', 'Coast'] },
  { id: 'tern', name: 'Common tern', habitats: ['Coast'] },
  { id: 'plover', name: 'Snowy plover', habitats: ['Coast'] },
  { id: 'wren', name: 'Pacific wren', habitats: ['Woodland'] },
  { id: 'sapsucker', name: 'Red-breasted sapsucker', habitats: ['Woodland'] },
  { id: 'jay', name: 'Steller’s jay', habitats: ['Woodland', 'Coast'] },
]
export const siteById = Object.fromEntries(sites.map(site => [site.id, site]))
export const speciesById = Object.fromEntries(species.map(item => [item.id, item]))
export const weatherOptions = ['Clear', 'Overcast', 'Fog', 'Drizzle', 'Windy']
export const reviewStates = ['Reviewed', 'Needs review', 'Draft']
export const surveyEnd = '2026-06-28'
export const surveyStart = '2026-04-01'
export const storageKeys = {
  observations: 'field-notes-observations',
  drafts: 'field-notes-drafts',
  preferences: 'field-notes-preferences',
}

const NOTES = {
  Clear: 'Clear view from the primary count point.',
  Overcast: 'Even light throughout the survey.',
  Fog: 'Visibility limited at the far end of the route.',
  Drizzle: 'Intermittent drizzle. Optics cleared between stops.',
  Windy: 'Counts were taken during breaks in the gusts.',
}

export function dayOffset(date, amount) {
  const time = new Date(date + 'T00:00:00Z')
  time.setUTCDate(time.getUTCDate() + amount)
  return time.toISOString().slice(0, 10)
}

function createObservations() {
  return Array.from({ length: 13 }, (_, week) =>
    sites.flatMap((site, index) => {
      if ((week + index * 3) % 11 === 0) return []
      const date = dayOffset(surveyStart, week * 7 + index % 3)
      const candidates = species.filter(item => item.habitats.includes(site.habitat))
      return Array.from({ length: (week + index) % 3 === 0 ? 2 : 1 }, (_, detection) => {
        const seed = week * 17 + index * 13 + detection * 5
        const weather = weatherOptions[seed % weatherOptions.length]
        return {
          id: site.id + '-' + date + '-' + detection,
          date,
          site: site.id,
          species: candidates[(week + index + detection) % candidates.length].id,
          count: 1 + (seed * 7 + index) % 24,
          effort: 15 + (seed % 7) * 5,
          observer: detection ? 'Volunteer team' : site.lead,
          weather,
          review: reviewStates[seed % 7 === 0 ? 2 : Number(seed % 5 === 0)],
          notes: NOTES[weather],
        }
      })
    })
  ).flat()
}

export function observationStatus(row) {
  return row.review === 'Reviewed' ? 'positive' : row.review === 'Draft' ? 'neutral' : 'warning'
}

export function selectObservations(rows, filters) {
  const query = filters.query ? normalizeSearch(filters.query) : ''
  return rows.filter(row => {
    if (filters.site && row.site !== filters.site) return false
    if (filters.species && row.species !== filters.species) return false
    if (filters.review && row.review !== filters.review) return false
    if (filters.from && row.date < filters.from) return false
    if (filters.to && row.date > filters.to) return false
    if (!query) return true
    return [row.observer, row.weather, row.notes, siteById[row.site]?.name, speciesById[row.species]?.name]
      .some(value => value && normalizeSearch(value).includes(query))
  })
}

export function summarizeObservations(rows) {
  return {
    observations: rows.length,
    individuals: sumBy(rows, row => row.count),
    effort: sumBy(rows, row => row.effort),
    species: new Set(rows.map(row => row.species)).size,
    sites: new Set(rows.map(row => row.site)).size,
    pending: rows.filter(row => row.review !== 'Reviewed').length,
  }
}

export function normalizeSearch(value) {
  return value.trim().normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase()
}

export function sumBy(items, select) {
  return items.reduce((sum, item) => sum + select(item), 0)
}

export function groupBy(items, select) {
  const groups = new Map()
  for (const item of items) {
    const key = select(item)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return groups
}

export function csvText(columns, rows) {
  function cell(value) {
    const text = String(value ?? '')
    const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  return [columns.map(column => cell(column.label)).join(','),
    ...rows.map(row => columns.map(column => cell(column.value(row))).join(','))].join('\r\n')
}

export function downloadText(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function readLocal(key, fallback) {
  try {
    const data = localStorage.getItem(key)
    return data === null ? fallback : JSON.parse(data)
  } catch {
    return fallback
  }
}

export function writeLocal(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data))
    return true
  } catch {
    return false
  }
}

export function readObservations() {
  const saved = readLocal(storageKeys.observations, null)
  return Array.isArray(saved) ? saved : createObservations()
}
