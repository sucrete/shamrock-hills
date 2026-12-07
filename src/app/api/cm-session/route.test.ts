// Run: npm run test:cm-session
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import * as route from './route';

const PROJECT_ID = '9b0xrh3w';
const FAKE_KEY = 'fake-cm-key';
const FAKE_INTEGRATOR = 'fake-integrator';
const CM_SECRET_DETAIL = 'CM internal detail: invalid ClientID xyz';

type Call = { url: string; init: RequestInit };
let calls: Call[];
const realFetch = globalThis.fetch;
const realError = console.error;

function req(opts: { method?: string; auth?: string | null; projectId?: string | null } = {}) {
  const { method = 'GET', auth = 'Bearer good-token', projectId = PROJECT_ID } = opts;
  const url = new URL('http://localhost/api/cm-session');
  if (projectId !== null) url.searchParams.set('projectId', projectId);
  const headers = new Headers();
  if (auth !== null) headers.set('authorization', auth);
  return new NextRequest(url, { method, headers });
}

function sanityProject(roles: string[]) {
  return {
    id: PROJECT_ID,
    members: [
      { id: 'someone-else', isCurrentUser: false, roles: [{ name: 'administrator' }] },
      { id: 'me', isCurrentUser: true, roles: roles.map((name) => ({ name })) },
    ],
  };
}

type Responder = (call: Call) => Response | Promise<Response>;
function mockFetch(sanity: Responder, cm?: Responder) {
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    if (call.url.startsWith('https://api.sanity.io/')) return sanity(call);
    if (call.url.startsWith('https://api.createsend.com/') && cm) return cm(call);
    throw new Error(`unexpected fetch ${call.url}`);
  }) as typeof fetch;
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const cmOk: Responder = () => jsonRes({ SessionUrl: 'https://example.createsend.com/session/abc' });

