#!/usr/bin/env node
/**
 * Record what the test suite actually does, as data the docs can quote.
 *
 * A unit-test count cannot be derived from the source: the files declare 563
 * `test(` calls while a run reports 567, because four are generated in a loop
 * and a static count cannot see them. So the only honest source is a run.
 *
 * This writes docs/tests.json, which scripts/gen-docs.mjs reads for the number
 * its tables quote. Without it those tables say "all unit tests" instead of a
 * number that would be wrong — a page is allowed to be vague, never incorrect.
 *
 * Usage: node scripts/gen-tests.mjs [--check]
 *   --check  run the suite, compare with docs/tests.json, exit 1 on drift
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')
const TARGET = join(ROOT, 'docs/tests.json')

/** The node:test summary line shape: `ℹ tests 571`. */
const SUMMARY = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm

/**
 * Run the unit suite and read its counts from the reporter.
 *
 * `npm test` is the command a maintainer runs, so it is the command whose
 * number the docs quote; `--test-force-exit` keeps a leaked handle in one test
 * from hanging the run here.
 */
function measure() {
  const run = spawnSync(
    process.execPath,
    ['--test', '--test-force-exit', 'test/*.test.mjs', 'test/fuzz/*.test.mjs', 'test/facts/*.test.mjs'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: true },
  )
  const output = String(run.stdout ?? '') + String(run.stderr ?? '')
  const counts = {}
  for (const match of output.matchAll(SUMMARY)) counts[match[1]] = Number(match[2])
  if (typeof counts.tests !== 'number') {
    console.error('gen-tests: the suite printed no summary; is `npm test` broken?')
    console.error(output.split('\n').slice(-20).join('\n'))
    process.exit(1)
  }
  const failures = counts.fail ?? 0
  return {
    // A measured run is the only source of this number, so the file says which
    // command produced it and what a reader can do to reproduce it.
    measuredBy: 'npm test',
    command: 'node --test test/*.test.mjs test/fuzz/*.test.mjs test/facts/*.test.mjs',
    counts: {
      tests: counts.tests,
      pass: counts.pass ?? 0,
      fail: failures,
      skipped: counts.skipped ?? 0,
    },
    ok: failures === 0,
  }
}

const measured = measure()
const text = JSON.stringify(measured, null, 2) + '\n'

if (CHECK) {
  let current = null
  try {
    current = readFileSync(TARGET, 'utf8')
  } catch {
    current = null
  }
  if (current !== text) {
    console.error('docs drift: docs/tests.json is not what the suite reports; run node scripts/gen-tests.mjs')
    process.exit(1)
  }
  console.log('docs/tests.json is in step with the suite: ' + measured.counts.tests + ' tests, ' + measured.counts.pass + ' passed')
  process.exit(measured.ok ? 0 : 1)
}

writeFileSync(TARGET, text)
console.log(
  'wrote docs/tests.json: ' +
    measured.counts.tests +
    ' tests, ' +
    measured.counts.pass +
    ' passed, ' +
    measured.counts.skipped +
    ' skipped, ' +
    measured.counts.fail +
    ' failed',
)
// A red suite still writes the file: the number is what ran, and a maintainer
// who regenerates the docs after a failure needs the real count, not a stale one.
process.exit(measured.ok ? 0 : 1)
