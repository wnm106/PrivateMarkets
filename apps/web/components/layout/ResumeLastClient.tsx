'use client';

import { useEffect } from 'react';
import { readBrowserAccessToken } from '@/lib/auth-token';
import { graphqlClient, RESUME_LAST_CLIENT_MUTATION } from '@/lib/graphql';
import { signInMarker } from '@/lib/working-client';

const MARK_KEY = 'tapestr:client-resumed';

/**
 * Once per sign-in, asks the server to put the person back in the client they
 * were last working in (resumeLastClient). The server decides; this only makes
 * sure it is asked once, so a support session that runs out in the middle of a
 * sign-in is not quietly started again.
 */
export function ResumeLastClient() {
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const marker = signInMarker(readBrowserAccessToken());
      if (!marker) return;
      try {
        if (localStorage.getItem(MARK_KEY) === marker) return;
      } catch {
        // Without storage the mark cannot be kept, and asking on every page would restart a session that ran out.
        return;
      }
      const result = await graphqlClient.mutation(RESUME_LAST_CLIENT_MUTATION, {}).toPromise();
      const answer = result.data?.resumeLastClient;
      // No answer at all: leave the mark off so the next page asks again.
      if (cancelled || !answer) return;
      try {
        localStorage.setItem(MARK_KEY, marker);
      } catch {
        /* ignore */
      }
      if (answer.resumed) window.location.reload();
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