async function call(handler: (r: NextRequest) => Promise<Response> | Response, r: NextRequest) {
  const res = await handler(r);
  assert.equal(res.headers.get('cache-control'), 'no-store', 'Cache-Control must be no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'no CORS headers');
  return res;
}

beforeEach(() => {
  calls = [];
  process.env.CM_API_KEY_SHAMROCK = FAKE_KEY;
  process.env.CM_INTEGRATOR_ID = FAKE_INTEGRATOR;
  console.error = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

test('missing Authorization -> 401, no outbound calls', async () => {
  mockFetch(() => jsonRes(sanityProject(['administrator'])), cmOk);
  const res = await call(route.GET, req({ auth: null }));
  assert.equal(res.status, 401);
  assert.equal(calls.length, 0);
});

for (const auth of ['good-token', 'Basic abc', 'Bearer ', 'bearer good-token', 'Bearer    ']) {
  test(`malformed Authorization ${JSON.stringify(auth)} -> 401, no outbound calls`, async () => {
    mockFetch(() => jsonRes(sanityProject(['administrator'])), cmOk);
    const res = await call(route.GET, req({ auth }));
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  });
}

for (const projectId of ['other-project', '', null]) {
  test(`unknown projectId ${JSON.stringify(projectId)} -> 404 before any outbound call`, async () => {
    mockFetch(() => jsonRes(sanityProject(['administrator'])), cmOk);
    const res = await call(route.GET, req({ projectId }));
    assert.equal(res.status, 404);
    assert.equal(calls.length, 0);
  });
}

test('Sanity 401 -> 401, CM never called', async () => {
  mockFetch(() => jsonRes({ error: 'Unauthorized' }, 401), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 401);
  assert.equal(calls.length, 1);
});

test('Sanity 403 -> 403, CM never called', async () => {
  mockFetch(() => jsonRes({ error: 'Forbidden' }, 403), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 403);
  assert.equal(calls.length, 1);
});

test('Sanity network error -> 503', async () => {
  mockFetch(() => Promise.reject(new TypeError('fetch failed')), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 503);
  assert.equal(calls.length, 1);
});

test('Sanity timeout (abort) -> 503', async () => {
  mockFetch(() => Promise.reject(new DOMException('aborted', 'AbortError')), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 503);
});

test('Sanity request carries the bearer token, an abort signal, and hits the right URL', async () => {
  mockFetch(() => jsonRes(sanityProject(['editor'])), cmOk);
  await call(route.GET, req());
  const s = calls[0];
  assert.equal(s.url, `https://api.sanity.io/v2021-06-07/projects/${PROJECT_ID}?includeMembers=true`);
  assert.equal(new Headers(s.init.headers).get('authorization'), 'Bearer good-token');
  assert.ok(s.init.signal instanceof AbortSignal);
});

for (const roles of [['viewer'], ['contributor'], [], ['developer', 'viewer']]) {
  test(`disallowed role ${JSON.stringify(roles)} -> 403, CM never called`, async () => {
    mockFetch(() => jsonRes(sanityProject(roles)), cmOk);
    const res = await call(route.GET, req());
    assert.equal(res.status, 403);
    assert.equal(calls.length, 1);
  });
}

test('no member flagged isCurrentUser (even if others are admins) -> 403', async () => {
  mockFetch(
    () => jsonRes({ members: [{ isCurrentUser: false, roles: [{ name: 'administrator' }] }] }),
    cmOk,
  );
  const res = await call(route.GET, req());
  assert.equal(res.status, 403);
  assert.equal(calls.length, 1);
});

test('CM failure -> generic 502 with no leaked detail', async () => {
  mockFetch(
    () => jsonRes(sanityProject(['administrator'])),
    () => jsonRes({ Code: 50, Message: CM_SECRET_DETAIL }, 400),
  );
  const res = await call(route.GET, req());
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.ok(!text.includes(CM_SECRET_DETAIL));
  assert.ok(!text.includes('50'));
  assert.ok(!text.includes(FAKE_KEY));
});

test('CM network error -> 502', async () => {
  mockFetch(
    () => jsonRes(sanityProject(['administrator'])),
    () => Promise.reject(new TypeError('fetch failed')),
  );
  const res = await call(route.GET, req());
  assert.equal(res.status, 502);
});

test('CM 200 without SessionUrl -> 502', async () => {
  mockFetch(() => jsonRes(sanityProject(['administrator'])), () => jsonRes({ Message: CM_SECRET_DETAIL }));
  const res = await call(route.GET, req());
  assert.equal(res.status, 502);
  assert.ok(!(await res.text()).includes(CM_SECRET_DETAIL));
});

test('missing CM env config -> 500, no outbound calls', async () => {
  delete process.env.CM_API_KEY_SHAMROCK;
  mockFetch(() => jsonRes(sanityProject(['administrator'])), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 500);
  assert.equal(calls.length, 0);
});

for (const role of ['administrator', 'editor']) {
  test(`success for ${role} -> 200 {sessionUrl}, correct CM request`, async () => {
    mockFetch(() => jsonRes(sanityProject([role])), cmOk);
    const res = await call(route.GET, req());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { sessionUrl: 'https://example.createsend.com/session/abc' });

    assert.equal(calls.length, 2);
    const cm = calls[1];
    assert.equal(cm.url, 'https://api.createsend.com/api/v3.3/externalsession.json');
    assert.equal(cm.init.method, 'PUT');
    assert.ok(cm.init.signal instanceof AbortSignal);
    const headers = new Headers(cm.init.headers);
    assert.equal(headers.get('authorization'), `Basic ${Buffer.from(`${FAKE_KEY}:x`).toString('base64')}`);
    assert.deepEqual(JSON.parse(String(cm.init.body)), {
      Email: 'shamrockhills@teequest.com',
      Chrome: 'All',
      Url: '/',
      IntegratorID: FAKE_INTEGRATOR,
      ClientID: '63bc59696cc6e8d6e5b4163cf63efa05',
    });
  });
}

test('user with multiple roles including editor -> 200', async () => {
  mockFetch(() => jsonRes(sanityProject(['viewer', 'editor'])), cmOk);
  const res = await call(route.GET, req());
  assert.equal(res.status, 200);
});

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
  test(`${method} -> 405 with Allow: GET, no outbound calls`, async () => {
    mockFetch(() => jsonRes(sanityProject(['administrator'])), cmOk);
    const res = await call(route[method], req({ method }));
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET');
    assert.equal(calls.length, 0);
  });
}
