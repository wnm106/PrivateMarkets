/** Line icons for the assistant, drawn like the navigation bar's: 24px grid, 1.7 stroke, round caps, current colour. */
type GlyphName = 'chat' | 'history' | 'plus' | 'trash' | 'close' | 'attach' | 'send' | 'user' | 'file' | 'edit' | 'check' | 'clock' | 'expand' | 'shrink' | 'arrow';

const PATHS: Record<GlyphName, React.ReactNode> = {
  chat: <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.55L3 20.5l1.5-4.9A8.5 8.5 0 1 1 21 11.5Z" />,
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" />
      <path d="M3.5 4v4.5H8M12 7.5V12l3 2" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  trash: <path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  attach: <path d="m20 11-8.2 8.2a5 5 0 0 1-7-7L13.5 3.5a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4L15 6.5" />,
  send: <path d="M4 12 20 4l-5 16-3.5-6.5L4 12ZM11.5 13.5 20 4" />,
  user: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-3.9 3.1-6 7-6s7 2.1 7 6" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M14 3v4h4" />
    </>
  ),
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  // Arrows out to the corners, and back in: widen and narrow the docked panel.
  expand: <path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5" />,
  shrink: <path d="M20 10h-6V4M4 14h6v6M14 10l6.5-6.5M10 14l-6.5 6.5" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
};

export function ChatGlyph({ name, className, size = 18 }: { name: GlyphName; className?: string; size?: number }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The assistant's mark: a speech bubble. */
export function ChatIcon({ className, size = 20 }: { className?: string; size?: number }) {
  return <ChatGlyph name="chat" className={className} size={size} />;
}
