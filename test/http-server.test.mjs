/**
 * The request engine and a run, against a real socket on loopback.
 *
 * The unit tests cover the pure halves; this covers the two things only a
 * socket can prove: that a POST carries a Content-Length (a CGI gateway
 * answered 500 without one), and that a 302 with a session cookie is judged a
 * hit while a 200 that re-renders the form is judged a miss.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { CookieJar, sendRequest } from '../lib/browser/http.js'
import { runBrute } from '../lib/browser/brute.js'

/** Run a handler on a loopback port and hand its URL to the body. */
async function withServer(handler, body) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    return await body(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

/** Read a request body, so a handler can answer on it. */
function readBody(request) {
  return new Promise((resolve) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

const LOGIN = '<html><body><form id="login_form"><input id="login_password" name="psd"></form></body></html>'

test('a POST carries a Content-Length and the body arrives whole', async () => {
  const seen = {}
  await withServer(
    async (request, response) => {
      seen.length = request.headers['content-length'] ?? null
      seen.encoding = request.headers['transfer-encoding'] ?? null
      seen.body = await readBody(request)
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(LOGIN)
    },
    async (base) => {
      const reply = await sendRequest({ url: base + '/cgi-bin/luci', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=useradmin&psd=pw' })
      assert.equal(reply.status, 200)
      assert.equal(seen.body, 'username=useradmin&psd=pw')
      // The gateway answered 500 in Lua arithmetic when this header was absent.
      assert.equal(seen.length, String(Buffer.byteLength('username=useradmin&psd=pw')))
      assert.equal(seen.encoding, null)
    },
  )
})

test('a caller who names a Content-Length keeps it', async () => {
  let seen = null
  await withServer(
    async (request, response) => {
      seen = request.headers['content-length'] ?? null
      await readBody(request)
      response.writeHead(200)
      response.end('ok')
    },
    async (base) => {
      await sendRequest({ url: base, method: 'POST', headers: { 'Content-Length': '5' }, body: '12345' })
      assert.equal(seen, '5')
    },
  )
})

test('a 302 with a session cookie is a hit, a 200 with the form is a miss', async () => {
  await withServer(
    async (request, response) => {
      const body = await readBody(request)
      if (body.includes('psd=right')) {
        response.writeHead(302, { Location: '/cgi-bin/luci/admin/status', 'Set-Cookie': 'sysauth=deadbeef; path=/; HttpOnly' })
        response.end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(LOGIN)
    },
    async (base) => {
      const result = await runBrute({
        url: base + '/cgi-bin/luci',
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'username=${username}&psd=${password}',
        users: ['useradmin'],
        passwords: ['wrong1', 'wrong2', 'right', 'after'],
        encoding: 'form',
        concurrency: 1,
        timeoutMs: 4000,
        stopOnHit: true,
        failureRegex: 'login_password',
        successStatus: '302',
        successCookie: 'sysauth',
        limit: 10,
      })
      assert.equal(result.attempts, 4)
      // The run stops at the third attempt, so the fourth is never sent.
      assert.equal(result.attempted, 3)
      assert.equal(result.successes, 1)
      assert.equal(result.stopped, 'hit')
      assert.equal(result.hits[0].password, 'right')
      assert.equal(result.hits[0].status, 302)
      assert.match(result.hits[0].matched.join(','), /status 302/)
      assert.match(result.hits[0].matched.join(','), /cookie sysauth/)
      // A missed password is masked in the row, a hit is shown.
      assert.match(result.results[0].password, /^\*+\(6\)$/)
      assert.equal(result.results[2].password, 'right')
    },
  )
})

test('a session cookie is kept and sent by the next request', async () => {
  const jar = new CookieJar()
  await withServer(
    async (request, response) => {
      if (request.url === '/login') {
        await readBody(request)
        response.writeHead(302, { Location: '/admin', 'Set-Cookie': 'sysauth=abc; path=/' })
        response.end()
        return
      }
      const cookie = request.headers.cookie ?? ''
      if (cookie.includes('sysauth=abc')) {
        response.writeHead(200)
        response.end('Dashboard')
        return
      }
      response.writeHead(302, { Location: '/login' })
      response.end()
    },
    async (base) => {
      const login = await sendRequest({ url: base + '/login', method: 'POST', body: 'username=a&psd=b', cookieJar: jar })
      assert.equal(login.status, 302)
      assert.equal(jar.header(new URL(base + '/admin')), 'sysauth=abc')
      const admin = await sendRequest({ url: base + '/admin', cookieJar: jar })
      assert.equal(admin.status, 200)
      assert.equal(admin.text, 'Dashboard')
    },
  )
})

test('redirects are not followed unless asked, and a follow records the hop', async () => {
  await withServer(
    (request, response) => {
      if (request.url === '/from') {
        response.writeHead(302, { Location: '/to' })
        response.end()
        return
      }
      response.writeHead(200)
      response.end('arrived')
    },
    async (base) => {
      const manual = await sendRequest({ url: base + '/from' })
      assert.equal(manual.status, 302)
      assert.equal(manual.hops.length, 0)
      const followed = await sendRequest({ url: base + '/from', redirect: 'follow' })
      assert.equal(followed.status, 200)
      assert.equal(followed.text, 'arrived')
      assert.equal(followed.hops.length, 1)
      assert.equal(followed.hops[0].status, 302)
      assert.equal(followed.finalUrl, base + '/to')
    },
  )
})

test('the rate ceiling caps the run even when more workers are asked for', async () => {
  let requests = 0
  await withServer(
    async (request, response) => {
      requests += 1
      await readBody(request)
      response.writeHead(200)
      response.end(LOGIN)
    },
    async (base) => {
      const started = Date.now()
      const result = await runBrute({
        url: base + '/',
        method: 'POST',
        body: 'u=${username}&p=${password}',
        users: ['a'],
        passwords: ['1', '2', '3'],
        concurrency: 8,
        rate: 4,
        timeoutMs: 4000,
        failureRegex: 'login_password',
        limit: 0,
      })
      const elapsed = Date.now() - started
      assert.equal(requests, 3)
      assert.equal(result.errors, 0)
      // Three attempts at four per second cannot finish faster than ~500ms.
      assert.ok(elapsed >= 400, 'the run should be paced, elapsed=' + elapsed)
      assert.equal(result.concurrency, 4)
    },
  )
})

test('a length delta is measured against a baseline', async () => {
  await withServer(
    async (request, response) => {
      const body = await readBody(request)
      if (body.includes('psd=right')) {
        response.writeHead(200)
        response.end('ok')
        return
      }
      response.writeHead(200)
      response.end(LOGIN)
    },
    async (base) => {
      const result = await runBrute({
        url: base + '/',
        method: 'POST',
        body: 'username=${username}&psd=${password}',
        users: ['useradmin'],
        passwords: ['wrong', 'right'],
        encoding: 'form',
        timeoutMs: 4000,
        successLengthDelta: 50,
        baseline: { username: 'useradmin', password: 'baseline-no' },
      })
      assert.equal(result.baseline.bytes, Buffer.byteLength(LOGIN))
      assert.equal(result.successes, 1)
      assert.equal(result.hits[0].password, 'right')
    },
  )
})

test('a refused connection is reported as an error, not a hit', async () => {
  const result = await runBrute({
    url: 'http://127.0.0.1:1/cgi-bin/luci',
    method: 'POST',
    body: 'u=${username}&p=${password}',
    users: ['a'],
    passwords: ['1'],
    timeoutMs: 2000,
    failureRegex: 'login_password',
    limit: 4,
  })
  assert.equal(result.successes, 0)
  assert.equal(result.errors, 1)
  assert.equal(result.results[0].hit, false)
  assert.match(result.results[0].error, /BROWSER_UNAVAILABLE|Connection refused/)
})
