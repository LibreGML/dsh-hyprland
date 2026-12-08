/**
 * Candidate lists, expanded the way a real wordlist is written.
 *
 * A brute-force run is a product of two lists and a request template, so the
 * list has to be expandable from what a caller actually has: an inline list, a
 * file, or a pattern (`{a,b}` and `{1..9}`). Everything here is pure, so the
 * expansion is tested without touching a network or a file system — the only
 * I/O is `readWords`, which is the one place a caller's file is read.
 *
 * Encoding is decided here rather than by the caller: a credential placed in a
 * URL path needs percent-encoding, one placed in a form body needs form
 * encoding, and one placed in a JSON body needs JSON escaping. Doing it at the
 * substitution point is what keeps a password containing `&`, `/` or `"` from
 * silently changing the request.
 * @module dsh-hyprland/browser/wordlist
 */
import { existsSync, readFileSync } from 'node:fs'
import { Code, fail } from '../core/errors.js'

/** How a substituted value is encoded for its position in the request. */
export const ENCODINGS = ['none', 'url', 'form', 'json']

/** Refuse a list that would expand past this many entries. */
export const MAX_ENTRIES = 1_000_000

/**
 * Expand `{a,b}` alternations and `{1..9}` ranges, left to right and nested.
 *
 * The brace syntax is the one wordlists are published in, and it is expanded
 * recursively so `{a,b}{1..2}` is four entries rather than one literal. An
 * unbalanced brace is returned as written: a password really can contain `{`.
 * @param {string} pattern
 * @param {{ max?: number }} [options]
 * @returns {string[]}
 */
export function expandBraces(pattern, options = {}) {
  const max = Math.max(1, Number(options.max) || MAX_ENTRIES)
  const out = []
  const walk = (text) => {
    if (out.length >= max) return
    const start = findOpenBrace(text)
    if (start < 0) {
      out.push(text)
      return
    }
    const close = findCloseBrace(text, start)
    if (close < 0) {
      // An unbalanced brace is a literal character, not a malformed pattern.
      out.push(text)
      return
    }
    const body = text.slice(start + 1, close)
    const head = text.slice(0, start)
    const tail = text.slice(close + 1)
    for (const alternative of expandBraceBody(body)) {
      if (out.length >= max) return
      walk(head + alternative + tail)
    }
  }
  walk(String(pattern ?? ''))
  return out.slice(0, max)
}

/** The index of the first `{` that has a matching `}` after it, or -1. */
function findOpenBrace(text) {
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '{' && findCloseBrace(text, index) >= 0) return index
  }
  return -1
}

/** The index of the `}` that closes the brace at `start`, honouring nesting. */
function findCloseBrace(text, start) {
  let depth = 0
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** The alternatives of one brace body: a list, a numeric range, or one literal. */
function expandBraceBody(body) {
  const range = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(body.trim())
  if (range) {
    const from = Number(range[1])
    const to = Number(range[2])
    const step = Math.abs(Number(range[3] ?? 1)) || 1
    // The width is the width of the pattern as written, not of the numbers:
    // `{01..03}` has a one-digit value and a two-digit spelling, and taking
    // the number's length produced '1' where '01' was asked for.
    const width = Math.max(range[1].replace('-', '').length, range[2].replace('-', '').length)
    const padded = /^-?0\d/.test(range[1]) || /^-?0\d/.test(range[2])
    const values = []
    if (from <= to) {
      for (let value = from; value <= to; value += step) values.push(formatNumber(value, width, padded))
    } else {
      for (let value = from; value >= to; value -= step) values.push(formatNumber(value, width, padded))
    }
    return values
  }
  // A body with no comma is one literal alternative, which is what a password
  // containing a brace looks like once it is inside the pattern.
  if (!body.includes(',')) return [body]
  return splitAlternatives(body)
}

/** Split on commas that are not inside a nested brace. */
function splitAlternatives(body) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of body) {
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

/** Zero-pad a range value, keeping a leading minus sign out of the padding. */
function formatNumber(value, width, padded) {
  if (!padded) return String(value)
  const sign = value < 0 ? '-' : ''
  return sign + String(Math.abs(value)).padStart(width, '0')
}

/**
 * Encode one substituted value for where it lands in the request.
 * @param {string} value
 * @param {'none'|'url'|'form'|'json'} [encoding]
 */
export function encodeValue(value, encoding = 'none') {
  const text = String(value ?? '')
  if (encoding === 'url') return encodeURIComponent(text)
  if (encoding === 'form') return encodeURIComponent(text).replace(/%20/g, '+')
  if (encoding === 'json') return JSON.stringify(text).slice(1, -1)
  return text
}

/**
 * Replace `${name}` and `{{name}}` placeholders with encoded values.
 *
 * Both spellings are accepted because a caller copying a template out of
 * another tool writes one or the other, and a template with no placeholder is
 * returned unchanged rather than refused: a fixed request is a valid attempt.
 * @param {string} template
 * @param {Record<string, string>} values
 * @param {'none'|'url'|'form'|'json'} [encoding]
 */
export function expandTemplate(template, values, encoding = 'none') {
  let text = String(template ?? '')
  if (!ENCODINGS.includes(encoding)) {
    fail(Code.INVALID_ARGUMENT, 'Unknown encoding "' + encoding + '". Use ' + ENCODINGS.join(', ') + '.')
  }
  for (const [name, raw] of Object.entries(values ?? {})) {
    const encoded = encodeValue(raw, encoding)
    text = text.split('${' + name + '}').join(encoded)
    text = text.split('{{' + name + '}}').join(encoded)
  }
  return text
}

/** Whether a template still holds a placeholder after substitution. */
export function pendingPlaceholders(template) {
  return [...String(template ?? '').matchAll(/\$\{([A-Za-z0-9_.-]+)\}|\{\{([A-Za-z0-9_.-]+)\}\}/g)].map(
    (match) => match[1] ?? match[2],
  )
}

/**
 * Read a wordlist file: one word per line, blank lines and `#` comments dropped.
 *
 * A file that does not exist is refused instead of read as an empty list,
 * because an empty list makes a brute-force run answer "no hits" in silence.
 * @param {string} path
 * @param {{ max?: number }} [options]
 * @returns {string[]}
 */
export function readWords(path, options = {}) {
  const file = String(path ?? '')
  if (!existsSync(file)) fail(Code.INVALID_ARGUMENT, 'The wordlist "' + file + '" does not exist.')
  const max = Math.max(1, Number(options.max) || MAX_ENTRIES)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    fail(Code.INVALID_ARGUMENT, 'The wordlist "' + file + '" is not readable: ' + String(error?.message ?? error) + '.')
  }
  const words = []
  for (const line of text.split(/\r?\n/)) {
    const word = line.trim()
    if (word === '' || word.startsWith('#')) continue
    words.push(word)
    if (words.length >= max) break
  }
  return words
}

