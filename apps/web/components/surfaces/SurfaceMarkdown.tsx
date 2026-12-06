'use client';

import { useMemo } from 'react';
import { markdownToHtml } from '@/lib/markdown';

/** Markdown for a mounted surface (host.Markdown), drawn as the chat and reviews draw it. */
export function SurfaceMarkdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => markdownToHtml(text), [text]);
  return <div className={className ? `markdown-content ${className}` : 'markdown-content'} dangerouslySetInnerHTML={{ __html: html }} />;
}
