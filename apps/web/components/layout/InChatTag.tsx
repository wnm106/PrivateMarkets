'use client';

import { useTemporalStore } from '@/lib/store';

/**
 * The "In chat" tag on the row the assistant is discussing. Put it in the row's
 * label cell with the same key the page passed to askAbout; it shows only on that row.
 * A grid row holding it is tinted by `.ag-row:has(.chat-in-tag)`.
 */
export function InChatTag({ rowKey }: { rowKey: string }) {
  const selected = useTemporalStore((state) => state.chatSelection?.key === rowKey && state.chatOpen);
  if (!selected) return null;
  return <span className="chat-in-tag" title="The assistant is answering about this row">In chat</span>;
}
