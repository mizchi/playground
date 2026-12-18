import { readLocal, sites, storageKeys } from './data.js'
import { maxLength, oneOf, required, validateFields } from './format.js'

export const defaults = {
  workspace: 'Field survey workspace',
  contact: '',
  defaultSite: '',
  dashboardPeriod: 'all',
  chartMetric: 'individuals',
  editorMode: 'split',
  reportFooter: '',
  includeWeather: false,
}

export const preferenceOptions = {
  defaultSite: [{ value: '', label: 'No default site' }, ...sites.map(site => ({ value: site.id, label: site.name }))],
  dashboardPeriod: [
    { value: 'all', label: 'Entire survey' }, { value: '30', label: 'Last 30 days' }, { value: '14', label: 'Last 14 days' },
  ],
  chartMetric: [
    { value: 'individuals', label: 'Individuals' }, { value: 'observations', label: 'Observations' },
    { value: 'species', label: 'Species richness' }, { value: 'rate', label: 'Individuals per hour' },
  ],
  editorMode: [{ value: 'split', label: 'Split view' }, { value: 'write', label: 'Write' }, { value: 'preview', label: 'Preview' }],
}

export function preferenceErrors(values) {
  return validateFields(values, {
    workspace: [required('the workspace name'), maxLength(70)],
    contact: [maxLength(120), value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? '' : 'Enter a valid email address.'],
    reportFooter: [maxLength(300)],
    ...Object.fromEntries(Object.entries(preferenceOptions).map(([key, options]) =>
      [key, [oneOf(options.map(option => option.value), 'an option')]])),
  })
}

export function readPreferences() {
  const saved = readLocal(storageKeys.preferences, {})
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [
    key, typeof saved?.[key] === typeof fallback && (!preferenceOptions[key] ||
      preferenceOptions[key].some(option => option.value === saved[key])) ? saved[key] : fallback,
  ]))
}
