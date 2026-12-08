/**
 * hypr_send: put files on the clipboard, focus the chat window and paste.
 *
 * The path a person takes by hand, as one call: copy the file in a file manager
 * (which leaves `text/uri-list` on the clipboard), click the chat window, press
 * Ctrl+V. The clipboard carries a FILE LIST, never a path typed as text: a path in
 * the message field is sent as words.
 *
 * Which steps happened is reported, and what is never claimed is the send itself:
 * no chat client reports a send to this layer, so the clipboard is what is proven.
 */
import { Code, fail } from '../core/errors.js'
import { guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'
import { sendFiles, findChatWindows } from '../desktop/send-files.js'

const DESCRIPTION = [
  'Send files to a chat client the way a person does it by hand:',
  'put the file list on the clipboard (`text/uri-list`, what a file manager copy leaves),',
  'focus the chat window, and press Ctrl+V into it.',
  '',
  '`action:"files"` does the whole path and reports which steps ran.',
  '`action:"windows"` lists the chat windows that are open, by class or title.',
  '`action:"dry-run"` names the steps and the window without touching anything.',
  '',
  'A file whose path is not here is refused BEFORE the clipboard changes.',
  '`paste_once:true` serves one paste and exits, so an empty clipboard after the',
  'paste is the confirmation; the default keeps the selection, as a file manager does.',
  'Nothing here is typed into the field: a path typed as text is sent as a message.',
].join('\n')

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    action: { type: 'string' },
    sent: { type: 'integer', description: 'How many files were put on the clipboard.' },
    files: { type: 'array', items: { type: 'string' }, description: 'The absolute paths that were put on the clipboard.' },
    count: { type: 'integer' },
    mime: { type: 'string', description: 'text/uri-list: what a chat client pastes a file from.' },
    window: { type: 'object', additionalProperties: true, description: 'The window that was pasted into.' },
    candidates: { type: 'integer', description: 'How many chat windows matched.' },
    clipboardAfter: { type: 'object', additionalProperties: true },
    read: { type: 'boolean', description: 'Whether the clipboard was read back after the paste.' },
    reason: { type: 'string', description: 'What the clipboard read saw, in words.' },
    note: { type: 'string' },
    dryRun: { type: 'boolean' },
    steps: { type: 'array', items: { type: 'string' } },
  },
}

export function createSendTool(toolkit) {
  const service = toolkit.service
  return {
    name: 'hypr_send',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['files', 'windows', 'dry-run'], required: true },
      paths: { type: 'array', items: { type: 'string' }, description: 'files/dry-run: the files to send, absolute or relative to the plugin working directory.' },
      window: { type: 'string', description: 'Window selector to narrow the chat window by class or title (default the WeChat window).' },
      paste_once: { type: 'boolean', description: 'files: serve one paste and exit (default false, as a file manager copy keeps the selection).' },
      settle_ms: { type: 'integer', description: 'files: how long to wait after the paste before reading the clipboard (default 600, 200-10000).' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        if (action === 'windows') {
          const windows = await service.windows({ fresh: true })
          const found = findChatWindows(windows, args.window)
          const seen = windows.map((row) => String(row.class ?? '')).filter(Boolean)
          return {
            action,
            count: found.length,
            windows: found,
            open: [...new Set(seen)].slice(0, 20),
            note: found.length === 0 ? 'no WeChat window is open; open the chat and try again' : undefined,
          }
        }
        const paths = Array.isArray(args.paths) ? args.paths : []
        if (paths.length === 0) fail(Code.INVALID_ARGUMENT, 'action "files" needs "paths" with at least one file.')
        const settleMs = optionalInteger(args.settle_ms, 600, 'settle_ms', 200, 10000)
        return {
          action,
          ...(await sendFiles(
            {
              service,
              paths,
              window: args.window,
              pasteOnce: args.paste_once === true,
              settleMs,
              dryRun: action === 'dry-run',
            },
            exec,
          )),
        }
      })
    },
  }
}
