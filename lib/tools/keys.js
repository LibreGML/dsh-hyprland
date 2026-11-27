/**
 * hypr_keys: the user own keybinds, listed and replayed.
 * @module dsh-hyprland/tools/keys
 */
import { readKeybinds, runBind } from "../keys.js"
import { Code, fail } from "../errors.js"
import { OUTPUT_SCHEMA, guard, renderValue, requireString, toolParameters } from "./helpers.js"

const DESCRIPTION =
  'List and replay the keybinds from the user Hyprland config. "list" returns every bind with its combo, ' +
  'human description, source line and the exact Lua expression it runs; "press" runs that same expression, ' +
  'which is what the key press itself does, so anything a human can trigger with a shortcut becomes ' +
  'callable. Use a query to find a bind by what it does (for example "screenshot" or "volume").'

export function createKeysTool(toolkit) {
  const { service } = toolkit
  return {
    name: "hypr_keys",
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: "string", enum: ["list", "press"], required: true },
      combo: { type: "string", description: "press: the combo to run, e.g. \"SUPER + SHIFT + S\"." },
      query: { type: "string", description: "list: filter by combo or description substring." },
      limit: { type: "integer", description: "list: maximum rows (default 200)." },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, "action")
        const read = await readKeybinds(service, { query: args.query, signal: exec.signal })
        if (action === "list") {
          const limit = Math.max(1, Math.min(400, Number(args.limit) || 200))
          return {
            path: read.path,
            total: read.total,
            count: Math.min(limit, read.binds.length),
            binds: read.binds.slice(0, limit),
          }
        }
        if (action !== "press") fail(Code.INVALID_ARGUMENT, "Unknown keys action \"" + action + "\".")
        const combo = requireString(args.combo, "combo")
        const wanted = combo.toLowerCase().replace(/\s+/g, " ")
        const row = read.binds.find((bind) => bind.combo.toLowerCase().replace(/\s+/g, " ") === wanted)
        if (!row) {
          const similar = read.binds.filter((bind) => bind.combo.toLowerCase().includes(wanted.split(" + ").pop())).slice(0, 8)
          fail(
            Code.INVALID_ARGUMENT,
            "No bind matches \"" + combo + "\"." +
              (similar.length > 0 ? " Closest: " + similar.map((bind) => bind.combo).join(", ") : " Use action \"list\" to see them."),
          )
        }
        if (service.config.dryRun) return { dryRun: true, would: { combo: row.combo, expression: row.expression } }
        const result = await runBind(service, row, { variables: read.variables, signal: exec.signal })
        return { ...result, line: row.line }
      })
    },
  }
}
