import { useCallback, useEffect, useState } from 'react';
import { Box, Button, Card, Container, Flex, Heading, Spinner, Stack, Text } from '@sanity/ui';
import { useClient, useProjectId, type Tool } from 'sanity';
import { EnvelopeIcon } from '../icons/icons';

// Opens this client's Campaign Monitor sub-account from the Studio. The Studio's
// Sanity token (available because auth.loginMethod is 'token') is sent to our own
// same-origin /api/cm-session route, which verifies the user's role and returns a
// single-use CM session URL.
//
// Most browsers show CM in an iframe. Safari (and every iOS browser, which all run
// on WebKit) blocks the cross-site cookie CM sets inside the frame to log the user
// in, leaving a blank frame — so there we open CM in a new tab instead, where its
// cookies are first-party. Each open fetches its own fresh, role-checked session.

type Failure = 'unauthorized' | 'forbidden' | 'error';

type State =
  | { status: 'loading' }
  | { status: 'ready'; sessionUrl: string }
  | { status: 'launch' }
  | { status: 'opening' }
  | { status: 'opened' }
  | { status: 'popup-blocked' }
  | { status: Failure };

// WebKit browsers block third-party cookies in iframes by default.
function blocksCrossSiteFrameCookies(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isDesktopSafari = /^((?!chrome|chromium|crios|fxios|edg|opr|android).)*safari/i.test(ua);
  return isIOS || isDesktopSafari;
}

async function requestSession(
  token: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<{ ok: true; sessionUrl: string } | { ok: false; failure: Failure }> {
  const res = await fetch(`/api/cm-session?projectId=${encodeURIComponent(projectId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (res.status === 401) return { ok: false, failure: 'unauthorized' };
  if (res.status === 403) return { ok: false, failure: 'forbidden' };
  if (!res.ok) return { ok: false, failure: 'error' };
  const body = (await res.json().catch(() => null)) as { sessionUrl?: string } | null;
  if (!body?.sessionUrl) return { ok: false, failure: 'error' };
  return { ok: true, sessionUrl: body.sessionUrl };
}

const Message = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <Flex align="center" justify="center" height="fill" padding={4}>
    <Container width={1}>
      <Card padding={5} radius={3} shadow={1}>
        <Stack space={4}>
          <Heading size={2}>{title}</Heading>
          {children}
        </Stack>
      </Card>
    </Container>
  </Flex>
);

const EmailMarketing = () => {
  const client = useClient({ apiVersion: '2025-01-01' });
  const projectId = useProjectId();
  const [useNewTab] = useState(blocksCrossSiteFrameCookies);
  const [state, setState] = useState<State>(() => (useNewTab ? { status: 'launch' } : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);

  // Iframe mode: fetch a session as soon as the tool opens.
  useEffect(() => {
    if (useNewTab) return;

    const token = client.config().token;
    if (!token) {
      // No token means the session isn't token-based; never fall back to anything else.
      setState({ status: 'unauthorized' });
      return;
    }

    const controller = new AbortController();
    setState({ status: 'loading' });

    requestSession(token, projectId, controller.signal)
      .then((result) =>
        setState(result.ok ? { status: 'ready', sessionUrl: result.sessionUrl } : { status: result.failure }),
      )
      .catch((err: Error) => {
        if (err.name !== 'AbortError') setState({ status: 'error' });
      });

    return () => controller.abort();
  }, [client, projectId, attempt, useNewTab]);

  // New-tab mode: must be called directly from a click so Safari allows the tab.
  const openInNewTab = useCallback(async () => {
    const token = client.config().token;
    if (!token) {
      setState({ status: 'unauthorized' });
      return;
    }

    // Open the tab synchronously within the click, then point it at CM once the
    // session URL arrives. (window.open after an await would be popup-blocked.)
    const win = window.open('', '_blank');
    if (!win) {
      setState({ status: 'popup-blocked' });
      return;
    }
    try {
      win.document.title = 'Opening Campaign Monitor…';
      win.document.body.style.font = '16px -apple-system, system-ui, sans-serif';
      win.document.body.style.padding = '2rem';
      win.document.body.textContent = 'Opening Campaign Monitor…';
    } catch {
      // Cosmetic only.
    }
    win.opener = null;

    setState({ status: 'opening' });
    try {
      const result = await requestSession(token, projectId);
      if (result.ok) {
        win.location.replace(result.sessionUrl);
        setState({ status: 'opened' });
      } else {
        win.close();
        setState({ status: result.failure });
      }
    } catch {
      win.close();
      setState({ status: 'error' });
    }
  }, [client, projectId]);

  const retry = useCallback(() => {
    if (useNewTab) setState({ status: 'launch' });
    else setAttempt((n) => n + 1);
  }, [useNewTab]);

  switch (state.status) {
    case 'loading':
      return (
        <Flex align="center" justify="center" height="fill" direction="column" gap={3}>
          <Spinner muted />
          <Text muted size={1}>
            Opening Campaign Monitor…
          </Text>
        </Flex>
      );
    case 'launch':
    case 'opening':
      return (
        <Message title="Email Marketing">
          <Text muted>
            Campaign Monitor opens in a new tab in this browser. You&apos;ll be signed in automatically.
          </Text>
          <Box>
            <Button
              text={state.status === 'opening' ? 'Opening…' : 'Open Campaign Monitor'}
              tone="primary"
              disabled={state.status === 'opening'}
              onClick={openInNewTab}
            />
          </Box>
        </Message>
      );
    case 'opened':
      return (
        <Message title="Campaign Monitor is open">
          <Text muted>Campaign Monitor opened in a new tab. Closed it by mistake? Open it again below.</Text>
          <Box>
            <Button text="Open Campaign Monitor again" mode="ghost" onClick={openInNewTab} />
          </Box>
        </Message>
      );
    case 'popup-blocked':
      return (
        <Message title="New tab was blocked">
          <Text muted>Your browser blocked the new tab. Allow pop-ups for this site, then try again.</Text>
          <Box>
            <Button text="Try again" tone="primary" onClick={openInNewTab} />
          </Box>
        </Message>
      );
    case 'unauthorized':
      return (
        <Message title="Please sign in again">
          <Text muted>Your Studio session couldn&apos;t be verified. Log out and back in, then reopen this tab.</Text>
        </Message>
      );
    case 'forbidden':
      return (
        <Message title="No permission">
          <Text muted>
            Your account doesn&apos;t have permission to use Email Marketing. Ask an administrator for editor or
            administrator access.
          </Text>
        </Message>
      );
    case 'error':
      return (
        <Message title="Couldn't open Campaign Monitor">
          <Text muted>Something went wrong connecting to Campaign Monitor. Please try again.</Text>
          <Box>
            <Button text="Retry" tone="primary" onClick={retry} />
          </Box>
        </Message>
      );
    case 'ready':
      return (
        <iframe
          src={state.sessionUrl}
          title="Campaign Monitor"
          style={{ border: 0, width: '100%', height: '100%', display: 'block' }}
        />
      );
  }
};

export const emailMarketingTool: Tool = {
  name: 'email-marketing',
  title: 'Email Marketing',
  icon: EnvelopeIcon,
  component: EmailMarketing,
};
