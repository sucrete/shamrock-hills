import { NextRequest, NextResponse } from 'next/server';

// Issues a Campaign Monitor external-session URL so a signed-in Studio user lands
// in Shamrock's CM sub-account without a separate CM login.
//
// Flow: the caller's Sanity token is verified against Sanity's project API, the
// caller must be an administrator or editor on this project, and only then is a
// CM session requested with this client's own least-privilege CM key.

// Single-client app: config is hardcoded, but still looked up by projectId so a
// request for any other project fails closed instead of being trusted.
const CLIENT = {
  projectId: '9b0xrh3w',
  cmClientId: '63bc59696cc6e8d6e5b4163cf63efa05',
  cmEmail: 'shamrockhills@teequest.com',
  apiKeyEnv: 'CM_API_KEY_SHAMROCK',
} as const;

// Fixed rule, deliberately not configurable.
const ALLOWED_ROLES = new Set(['administrator', 'editor']);

const OUTBOUND_TIMEOUT_MS = 8000;
const SANITY_API = 'https://api.sanity.io/v2021-06-07';
const CM_EXTERNAL_SESSION_URL = 'https://api.createsend.com/api/v3.3/externalsession.json';

interface SanityProjectMember {
  isCurrentUser?: boolean;
  roles?: { name?: string }[];
}

function json(body: unknown, status: number, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OUTBOUND_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: NextRequest) {
  const auth = request.headers.get('authorization');
  const token = auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : '';
  if (!token) {
    return json({ error: 'unauthorized' }, 401);
  }

  const projectId = request.nextUrl.searchParams.get('projectId');
  if (projectId !== CLIENT.projectId) {
    return json({ error: 'not_found' }, 404);
  }

  const apiKey = process.env[CLIENT.apiKeyEnv];
  const integratorId = process.env.CM_INTEGRATOR_ID;
  if (!apiKey || !integratorId) {
    console.error(`cm-session: ${CLIENT.apiKeyEnv} / CM_INTEGRATOR_ID are not configured.`);
    return json({ error: 'not_configured' }, 500);
  }

  // 1. Verify the caller against Sanity.
  let members: SanityProjectMember[];
  try {
    const sanityRes = await fetchWithTimeout(
      `${SANITY_API}/projects/${encodeURIComponent(CLIENT.projectId)}?includeMembers=true`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (sanityRes.status === 401) return json({ error: 'unauthorized' }, 401);
    if (sanityRes.status === 403) return json({ error: 'forbidden' }, 403);
    if (!sanityRes.ok) {
      console.error('cm-session: Sanity project lookup failed', sanityRes.status);
      return json({ error: 'upstream_unavailable' }, 503);
    }
    const project = (await sanityRes.json()) as { members?: SanityProjectMember[] };
    members = Array.isArray(project.members) ? project.members : [];
  } catch (err) {
    console.error('cm-session: Sanity project lookup errored', (err as Error).name);
    return json({ error: 'upstream_unavailable' }, 503);
  }

  const me = members.find((m) => m.isCurrentUser === true);
  const allowed = me?.roles?.some((r) => typeof r.name === 'string' && ALLOWED_ROLES.has(r.name)) ?? false;
  if (!allowed) {
    return json({ error: 'forbidden' }, 403);
  }

  // 2. Request a CM external session. Never surface CM's error body to the caller.
  try {
    const cmRes = await fetchWithTimeout(CM_EXTERNAL_SESSION_URL, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`${apiKey}:x`).toString('base64')}`,
      },
      body: JSON.stringify({
        Email: CLIENT.cmEmail,
        Chrome: 'All',
        Url: '/',
        IntegratorID: integratorId,
        ClientID: CLIENT.cmClientId,
      }),
    });
    if (!cmRes.ok) {
      console.error('cm-session: Campaign Monitor request failed', cmRes.status);
      return json({ error: 'bad_gateway' }, 502);
    }
    const cmBody = (await cmRes.json()) as { SessionUrl?: unknown };
    if (typeof cmBody.SessionUrl !== 'string' || !cmBody.SessionUrl.startsWith('https://')) {
      console.error('cm-session: Campaign Monitor response had no usable SessionUrl');
      return json({ error: 'bad_gateway' }, 502);
    }
    return json({ sessionUrl: cmBody.SessionUrl }, 200);
  } catch (err) {
    console.error('cm-session: Campaign Monitor request errored', (err as Error).name);
    return json({ error: 'bad_gateway' }, 502);
  }
}

// Explicit 405s so non-GET methods also carry Cache-Control: no-store
// (Next's built-in 405 would not).
function methodNotAllowed() {
  return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;