/** Whether a list value names a file rather than an inline list. */
function isFilePath(value) {
  return typeof value === 'string' && (value.startsWith('@') || value.startsWith('file:'))
}

/** Strip the file marker off a list value. */
function filePathOf(value) {
  return value.startsWith('@') ? value.slice(1) : value.slice(5)
}

/**
 * Coerce one list argument into words.
 *
 * Accepted in one place so a caller has one argument to learn: an array, a file
 * (`@/path` or `file:/path`), or an inline list separated by commas or
 * newlines. A bare string is one word, not a comma list, unless it contains a
 * separator — which is why `admin` is one word and `admin,root` is two.
 * @param {string|string[]|undefined|null} value
 * @param {string} name argument name for the failure message
 * @param {{ max?: number }} [options]
 * @returns {string[]}
 */
export function coerceList(value, name, options = {}) {
  const max = Math.max(1, Number(options.max) || MAX_ENTRIES)
  if (Array.isArray(value)) return value.map((item) => String(item)).slice(0, max)
  if (value === undefined || value === null) return []
  if (typeof value !== 'string') fail(Code.INVALID_ARGUMENT, '"' + name + '" must be a string or an array of strings.')
  const text = value.trim()
  if (text === '') return []
  if (isFilePath(text)) return readWords(filePathOf(text), { max })
  // A newline list, or a comma list, is expanded; a single word is not split
  // on a character a password can contain.
  const parts = /\n|\r/.test(text) ? text.split(/\r?\n/) : text.includes(',') ? text.split(',') : [text]
  const words = []
  for (const part of parts) {
    const word = part.trim()
    if (word === '' || word.startsWith('#')) continue
    words.push(word)
    if (words.length >= max) break
  }
  return words
}

/**
 * Expand every list argument, then the braces inside each word.
 * @param {{ value?: any, name: string, max?: number }} options
 */
export function expandList(options) {
  const words = coerceList(options.value, options.name, { max: options.max })
  const out = []
  for (const word of words) {
    for (const expanded of expandBraces(word, { max: options.max })) out.push(expanded)
  }
  return out
}

/**
 * Build the attempt list: every credential pair, in order.
 *
 * `cartesian` is the only combination that covers both lists; `zip` pairs them
 * by position, which is how "one password per user" lists are published, and
 * `spray` pairs one password with every user, which is the shape a lockout
 * limit forces. Sizes are checked before the product is built, because a
 * million attempts is a run that should be refused instead of discovered later.
 * @param {{ users: string[], passwords: string[], combine?: 'cartesian'|'zip'|'spray', max?: number }} options
 * @returns {Array<{ index: number, username: string, password: string }>}
 */
export function buildPairs(options) {
  const users = options.users ?? []
  const passwords = options.passwords ?? []
  const combine = options.combine ?? 'cartesian'
  const max = Math.max(1, Number(options.max) || MAX_ENTRIES)
  if (!['cartesian', 'zip', 'spray'].includes(combine)) {
    fail(Code.INVALID_ARGUMENT, 'Unknown combine "' + combine + '". Use cartesian, zip or spray.')
  }
  if (users.length === 0 && passwords.length === 0) {
    fail(Code.INVALID_ARGUMENT, 'A brute-force run needs at least one username or one password list.')
  }
  // A run with no users is a password spray against one empty user, which is
  // how a single-field token is brute-forced.
  const userList = users.length === 0 ? [''] : users
  const passList = passwords.length === 0 ? [''] : passwords
  const size =
    combine === 'cartesian'
      ? userList.length * passList.length
      : combine === 'zip'
        ? Math.max(userList.length, passList.length)
        : userList.length * passList.length
  if (size > max) {
    fail(
      Code.INVALID_ARGUMENT,
      'This run would make ' +
        size +
        ' attempts, past the limit of ' +
        max +
        '. Narrow the lists or raise "maxAttempts".',
    )
  }
  const pairs = []
  let index = 0
  if (combine === 'zip') {
    const length = Math.max(userList.length, passList.length)
    for (let at = 0; at < length; at += 1) {
      pairs.push({ index: index += 1, username: userList[at] ?? userList[userList.length - 1], password: passList[at] ?? passList[passList.length - 1] })
    }
    return pairs
  }
  for (const username of userList) {
    for (const password of passList) {
      pairs.push({ index: index += 1, username, password })
    }
  }
  return pairs
}
