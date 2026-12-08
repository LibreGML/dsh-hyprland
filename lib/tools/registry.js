/**
 * The tool factory table: one source for the plugin and the MCP server.
 *
 * The DSH plugin registers these factories through ctx.tools.register and the
 * MCP server answers tools/list from the same table, so a tool cannot exist in
 * one and be missing in the other. The order here is the order a reader sees
 * in docs/tools.md, and the count in the READMEs is derived from it.
 * @module dsh-hyprland/tools/registry
 */
import { createA11yTool } from './a11y.js'
import { createActTool } from './act.js'
import { createAppTool } from './app.js'
import { createBarTool } from './bar.js'
import { createBookmarksTool } from './bookmarks.js'
import { createBrowserTool } from './browser.js'
import { createAudioTool } from './audio.js'
import { createCameraTool } from './camera.js'
import { createCaptureTool } from './capture.js'
import { createDevtoolsTool } from './devtools.js'
import { createDomTool } from './dom.js'
import { createClipboardTool } from './clipboard.js'
import { createConfigTool } from './config.js'
import { createEventsTool } from './events.js'
import { createExecTool } from './exec.js'
import { createFirefoxTool } from './firefox.js'
import { createHelpTool } from './help.js'
import { createHistoryTool } from './history.js'
import { createHttpTool } from './http.js'
import { createInputTool } from './input.js'
import { createKeysTool } from './keys.js'
import { createLayoutTool } from './layout.js'
import { createLockTool } from './lock.js'
import { createLookTool } from './look.js'
import { createLuaTool } from './lua.js'
import { createMonitorTool } from './monitor.js'
import { createOverviewTool } from './overview.js'
import { createPixelTool } from './pixel.js'
import { createReadTool } from './read.js'
import { createRecordTool } from './record.js'
import { createSendTool } from './send.js'
import { createSnapshotTool } from './snapshot.js'
import { createStateTool } from './state.js'
import { createSystemTool } from './system.js'
import { createTrayTool } from './tray.js'
import { createWaitTool } from './wait.js'
import { createWindowTool } from './window.js'
import { createWorkspaceTool } from './workspace.js'

/** Every tool factory, in the order the docs list them. */
export const TOOL_FACTORIES = [
  createReadTool,
  createStateTool,
  createLookTool,
  createOverviewTool,
  createPixelTool,
  createActTool,
  createA11yTool,
  createBrowserTool,
  createAppTool,
  createBarTool,
  createKeysTool,
  createLockTool,
  createTrayTool,
  createWindowTool,
  createWorkspaceTool,
  createLayoutTool,
  createMonitorTool,
  createInputTool,
  createAudioTool,
  createCameraTool,
  createCaptureTool,
  createRecordTool,
  createBookmarksTool,
  createHistoryTool,
  createFirefoxTool,
  createClipboardTool,
  createWaitTool,
  createEventsTool,
  createConfigTool,
  createExecTool,
  createLuaTool,
  createHelpTool,
  createSystemTool,
  createSnapshotTool,
  createSendTool,
  createDevtoolsTool,
  createDomTool,
  createHttpTool,
]

/**
 * Build every tool for one toolkit.
 *
 * A factory that throws stops the whole set, so the caller sees which tool
 * could not be built instead of a partial list that looks complete.
 * @param {{ service: any, llm?: any, config?: any }} toolkit
 * @returns {Array<{ name: string, description: string, parameters: any, output: any, execute: Function }>}
 */
export function createTools(toolkit) {
  return TOOL_FACTORIES.map((factory) => factory(toolkit))
}
