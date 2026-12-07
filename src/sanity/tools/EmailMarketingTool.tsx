import { useCallback, useEffect, useState } from 'react';
import { Box, Button, Card, Container, Flex, Heading, Spinner, Stack, Text } from '@sanity/ui';
import { useClient, useProjectId, type Tool } from 'sanity';
import { EnvelopeIcon } from '../icons/icons';

// Opens this client's Campaign Monitor sub-account inside the Studio. The Studio's
// Sanity token (available because auth.loginMethod is 'token') is sent to our own
// same-origin /api/cm-session route, which verifies the user's role and returns a
// single-use CM session URL.

type State =
  | { status: 'loading' }
  | { status: 'ready'; sessionUrl: string }
  | { status: 'unauthorized' }
  | { status: 'forbidden' }
  | { status: 'error' };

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
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const token = client.config().token;
    if (!token) {
      // No token means the session isn't token-based; never fall back to anything else.
      setState({ status: 'unauthorized' });
      return;
    }

    const controller = new AbortController();
    setState({ status: 'loading' });

    fetch(`/api/cm-session?projectId=${encodeURIComponent(projectId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.status === 401) return setState({ status: 'unauthorized' });
        if (res.status === 403) return setState({ status: 'forbidden' });
        if (!res.ok) return setState({ status: 'error' });
        const body = (await res.json()) as { sessionUrl?: string };
        if (!body.sessionUrl) return setState({ status: 'error' });
        setState({ status: 'ready', sessionUrl: body.sessionUrl });
      })
      .catch((err: Error) => {
        if (err.name !== 'AbortError') setState({ status: 'error' });
      });

    return () => controller.abort();
  }, [client, projectId, attempt]);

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
