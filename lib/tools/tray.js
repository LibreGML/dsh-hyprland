/**
 * hypr_tray: read and drive status-notifier tray items and their menus.
 * @module dsh-hyprland/tools/tray
 */
import { clickTrayMenu, listTrayItems, readAllTrayMenus, readTrayMenu } from '../desktop/tray.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalBoolean, renderValue, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read and drive the tray (status notifier) icons a bar hosts, and the menus they own. A synthetic click on a tray ' +
  'icon reaches the bar widget, so an application-owned menu never opens from it: "status" lists every registered item ' +
  'with its menu object path; "menu" reads one item\'s menu tree as entries with ids; "click" triggers one entry by id, ' +
  'which is what picking it in the menu does. Tray items without a dbusmenu, and items whose program opens no window, say so.'

export function createTrayTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_tray',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['status', 'menu', 'click'], required: true },
      item: {
        type: 'string',
        description: 'Tray item selector: title substring, item id, registered name, or "active" for the active one. Omit for the first.',
      },
      id: { type: 'number', description: 'click: the dbusmenu entry id to trigger (from "menu").' },
      label: { type: 'string', description: 'click: the entry label instead of "id" — an id is rebuilt on every menu read, a label is not.' },
      all: { type: 'boolean', description: 'status: read every item\'s menu as well, not just the list.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = typeof args.action === 'string' ? args.action : ''
        if (action === 'status') {
          const items = await listTrayItems(service, { signal: exec.signal })
          if (optionalBoolean(args.all, false) !== true) return { action, ...items }
          const menus = await readAllTrayMenus(service, { signal: exec.signal })
          return { action, ...items, menus }
        }
        if (action === 'menu') {
          return { action, ...(await readTrayMenu(service, args.item, { signal: exec.signal })) }
        }
        if (action === 'click') {
          if (typeof args.label === 'string' && args.label.trim() !== '') {
            return { action, ...(await clickTrayMenu(service, args.item, { label: args.label }, { signal: exec.signal })) }
          }
          if (args.id === undefined || args.id === null) fail(Code.INVALID_ARGUMENT, 'click needs "id" or "label" from the menu entries.')
          return { action, ...(await clickTrayMenu(service, args.item, { id: args.id }, { signal: exec.signal })) }
        }
        fail(Code.INVALID_ARGUMENT, 'Unknown tray action "' + action + '".')
      })
    },
  }
}
