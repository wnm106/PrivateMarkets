/** The open/closed chevron beside a tree heading, drawn at a fixed size and centred on the name's first line. */
export function TreeCaret({ open }: { open: boolean }) {
  return (
    <svg className={`x-caret-icon${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d="M4.25 2.5 7.75 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
