/**
 * Element identity and state, as a predicate.
 *
 * An element-level wait asks "is this control enabled, checked, focused, gone",
 * and the answer has to be a decision on one node's state flags, not on
 * whether some text happens to be on screen. Every function here is pure, so
 * the whole decision is tested without a compositor.
 *
 * The flags are the ones the AT-SPI bridge publishes (state_flags in
 * lib/a11y/bridge.py): enabled, sensitive, showing, visible, focused,
 * focusable, editable, checked, selected, expanded, selectable, active, busy.
 * @module dsh-hyprland/a11y/element-match
 */

/** What an element-level wait can wait for. */
export const WHICH = [
  'appear',
  'disappear',
  'enabled',
  'disabled',
  'checked',
  'unchecked',
  'focused',
  'unfocused',
  'expanded',
  'collapsed',
  'visible',
  'hidden',
  'value',
  'name',
  'state',
]

/** The state flags of one element, or an empty map. */
export function stateOf(entry) {
  const state = entry?.state
  return state && typeof state === 'object' ? state : {}
}

/**
 * The value of one control as text.
 *
 * A slider publishes its number through the AT-SPI value interface and a text
 * field through the editable one, so both are read: matching only the text
 * interface reported every spin button as empty.
 * @param {any} entry
 */
export function valueText(entry) {
  const value = entry?.value
  if (value && typeof value === 'object') {
    for (const key of ['text', 'current']) {
      const candidate = value[key]
      if (candidate === null || candidate === undefined || candidate === '') continue
      return String(candidate)
    }
  }
  if (typeof entry?.text === 'string') return entry.text
  return ''
}

/** A stable signature of one element's state, for "did it change". */
export function stateSignature(entry) {
  const state = stateOf(entry)
  const keys = Object.keys(state).sort()
  return keys.map((key) => key + '=' + (state[key] === true ? '1' : '0')).join(',')
}

/**
 * Whether one element now answers what was asked.
 *
 * An element that is not there answers only "disappear": every other mode is
 * false for a missing element, because "a missing checkbox is not checked" is
 * a wrong answer that a wait would return immediately.
 * @param {any} entry the element, or null when it is not there
 * @param {string} which one of {@link WHICH}
 * @param {string} [expected] the text for "value" and "name"
 */
export function matchesWhich(entry, which, expected) {
  const mode = String(which ?? 'appear')
  const present = entry !== null && entry !== undefined
  if (mode === 'appear') return present
  if (mode === 'disappear') return !present
  if (!present) return false
  const state = stateOf(entry)
  if (mode === 'enabled') return state.enabled === true
  if (mode === 'disabled') return state.enabled !== true
  if (mode === 'checked') return state.checked === true
  if (mode === 'unchecked') return state.checked !== true
  if (mode === 'focused') return state.focused === true
  if (mode === 'unfocused') return state.focused !== true
  if (mode === 'expanded') return state.expanded === true
  if (mode === 'collapsed') return state.expanded !== true
  // A window that is not shown at all is not visible, even when the visible
  // flag still says so: the showing flag is the one the compositor updates.
  if (mode === 'visible') return state.visible === true && state.showing !== false
  if (mode === 'hidden') return state.visible !== true || state.showing === false
  // A label is UI text, and a caller types it the way a person reads it: the
  // match ignores case, the same way choose() lowercases its query. A value
  // is matched the same way, so "42.5" matches "42" and "Hyprland" matches
  // "hyprland", instead of a wait that never answers over a capital letter.
  if (mode === 'value') {
    const wanted = String(expected ?? '').trim().toLowerCase()
    return wanted !== '' && valueText(entry).toLowerCase().includes(wanted)
  }
  if (mode === 'name') {
    const wanted = String(expected ?? '').trim().toLowerCase()
    return wanted !== '' && String(entry.name ?? '').toLowerCase().includes(wanted)
  }
  // "state" is not a property of one element: it asks whether the flags
  // changed since the wait started, which the polling loop compares. It is in
  // the vocabulary so the enum and the loop cannot drift, and one element
  // alone never answers "it changed".
  if (mode === 'state') return false
  return false
}

/**
 * Describe one element for the answer.
 * @param {any} entry
 */
export function describeElement(entry) {
  if (!entry) return null
  return {
    role: entry.role ?? null,
    name: entry.name ?? null,
    description: entry.description ?? null,
    text: typeof entry.text === 'string' ? entry.text.slice(0, 400) : null,
    value: valueText(entry) || null,
    rect: entry.rect ?? null,
    state: stateOf(entry),
    path: Array.isArray(entry.path) ? entry.path : null,
  }
}
