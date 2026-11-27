/**
 * hypr_help: embedded Hyprland reference.
 * @module dsh-hyprland/tools/help
 */
import { OUTPUT_SCHEMA, guard, renderValue, toolParameters } from './helpers.js'
import { HELP } from '../help.js'

const TOPICS = ['all', 'computer', 'pointer', 'coordinates', 'dispatchers', 'rules', 'events', 'selectors', 'layouts']

const DESCRIPTION =
  'Return this plugin embedded Hyprland reference: coordinate model, dispatcher table, window/workspace rules, event ' +
  'names, selector grammar and the per-layout message vocabulary. Call it before using an unfamiliar dispatcher, layout ' +
  'message or rule effect instead of guessing.'

export function createHelpTool() {
  return {
    name: 'hypr_help',
    description: DESCRIPTION,
    parameters: toolParameters({
      topic: { type: 'string', enum: TOPICS, description: 'Reference section (default all).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args) {
      return guard(async () => {
        const topic = typeof args.topic === 'string' ? args.topic : 'all'
        if (topic === 'all') return { topics: HELP }
        if (HELP[topic] === undefined) return { error: 'Unknown topic "' + topic + '".', topics: Object.keys(HELP) }
        return { [topic]: HELP[topic] }
      })
    },
  }
}
