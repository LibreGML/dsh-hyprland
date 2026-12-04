/**
 * Runtime rule, bind and config writers.
 *
 * Window rules registered at runtime only reach existing windows after the rule
 * engine re-evaluates them; the Lua rule object's set_enabled() performs that
 * re-evaluation (Hyprland calls updateAllRules from it), so every window rule
 * written by this plugin is applied immediately.
 * @module dsh-hyprland/hypr/rules
 */
import { Code, fail } from '../core/errors.js'
import { luaQuote, luaValue, runLua } from './lua.js'
import { record } from './ledger.js'

/** Register (or update) one window rule and force immediate re-evaluation. */
export async function writeWindowRule(client, rule, options = {}) {
  const code =
    'local __rule = hl.window_rule(' +
    luaValue(rule) +
    ')\n' +
    'if __rule ~= nil then __rule:set_enabled(true) end\n' +
    'return { registered = __rule ~= nil }'
  return runLua(client, code, options)
}

/** Register (or update) one workspace rule. */
export async function writeWorkspaceRule(client, rule, options = {}) {
  const code = 'hl.workspace_rule(' + luaValue(rule) + ')\nreturn { registered = true }'
  return runLua(client, code, options)
}

/** Register (or update) one layer rule. */
export async function writeLayerRule(client, rule, options = {}) {
  const code = 'hl.layer_rule(' + luaValue(rule) + ')\nreturn { registered = true }'
  return runLua(client, code, options)
}

/** Apply one monitor rule. */
export async function writeMonitorRule(client, rule, options = {}) {
  const code = 'hl.monitor(' + luaValue(rule) + ')\nreturn { applied = true }'
  return runLua(client, code, options)
}

/** Bind one key combination to a dispatcher expression. */
export async function writeBind(client, keys, dispatcherExpression, bindOptions, options = {}) {
  const code =
    'local __bind = hl.bind(' +
    luaQuote(keys) +
    ', ' +
    dispatcherExpression +
    (bindOptions && Object.keys(bindOptions).length > 0 ? ', ' + luaValue(bindOptions) : '') +
    ')\n' +
    'return { bound = __bind ~= nil }'
  const result = await runLua(client, code, options)
  // A runtime bind lives in Hyprland memory only: it is gone after a restart,
  // and this undo removes it sooner.
  if (result.value?.bound === true) {
    record({
      kind: 'bind',
      detail: keys,
      state: { type: 'bind-remove', keys },
      undo: () => removeBind(client, keys, options),
    })
  }
  return result
}

/** Remove every bind registered for one key combination (or all binds). */
export async function removeBind(client, keys, options = {}) {
  const code = 'hl.unbind(' + luaQuote(keys) + ')\nreturn { removed = true }'
  return runLua(client, code, options)
}

/** Read one config value through the Lua config manager. */
export async function configGet(client, path, options = {}) {
  const result = await runLua(client, 'return hl.get_config(' + luaQuote(path) + ')', options)
  if (!result.ok || result.value !== null) return result
  // hl.get_config answers nil both for a path that does not exist and for one
  // whose value is nil, so a null is confirmed against hyprctl: it answers
  // "no such option" for a path it does not know, and that used to come back
  // as "value: null" instead of the typo it is.
  const reply = await client
    .request('getoption ' + path, { signal: options.signal, allowUnknown: true, timeoutMs: options.timeoutMs })
    .catch(() => null)
  if (reply !== null && String(reply).trim() === 'no such option') {
    fail(
      Code.INVALID_ARGUMENT,
      'No config option matched "' + path + '". Call action:"describe" with query to find it.',
    )
  }
  return result
}

/** Set one dotted config path to a JSON value.
 *
 * Hyprland accepts a write to a path that does not exist and reports nothing,
 * so the value is read back: a path the config manager does not know reads
 * back as null, which used to be returned as "applied: true".
 */
export async function configSet(client, path, value, options = {}) {
  const code =
    'hl.config({ [' + luaQuote(path) + '] = ' + luaValue(value) + ' })\n' +
    'return { applied = true, readBack = hl.get_config(' + luaQuote(path) + ') }'
  return runLua(client, code, options)
}

/** Set several nested config values at once. */
export async function configSetMany(client, values, options = {}) {
  const code = 'hl.config(' + luaValue(values) + ')\nreturn { applied = true }'
  return runLua(client, code, options)
}
