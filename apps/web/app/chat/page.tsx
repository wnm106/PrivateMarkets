'use client';

import { useRouter } from 'next/navigation';
import { ChatPanel } from '@/components/layout/ChatPanel';
import { openChatLink } from '@/lib/native-shell';

/**
 * The assistant on its own, filling the screen. It is the whole of the iOS app
 * (lib/native-shell.ts) and works the same in a phone's browser. A right-click
 * or long-press on a value in an answer opens its sources inside the chat.
 */
export default function ChatPage() {
  const router = useRouter();
  // No page context: the chat is not about a screen, so it greets and labels itself generally.
  return <ChatPanel fullScreen onInternalLink={(href) => openChatLink(href, (to) => router.push(to))} />;
}
