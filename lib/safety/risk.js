/**
 * What a control *means*, before it is clicked.
 *
 * A tool that only sees rectangles cannot tell "查询" from "删除": both are a
 * button at an address. That is exactly how fifteen records were deleted in one
 * click. This module reads the label a control carries and classifies it, so a
 * destructive control is refused before any pointer moves, and the caller has to
 * say confirm: true on purpose.
 * @module dsh-hyprland/safety/risk
 */
import { Code, fail } from '../core/errors.js'

/** Words that mean "this removes or overwrites something". */
export const DESTRUCTIVE_PATTERNS = [
  // Chinese
  '删除', '刪除', '移除', '清除', '清空', '格式化', '初始化', '重置', '卸载', '卸载',
  '退出', '注销', '登出', '丢弃', '放弃', '覆盖', '覆盖保存', '全部删除', '批量删除',
  '作废', '撤销审批', '解绑', '退订', '关闭账户', '删除账户',
  // English
  'delete', 'remove', 'erase', 'clear all', 'clear', 'reset', 'format', 'uninstall',
  'discard', 'overwrite', 'sign out', 'log out', 'logout', 'destroy', 'purge', 'trash',
  'wipe', 'revoke', 'deactivate account', 'delete account', 'deletion', 'deleting', 'removing', 'resetting',
]

/** Words that write something: allowed, but only with verification. */
export const CAUTION_PATTERNS = [
  '保存', '提交', '发送', '发布', '上传', '支付', '付款', '购买', '下单', '确认', '确定',
  '同意', '审核通过', '导入', '同步', '更新',
  'save', 'submit', 'send', 'publish', 'upload', 'pay', 'purchase', 'confirm', 'apply',
  'import', 'sync', 'update', 'ok',
]

/** Select-all wording: harmless on one row, destructive on a list. */
export const BULK_PATTERNS = ['全选', '全部选择', '选择全部', 'select all', 'select-all', 'check all']

function haystack(element) {
  const parts = []
  for (const key of ['name', 'text', 'description', 'label', 'value']) {
    if (element && typeof element[key] === 'string') parts.push(element[key])
  }
  for (const piece of element?.pieces ?? []) {
    if (typeof piece?.text === 'string') parts.push(piece.text)
  }
  return parts.join(' ').toLowerCase()
}

/** Whether a label contains any of the words (whole-word for Latin, substring for CJK). */
export function matchesAny(label, words) {
  const value = String(label ?? '').toLowerCase()
  if (value === '') return null
  for (const word of words) {
    const needle = word.toLowerCase()
    if (/^[\x00-\x7f]+$/.test(needle)) {
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp('(^|[^a-z])' + escaped + '([^a-z]|$)').test(value)) return word
      continue
    }
    if (value.includes(needle)) return word
  }
  return null
}

/**
 * Classify one element.
 * @param {{ name?: string, text?: string, description?: string, role?: string, rowCount?: number }} element
 * @param {{ allowBulkSelect?: boolean }} [options]
 * @returns {{ level: 'destructive'|'caution'|'safe', reason: string|null, word: string|null }}
 */
export function classify(element, options = {}) {
  const label = haystack(element)
  const bulk = matchesAny(label, BULK_PATTERNS)
  const rows = Number(element?.rowCount)
  // A select-all control is refused unless the caller allowed it or the list is
  // known to hold at most one row: an unknown row count is the dangerous case,
  // not the safe one.
  if (bulk && options.allowBulkSelect !== true && !(Number.isFinite(rows) && rows <= 1)) {
    return {
      level: 'destructive',
      reason:
        'this control selects every row at once ("' +
        bulk +
        '")' +
        (Number.isFinite(rows) ? ' and the list has ' + rows + ' rows' : ' and the list length is unknown'),
      word: bulk,
    }
  }
  const destructive = matchesAny(label, DESTRUCTIVE_PATTERNS)
  if (destructive) return { level: 'destructive', reason: 'the label says "' + destructive + '"', word: destructive }
  const caution = matchesAny(label, CAUTION_PATTERNS)
  if (caution) return { level: 'caution', reason: 'the label says "' + caution + '"', word: caution }
  return { level: 'safe', reason: null, word: null }
}

/**
 * Refuse a destructive element unless the caller confirmed it.
 * @param {{ name?: string, text?: string, description?: string, role?: string, rowCount?: number }} element
 * @param {{ confirm?: boolean, allowBulkSelect?: boolean, dryRun?: boolean }} options
 */
export function guard(element, options = {}) {
  const risk = classify(element, options)
  if (risk.level === 'destructive' && options.confirm !== true) {
    if (options.dryRun === true) return { ...risk, blocked: true, would: 'click' }
    fail(
      Code.BLOCKED,
      'Refusing to activate "' +
        String(element?.name || element?.text || element?.role || 'an unnamed control').slice(0, 80) +
        '": ' +
        risk.reason +
        '. Nothing was clicked. Re-run with confirm: true if this is really what you want.',
    )
  }
  return { ...risk, blocked: false }
}
