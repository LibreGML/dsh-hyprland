/**
 * hypr_clipboard: read and write the Wayland clipboard.
 * @module dsh-hyprland/tools/clipboard
 */
import { tmpdir } from 'node:os'
import { readClipboard, writeClipboard, waylandEnv, typeText } from '../hypr/text.js'
import { clipboardHasImage, clipboardTypes, decodeClipboardEntry, MAX_IMAGE_BYTES, readClipboardHistory, readClipboardImage, writeClipboardImage ,
  readClipboardFiles,
  writeClipboardFiles} from '../core/clipboard.js'
import { Code, fail } from '../core/errors.js'
import { OUTPUT_SCHEMA, guard, optionalInteger, renderValue, requireString, toolParameters } from './helpers.js'

const DESCRIPTION =
  'Read or write the Wayland text clipboard. "get" returns the current text (capped), "set" replaces it, and "paste" ' +
  'writes text and pastes it into the focused window (or an explicit one) with Ctrl+V (Ctrl+Shift+V in terminals). ' +
  '"history" lists cliphist entries, "decode" returns one entry in full, "types" lists the offered MIME types, ' +
  '"has-image" reports whether the clipboard holds an image, "get-image" writes that image to a file, and ' +
  '"set-image" puts a local image on the clipboard.'

export function createClipboardTool(toolkit) {
  const { service } = toolkit
  return {
    name: 'hypr_clipboard',
    description: DESCRIPTION,
    parameters: toolParameters({
      action: { type: 'string', enum: ['get', 'set', 'paste', 'history', 'decode', 'types', 'has-image', 'get-image', 'set-image', 'has-files', 'get-files', 'set-files'], required: true },
      text: { type: 'string', description: 'Text for set/paste.' },
      window: { type: 'string', description: 'Window selector for paste (default focused window).' },
      limit: { type: 'integer', description: 'Maximum characters returned by get (default 4000).' },
      method: { type: 'string', enum: ['auto', 'keys', 'clipboard'], description: 'Typing method for paste (default auto).' },
      id: { type: 'string', description: 'decode: cliphist entry id.' },
      primary: { type: 'boolean', description: 'Read or write the PRIMARY selection instead of the clipboard.' },
      path: { type: 'string', description: 'get-image: where to write the file; set-image: the image file to put on the clipboard.' },
      save: { type: 'boolean', description: 'get-image: keep the file in the plugin cache (default true); false writes to the temporary directory.' },
      paths: { type: 'array', items: { type: 'string' }, description: 'set-files: the files to put on the clipboard as text/uri-list, the way a file manager copy leaves them.' },
      paste_once: { type: 'boolean', description: 'set-files: serve one paste and exit (default false, the way a file manager copy keeps the selection). A one-shot list is told apart by the clipboard being empty after the paste.' },
    }),
    output: { schema: OUTPUT_SCHEMA, render: renderValue },
    async execute(args, exec) {
      return guard(async () => {
        await service.init()
        const action = requireString(args.action, 'action')
        const env = waylandEnv(service.env)
        if (action === 'get') {
          const text = await readClipboard(env, args.primary === true)
          if (text === null) return { action: 'get', empty: true, text: '' }
          const limit = optionalInteger(args.limit, 4000, 'limit', 100000)
          return {
            action: 'get',
            empty: text.length === 0,
            length: text.length,
            truncated: text.length > limit,
            text: text.slice(0, limit),
          }
        }
        if (action === 'types') return { action, types: await clipboardTypes(env) }
        if (action === 'has-image') return { action, ...(await clipboardHasImage(env, { signal: exec.signal })) }
        if (action === 'get-image') {
          // An image read is refused when the clipboard holds text only: an empty
          // file would look like an image that failed to decode.
          const image = await readClipboardImage(env, {
            path: args.path,
            dir: args.save === false ? tmpdir() : undefined,
            maxBytes: MAX_IMAGE_BYTES,
            signal: exec.signal,
          })
          return { action, ...image }
        }
        if (action === 'has-files') {
          // A file copy is `text/uri-list`, and a clipboard whose only type is
          // `text/plain` holds the PATH as words, which a chat client sends as
          // a message instead of the file.
          const found = await readClipboardFiles(env)
          return { action, hasFiles: found.hasFiles, count: found.count, files: found.files, types: found.types }
        }
        if (action === 'get-files') {
          const found = await readClipboardFiles(env)
          const limit = optionalInteger(args.limit, 20, 'limit', 100)
          return {
            action,
            hasFiles: found.hasFiles,
            count: found.count,
            truncated: found.files.length > limit,
            files: found.files.slice(0, limit),
            types: found.types,
          }
        }
        if (action === 'set-files') {
          const list = Array.isArray(args.paths) ? args.paths : []
          if (list.length === 0) fail(Code.INVALID_ARGUMENT, 'set-files needs "paths" with at least one file.')
          if (service.config.dryRun) return { dryRun: true, would: { action, count: list.length } }
          const written = await writeClipboardFiles(list, env, { pasteOnce: args.paste_once === true })
          // A ONE-SHOT list is not read back here: the read is the one paste it
          // serves, so reading it left the real recipient with an empty clipboard
          // (measured: paste_once:true then has-files answered no files). A
          // selection that stays is read back, so the caller sees the MIME the
          // compositor really offers rather than the one this plugin meant.
          if (written.pasteOnce === true) {
            return { action, ...written, readBack: { hasFiles: null, count: null, files: [], note: 'not read back: reading a one-shot list consumes the paste the recipient needs' } }
          }
          const after = await readClipboardFiles(env)
          return { action, ...written, readBack: { hasFiles: after.hasFiles, count: after.count, files: after.files } }
        }
        if (action === 'set-image') {
          const source = requireString(args.path, 'path')
          return { action, ...(await writeClipboardImage(source, env, { maxBytes: MAX_IMAGE_BYTES, signal: exec.signal })) }
        }
        if (action === 'history') {
          const entries = await readClipboardHistory(env, { limit: optionalInteger(args.limit, 20, 'limit', 200), query: args.text })
          return { action, count: entries.length, entries }
        }
        if (action === 'decode') {
          const id = requireString(args.id, 'id')
          const entry = await decodeClipboardEntry(env, id)
          const limit = optionalInteger(args.limit, 20000, 'limit', 200000)
          return { action, id, length: entry.length, truncated: entry.length > limit, text: entry.slice(0, limit) }
        }
        if (action === 'set') {
          const text = requireString(args.text, 'text')
          if (service.config.dryRun) return { dryRun: true, would: { action, length: text.length } }
          const result = await writeClipboard(text, env, undefined, args.primary === true)
          if (!result.ok) fail(Code.INPUT_FAILED, dependencyMessage('wl-copy') + ' wl-copy said: ' + (result.stderr.trim() || String(result.code)))
          return { action: 'set', length: text.length }
        }
        if (action === 'paste') {
          const text = requireString(args.text, 'text')
          if (service.config.dryRun) return { dryRun: true, would: { action, length: text.length } }
          const result = await typeText(service, text, { window: args.window, method: args.method ?? 'auto' }, { signal: exec.signal })
          if (result.ok !== true) fail(Code.INPUT_FAILED, result.error ?? 'Paste failed.')
          return { action: 'paste', typed: result.typed ?? text.length, method: result.method ?? 'clipboard' }
        }
        fail(Code.INVALID_ARGUMENT, 'Unsupported action "' + action + '".')
      })
    },
  }
}
