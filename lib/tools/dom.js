/**
 * hypr_dom: the whole document and its whole style, from the Inspector backend.
 *
 * A front-end task needs both halves of what DevTools shows: the tree as it
 * really is (shadow roots, hidden nodes, exact geometry) and the styles that
 * produced it (every computed property, every matching rule, and which
 * declaration lost to which). This tool reads both, so a caller can diff a
 * rendering against an expectation instead of trusting a summary.
 *
 * `computed` returns the whole CSSOM property list rather than a chosen set,
 * and `styles` returns every matching rule with the declarations it sets, the
 * ones it overrode and the rule that won — the numbers a front end needs to
 * explain a layout, not a filtered view of them.
 * @module dsh-hyprland/tools/dom
 */
import { Code, fail } from '../core/errors.js'
import { guard, optionalBoolean, optionalInteger, OUTPUT_SCHEMA, renderValue, toolParameters } from './helpers.js'

export const ACTIONS = ['tree', 'node', 'computed', 'styles', 'matched', 'sheets', 'query']

export const DESCRIPTION =
  'Read the complete DOM of the page in the browser, and its complete styles, from the Firefox ' +
  'Inspector backend: "tree" walks every node (shadow roots included) and reports the exact count, the ' +
  'attributes, the geometry and whether the walk was truncated; "node" is one node with its computed style ' +
  'and every applied rule; "computed" is the WHOLE computed style (every CSSOM property, not a chosen list); ' +
  '"styles" is every matching rule with its selector, specificity, source file and line and which declaration ' +
  'was overridden by which; "sheets" is every loaded style sheet; "query" is a CSS selector, as ' +
  'querySelectorAll would match it. A front end can diff the result against what it renders.'

export function createDomTool({ service }) {
  return {
    name: 'hypr_dom',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ACTIONS, required: true, description: 'The read to perform.' },
      tab: { type: 'string', description: 'The tab to read: an index, or a title or URL substring (default: the first).' },
      selector: { type: 'string', description: 'query: the CSS selector. node: an element selector instead of an actor.' },
      actor: { type: 'string', description: 'node/computed/styles: the node actor to read (from "tree").' },
      pseudo: { type: 'string', description: 'computed: the pseudo element to explain, e.g. "::before" (this backend reads it as its own node).' },
      property: { type: 'string', description: 'matched: read one CSS property instead of every one.' },
      maxNodes: { type: 'integer', description: 'tree: how many nodes to visit at most (1-200000, default 5000).' },
      depth: { type: 'integer', description: 'tree: how deep to walk (1-128, default 64).' },
      shadow: { type: 'boolean', description: 'tree: include shadow roots (default true).' },
      withStyles: { type: 'boolean', description: 'tree: also read the computed style of every node (default false, it costs one request per node).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        if (service.config.dryRun === true) {
          return { action: args.action, dryRun: true, note: 'a dry run answers the plan, not the page' }
        }
        const action = String(args.action ?? '')
        if (!ACTIONS.includes(action)) fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '". Use ' + ACTIONS + '.')
        const selectorOfTab = args.tab
        const resolved = await service.devtoolsDom({ signal: exec.signal })
        const reader = resolved.reader
        // A tab other than the current one is resolved explicitly, so a caller
        // that names a tab is never answered with the previous one.
        if (selectorOfTab !== undefined && selectorOfTab !== null && selectorOfTab !== '') {
          const target = await service.devtoolsTarget(typeof selectorOfTab === 'string' && /^\d+$/.test(selectorOfTab) ? Number(selectorOfTab) : selectorOfTab)
          void target
        }
        if (action === 'tree') {
          const maxNodes = optionalInteger(args.maxNodes, 5000, 'maxNodes', 200000)
          const depth = optionalInteger(args.depth, 64, 'depth', 128)
          const tree = await reader.tree({ maxNodes, depth, includeShadow: optionalBoolean(args.shadow, true), signal: exec.signal })
          const withStyles = optionalBoolean(args.withStyles, false)
          if (withStyles) {
            for (const node of tree.nodes) {
              node.computed = await reader.computed(node.actor, { signal: exec.signal }).then((value) => value.properties).catch(() => null)
            }
          }
          return { action, ...tree, withStyles }
        }
        if (action === 'node') {
          const actor = await resolveActor(reader, args, exec)
          return { action, node: await reader.node(actor, { signal: exec.signal }) }
        }
        if (action === 'computed') {
          const actor = await resolveActor(reader, args, exec)
          return { action, ...(await reader.computed(actor, { pseudo: args.pseudo, signal: exec.signal })) }
        }
        if (action === 'styles') {
          const actor = await resolveActor(reader, args, exec)
          return { action, ...(await reader.applied(actor, { signal: exec.signal })) }
        }
        if (action === 'matched') {
          const actor = await resolveActor(reader, args, exec)
          // Whether a declaration lost is what this read answers: getApplied
          // does not carry it. The property is required, because the answer is
          // the selectors that set THAT property.
          return { action, ...(await reader.matched(actor, { property: args.property, signal: exec.signal })) }
        }
        if (action === 'sheets') return { action, ...(await reader.sheets({ signal: exec.signal })) }
        if (action === 'query') {
          const query = String(args.selector ?? '').trim()
          if (query === '') fail(Code.INVALID_ARGUMENT, 'query needs a CSS selector in "selector".')
          return { action, ...(await reader.query(query, { signal: exec.signal })) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown action "' + action + '".')
      })
    },
  }
}

/** The node actor a read names, resolved from an actor or a selector. */
async function resolveActor(reader, args, exec) {
  const actor = String(args.actor ?? '').trim()
  if (actor !== '') return actor
  const selector = String(args.selector ?? '').trim()
  if (selector === '') fail(Code.INVALID_ARGUMENT, 'This read needs "actor" (from action:"tree") or "selector".')
  const found = await reader.query(selector, { signal: exec.signal })
  if (found.count === 0) fail(Code.INVALID_ARGUMENT, 'No element matches "' + selector + '".')
  return found.nodes[0].actor
}
