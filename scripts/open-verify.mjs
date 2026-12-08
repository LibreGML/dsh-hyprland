#!/usr/bin/env node
/**
 * Handing a target to the desktop's default application.
 *
 * A refusal is the important half: `javascript:` and `file:` are the schemes that
 * must never reach `xdg-open`, and a path that does not exist must never be
 * handed over as if it did. The launch check uses a directory, which opens a file
 * manager on any desktop and changes nothing.
 *
 * Usage: node scripts/open-verify.mjs
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyTarget, openTarget } from '../lib/core/open.js'
import { hasProgram } from '../lib/core/dependency.js'
import { createExecTool } from '../lib/tools/exec.js'

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: ok === true, detail: String(detail ?? '').slice(0, 200) })
  console.log((ok === true ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + String(detail).slice(0, 180)))
}

async function refuses(name, body, wanted) {
  try {
    const value = await body()
    check(name, false, 'did not refuse: ' + JSON.stringify(value).slice(0, 120))
  } catch (error) {
    check(name, String(error?.code ?? error?.message ?? '').includes(wanted), String(error?.code ?? error?.message ?? ''))
  }
}

async function main() {
  if (!(await hasProgram('xdg-open'))) {
    console.log('skip: xdg-open is not installed')
    process.exit(0)
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-open-verify-'))
  const file = join(dir, 'note.txt')
  writeFileSync(file, 'probe')

  check('a file is classified as a path', classifyTarget(file).kind === 'path', classifyTarget(file).kind)
  check('a directory is classified as a path', classifyTarget(dir).kind === 'path', classifyTarget(dir).kind)
  check('a web URL is classified as a URL', classifyTarget('https://example.com').kind === 'url', classifyTarget('https://example.com').kind)
  check('mailto is allowed', classifyTarget('mailto:a@b.c').kind === 'url', classifyTarget('mailto:a@b.c').kind)
  check('javascript is refused', classifyTarget('javascript:alert(1)').kind === 'refused', classifyTarget('javascript:alert(1)').reason)
  check('file is refused', classifyTarget('file:///etc/passwd').kind === 'refused', classifyTarget('file:///etc/passwd').reason)
  check('data is refused', classifyTarget('data:text/html,x').kind === 'refused', classifyTarget('data:text/html,x').reason)
  check('a bare word is not a path', classifyTarget('someword').kind === 'unknown', classifyTarget('someword').reason)
  check('a windows path is not a scheme', classifyTarget('C:\\Windows').kind === 'unknown', classifyTarget('C:\\Windows').reason)

  await refuses('an open of javascript refuses', () => openTarget('javascript:alert(1)'), 'BLOCKED')
  await refuses('an open of a missing path refuses', () => openTarget('/nonexistent/dsh-probe'), 'INVALID_ARGUMENT')
  await refuses('an open of an unknown scheme refuses', () => openTarget('sharepoint:foo'), 'BLOCKED')

  const dry = await openTarget(dir, process.env, { dryRun: true })
  check('a dry run opens nothing', dry.opened === false && dry.dryRun === true, JSON.stringify(dry))

  const opened = await openTarget(dir)
  check('a directory really opens', opened.opened === true && opened.kind === 'path', JSON.stringify(opened).slice(0, 120))

  // The tool layer refuses the same targets, so a caller cannot reach xdg-open
  // through it with a scheme the classifier rejected.
  const tool = createExecTool({ service: { config: {}, env: process.env, async init() {} } })
  await refuses('the tool refuses javascript', () => tool.execute({ action: 'open', path: 'javascript:alert(1)' }, {}), 'BLOCKED')
  await refuses('the tool needs a path', () => tool.execute({ action: 'open' }, {}), 'INVALID_ARGUMENT')
  const viaTool = await tool.execute({ action: 'open', path: dir }, {})
  check('the tool opens a directory', viaTool.opened === true, JSON.stringify(viaTool).slice(0, 120))

  const failed = results.filter((entry) => entry.ok !== true)
  console.log('')
  console.log(results.length + ' checks, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed')
  if (failed.length > 0) for (const entry of failed) console.log('  failed: ' + entry.name + '  ' + entry.detail)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
