import { dayOffset } from './data.js'

const formatLocale = 'en-US'
const numbers = new Intl.NumberFormat(formatLocale)
const smallNumbers = new Intl.NumberFormat(formatLocale, { maximumFractionDigits: 1 })
const percentages = new Intl.NumberFormat(formatLocale, { style: 'percent', maximumFractionDigits: 1 })
const longDates = new Intl.DateTimeFormat(formatLocale, { dateStyle: 'medium', timeZone: 'UTC' })
const shortDates = new Intl.DateTimeFormat(formatLocale, { month: 'short', day: 'numeric', timeZone: 'UTC' })

export const formatNumber = value => numbers.format(value)
export const formatSmallNumber = value => smallNumbers.format(value)
export const formatPercent = value => percentages.format(value)
export const formatDate = value => value ? longDates.format(new Date(value + 'T00:00:00Z')) : '—'
export const formatShortDate = value => value ? shortDates.format(new Date(value + 'T00:00:00Z')) : '—'
export const formatEffort = minutes => formatSmallNumber(minutes / 60) + ' h'
export const dateRange = (end, days) => ({ from: dayOffset(end, 1 - days), to: end })

export function humanizeError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function validateFields(values, rules) {
  const errors = {}
  for (const [name, rulesForField] of Object.entries(rules)) {
    for (const rule of rulesForField) {
      const error = rule(values[name], values)
      if (error) {
        errors[name] = error
        break
      }
    }
  }
  return errors
}

export const required = label => value => !String(value ?? '').trim() ? 'Enter ' + label + '.' : ''
export const maxLength = limit => value => String(value ?? '').length > limit ?
  'Use at most ' + formatNumber(limit) + ' characters.' : ''
export const between = (min, max) => value =>
  Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? '' :
    'Enter a whole number from ' + min + ' to ' + max + '.'
export const oneOf = (allowed, label) => value => allowed.includes(value) ? '' : 'Choose ' + label + '.'

export function safeUrl(value) {
  try {
    if (!/^(https?:|mailto:)/i.test(value)) return null
    return new URL(value).href
  } catch {
    return null
  }
}
