/**
 * The wordlist expansion and the verdict: the two pure halves of a run.
 * A wrong expansion sends the wrong credential and a wrong verdict calls every
 * attempt a hit, so both are tested without a socket.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPairs, coerceList, encodeValue, expandBraces, expandList, expandTemplate, pendingPlaceholders, readWords } from '../lib/browser/wordlist.js'
import { buildRules, hasVerdict, judgeResponse, maskSecret, parseStatusMatcher, runBrute, statusMatches } from '../lib/browser/brute.js'
import { CookieJar, decodeContent, defaultPath, digestBody, normalizeHeaders, parseSetCookie } from '../lib/browser/http.js'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'

test('brace expansion covers alternation, ranges and nesting', () => {
  assert.deepEqual(expandBraces('{a,b}'), ['a', 'b'])
  assert.deepEqual(expandBraces('p{1..3}'), ['p1', 'p2', 'p3'])
  assert.deepEqual(expandBraces('{01..03}'), ['01', '02', '03'])
  assert.deepEqual(expandBraces('{a,b}{1..2}'), ['a1', 'a2', 'b1', 'b2'])
  assert.deepEqual(expandBraces('{3..1}'), ['3', '2', '1'])
  // An unbalanced brace is a literal, because a password really contains one.
  assert.deepEqual(expandBraces('open{'), ['open{'])
  assert.deepEqual(expandBraces('plain'), ['plain'])
})

test('template substitution encodes for the position', () => {
  assert.equal(expandTemplate('/login?u=${username}&p=${password}', { username: 'a b', password: 'p&q' }, 'url'), '/login?u=a%20b&p=p%26q')
  assert.equal(expandTemplate('u=${username}&p=${password}', { username: 'a b', password: 'p&q' }, 'form'), 'u=a+b&p=p%26q')
  assert.equal(expandTemplate('{{username}}:{{password}}', { username: 'x', password: 'y' }, 'none'), 'x:y')
  assert.deepEqual(pendingPlaceholders('a=${x} b=${y}'), ['x', 'y'])
  assert.equal(encodeValue('a/b', 'url'), 'a%2Fb')
})

test('lists come from inline text, an array and a file', () => {
  assert.deepEqual(coerceList('a,b', 'users'), ['a', 'b'])
  assert.deepEqual(coerceList('a\nb\n', 'users'), ['a', 'b'])
  assert.deepEqual(coerceList(['a', 'b'], 'users'), ['a', 'b'])
  assert.deepEqual(coerceList('single', 'users'), ['single'])
  assert.deepEqual(coerceList('pw,with,commas', 'users'), ['pw', 'with', 'commas'])
  assert.deepEqual(expandList({ value: 'p{1..2}', name: 'users' }), ['p1', 'p2'])
  const dir = mkdtempSync(join(tmpdir(), 'dsh-wordlist-'))
  try {
    const file = join(dir, 'list.txt')
    writeFileSync(file, '# comment\nadmin\n\nroot\n')
    assert.deepEqual(readWords(file), ['admin', 'root'])
    assert.deepEqual(coerceList('@' + file, 'users'), ['admin', 'root'])
    assert.throws(() => readWords(join(dir, 'missing.txt')), /does not exist/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pair building covers cartesian, zip and spray, and refuses an oversized product', () => {
  assert.deepEqual(buildPairs({ users: ['u1', 'u2'], passwords: ['p1', 'p2'] }).map((pair) => pair.username + ':' + pair.password), ['u1:p1', 'u1:p2', 'u2:p1', 'u2:p2'])
  assert.deepEqual(buildPairs({ users: ['u1', 'u2'], passwords: ['p1', 'p2'], combine: 'zip' }).map((pair) => pair.username + ':' + pair.password), ['u1:p1', 'u2:p2'])
  // A zip list shorter than the other repeats its last entry, not an empty one.
  assert.deepEqual(buildPairs({ users: ['u1', 'u2', 'u3'], passwords: ['p1'], combine: 'zip' }).map((pair) => pair.username + ':' + pair.password), ['u1:p1', 'u2:p1', 'u3:p1'])
  assert.equal(buildPairs({ users: ['u'], passwords: ['p'], max: 10 }).length, 1)
  assert.throws(() => buildPairs({ users: ['1', '2'], passwords: ['1', '2', '3'], max: 4 }), /past the limit/)
  assert.throws(() => buildPairs({ users: [], passwords: [], max: 10 }), /at least one/)
  // No users is a password spray against one empty user, which is how a
  // single-field token is brute-forced.
  assert.deepEqual(buildPairs({ users: [], passwords: ['p1', 'p2'] }).map((pair) => pair.username + ':' + pair.password), [':p1', ':p2'])
})

test('status matchers read an exact code, a class and a range', () => {
  assert.ok(statusMatches(parseStatusMatcher('302'), 302))
  assert.ok(!statusMatches(parseStatusMatcher('302'), 200))
  assert.ok(statusMatches(parseStatusMatcher('2xx'), 204))
  assert.ok(statusMatches(parseStatusMatcher('200,302'), 302))
  assert.ok(statusMatches(parseStatusMatcher('200-299'), 250))
  assert.ok(!statusMatches(parseStatusMatcher('200-299'), 302))
  assert.equal(parseStatusMatcher(''), null)
  assert.throws(() => parseStatusMatcher('abc'), /Unreadable status matcher/)
})

test('the verdict needs a rule and reports which rule fired', () => {
  const rules = buildRules({ successStatus: '302' })
  const response = { status: 302, bytes: 10, text: '', headers: { location: '/cgi-bin/luci/admin' }, setCookies: ['sysauth=abc; path=/'] }
  const verdict = judgeResponse(response, rules, null)
  assert.equal(verdict.hit, true)
  assert.deepEqual(verdict.matched, ['status 302'])

  const cookieRules = buildRules({ successCookie: 'sysauth' })
  assert.equal(judgeResponse(response, cookieRules, null).hit, true)
  assert.equal(judgeResponse({ ...response, status: 200, setCookies: [] }, cookieRules, null).hit, false)

  const locationRules = buildRules({ successLocation: '/admin' })
  assert.equal(judgeResponse(response, locationRules, null).hit, true)

  const regexRules = buildRules({ successRegex: 'Dashboard' })
  assert.equal(judgeResponse({ ...response, status: 200, text: 'Welcome to the Dashboard' }, regexRules, null).hit, true)
  assert.equal(judgeResponse({ ...response, status: 200, text: 'Wrong password' }, regexRules, null).hit, false)
})

test('a length verdict is skipped without a baseline instead of answering a hit', () => {
  const rules = buildRules({ successLengthDelta: 100 })
  const skipped = judgeResponse({ status: 200, bytes: 6112, text: '', headers: {} }, rules, null)
  assert.equal(skipped.hit, false)
  assert.match(skipped.skipped[0], /baseline/)
  const fired = judgeResponse({ status: 200, bytes: 444, text: '', headers: {} }, rules, { bytes: 6112 })
  assert.equal(fired.hit, true)
  assert.match(fired.matched[0], /body length -5668/)
})

test('a lockout is a stop, not a miss and not a hit', () => {
  const rules = buildRules({ successStatus: '302', lockoutRegex: '超过.{0,8}次|too many attempts' })
  const locked = judgeResponse({ status: 200, bytes: 6505, text: '密码错误超过3次，请等待一分钟后再试', headers: {} }, rules, null)
  assert.equal(locked.hit, false)
  assert.equal(locked.locked, true)
  const normal = judgeResponse({ status: 200, bytes: 6112, text: 'login_password', headers: {} }, rules, null)
  assert.equal(normal.locked, false)
  // A lockout status is the same answer as a lockout body.
  const byStatus = buildRules({ lockoutStatus: '429' })
  assert.equal(judgeResponse({ status: 429, bytes: 10, text: '', headers: {} }, byStatus, null).locked, true)
  // A run with only a lockout rule is still a run: stopping is the verdict.
  assert.equal(hasVerdict(buildRules({ lockoutRegex: 'locked' })), true)
})

test('a lockout stops the run instead of grinding the rest of the list', async () => {
  const { createServer } = await import('node:http')
  const seen = []
  const server = createServer((request, response) => {
    seen.push(1)
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('密码错误超过3次，请等待一分钟后再试')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const result = await runBrute({
      url: base + '/',
      method: 'POST',
      body: 'u=${username}&p=${password}',
      users: ['useradmin'],
      passwords: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
      timeoutMs: 4000,
      lockoutRegex: '超过.{0,8}次',
      limit: 10,
    })
    // The first answer is the lockout, so exactly one request is made.
    assert.equal(seen.length, 1)
    assert.equal(result.stopped, 'lockout')
    assert.equal(result.successes, 0)
    assert.equal(result.locked.status, 200)
    assert.equal(result.results[0].locked, true)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('a rule that cannot fire is refused before a run starts', () => {
  assert.throws(() => buildRules({ successRegex: '(' }), /not a regular expression/)
})

test('a missed password is masked and a hit is shown', () => {
  assert.equal(maskSecret('admin123'), '********(8)')
  assert.equal(maskSecret(''), '')
})

test('Set-Cookie is parsed with its domain, path, flags and expiry', () => {
  const url = new URL('http://192.168.1.1/cgi-bin/luci')
  const cookie = parseSetCookie('sysauth=deadbeef; path=/; HttpOnly; SameSite=Lax', url)
  assert.equal(cookie.name, 'sysauth')
  assert.equal(cookie.value, 'deadbeef')
  assert.equal(cookie.domain, '192.168.1.1')
  assert.equal(cookie.path, '/')
  assert.equal(cookie.httpOnly, true)
  assert.equal(cookie.matches(url), true)
  const maxAge = parseSetCookie('sid=1; Max-Age=60', url)
  assert.ok(maxAge.expiresAt > Date.now())
  const expired = parseSetCookie('sid=1; Max-Age=0', url)
  assert.equal(expired.expired, true)
  // A domain that does not cover the host that set it is refused.
  assert.equal(parseSetCookie('sid=1; Domain=example.com', url), null)
  assert.equal(defaultPath('/cgi-bin/luci'), '/cgi-bin')
  assert.equal(defaultPath('/a/'), '/a')
  assert.equal(defaultPath('/'), '/')
})

test('a jar sends only what matches the URL and ignores an expired cookie', () => {
  const jar = new CookieJar()
  jar.store('http://192.168.1.1/cgi-bin/luci', ['sysauth=abc; path=/; HttpOnly'])
  assert.equal(jar.header(new URL('http://192.168.1.1/cgi-bin/luci/admin/status')), 'sysauth=abc')
  assert.equal(jar.header(new URL('https://other.host/')), '')
  jar.store('http://192.168.1.1/', ['dead=1; Max-Age=0'])
  assert.equal(jar.header(new URL('http://192.168.1.1/')), 'sysauth=abc')
  // A secure cookie is never sent over http.
  jar.store('https://192.168.1.1/', ['tls=1; path=/; Secure'])
  assert.equal(jar.header(new URL('http://192.168.1.1/')), 'sysauth=abc')
  assert.equal(jar.header(new URL('https://192.168.1.1/')), 'sysauth=abc; tls=1')
  const copy = jar.clone()
  copy.store('http://192.168.1.1/', ['extra=1; path=/'])
  assert.equal(jar.header(new URL('http://192.168.1.1/')), 'sysauth=abc')
  assert.equal(copy.header(new URL('http://192.168.1.1/')), 'sysauth=abc; extra=1')
  const loaded = new CookieJar().load(jar.list())
  assert.equal(loaded.header(new URL('http://192.168.1.1/')), 'sysauth=abc')
})

test('headers accept a line list, an object and repeated names', () => {
  assert.deepEqual(normalizeHeaders('A: 1\nB: 2'), { A: '1', B: '2' })
  assert.deepEqual(normalizeHeaders({ 'Content-Type': 'text/plain' }), { 'Content-Type': 'text/plain' })
  // A second spelling of the same name is the same header, whatever its case.
  const merged = normalizeHeaders('Cookie: a=1\ncookie: b=2')
  assert.equal(Object.keys(merged).length, 1)
  assert.deepEqual(merged.Cookie, ['a=1', 'b=2'])
})

test('a body is undecoded only when it says so, and its digest is stable', () => {
  const text = Buffer.from('<!DOCTYPE html><html>ok</html>')
  const compressed = gzipSync(text)
  assert.deepEqual(decodeContent(compressed, 'gzip'), text)
  assert.deepEqual(decodeContent(text, ''), text)
  assert.equal(digestBody(text), digestBody(Buffer.from(text)))
  assert.notEqual(digestBody(text), digestBody(gzipSync(text)))
})
