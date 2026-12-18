import type { ReactNode } from 'react';
import type { NavIconName } from '@/lib/nav-catalog';

/**
 * The sidebar's icons: 18px, a 1.7 stroke, drawn on a 24 grid. Which item uses which icon is
 * decided in lib/nav-catalog.ts. The record keeps this file complete: a name added there
 * without a drawing here is a type error.
 */
const SHAPES: Record<NavIconName, ReactNode> = {
  home: <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" />,
  domains: <path d="M4 7h7v6H4zM13 7h7v4h-7zM13 13h7v4h-7zM4 15h7v4H4z" />,
  sources: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
      <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 3.5 19h17L12 4z" />
      <path d="M12 10v4" />
      <path d="M12 17h.01" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" />
    </>
  ),
  chart: (
    <>
      <path d="M4 19V5" />
      <path d="M4 19h16" />
      <path d="m7 14 4-4 3 3 5-6" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5z" />
      <path d="m3 12 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </>
  ),
  nodes: (
    <>
      <circle cx="6" cy="7" r="2.2" />
      <circle cx="18" cy="7" r="2.2" />
      <circle cx="12" cy="17" r="2.2" />
      <path d="M8 8.2 10.6 15M16 8.2 13.4 15" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7 11 5 5 5-5" />
      <path d="M5 20h14" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6" />
    </>
  ),
  help: (
    <>
      <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 20 12z" />
      <path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 2-2.2 3.2" />
      <path d="M12 16.2h.01" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="2.4" />
      <path d="M4.5 18.5c.6-2.4 2.4-3.7 4.5-3.7s3.9 1.3 4.5 3.7" />
      <circle cx="16.2" cy="9" r="1.8" />
      <path d="M15.2 14.8c1.6.3 2.8 1.3 3.4 3.2" />
    </>
  ),
  pipeline: <path d="M3 5h18l-6.5 7.5V19l-5-2v-4.5z" />,
  fund: (
    <>
      <path d="M3 9.5 12 4l9 5.5" />
      <path d="M5 10v8M9.7 10v8M14.3 10v8M19 10v8" />
      <path d="M3 20h18" />
    </>
  ),
  scale: (
    <>
      <path d="M12 4v16M7 20h10" />
      <path d="M4 8h16" />
      <path d="m4 8-2.5 6a3 3 0 0 0 5 0zM20 8l-2.5 6a3 3 0 0 0 5 0z" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  book: (
    <>
      <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" />
      <path d="M5 17a3 3 0 0 1 3-3h11" />
    </>
  ),
  merge: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="12" r="2" />
      <path d="M6 7v3c0 2 1.5 2 3.5 2H16M6 17v-3" />
    </>
  ),
  columns: (
    <>
      <rect x="3.5" y="4.5" width="7" height="15" rx="1" />
      <rect x="13.5" y="4.5" width="7" height="15" rx="1" />
      <path d="M6 9h2M16 9h2M6 13h2M16 13h2" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  intersect: (
    <>
      <circle cx="9" cy="12" r="5.5" />
      <circle cx="15" cy="12" r="5.5" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 13h6M9 17h6" />
    </>
  ),
  report: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      <path d="M9 18v-3M12 18v-6M15 18v-4" />
    </>
  ),
  sparkle: (
    <>
      <path d="M11 4 9.4 9.4 4 11l5.4 1.6L11 18l1.6-5.4L18 11l-5.4-1.6z" />
      <path d="M18.5 16.5v4M16.5 18.5h4" />
    </>
  ),
  flow: (
    <>
      <rect x="3.5" y="4" width="7" height="5" rx="1" />
      <rect x="13.5" y="15" width="7" height="5" rx="1" />
      <path d="M7 9v3.5a2 2 0 0 0 2 2h4.5M11 14.5l2.5-2" />
    </>
  ),
  trend: (
    <>
      <path d="m3 17 6-6 4 4 8-9" />
      <path d="M15 6h6v6" />
    </>
  ),
  contacts: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <circle cx="12" cy="10" r="2.4" />
      <path d="M7.5 17c.8-2 2.4-3 4.5-3s3.7 1 4.5 3" />
    </>
  ),
  checklist: (
    <>
      <path d="m4 6 1.6 1.6L8.5 4.5M4 13l1.6 1.6 2.9-3.1" />
      <path d="M11 6.5h9M11 13.5h9M11 19.5h9" />
    </>
  ),
  briefcase: (
    <>
      <rect x="3.5" y="7.5" width="17" height="12" rx="2" />
      <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 13h17" />
    </>
  ),
  funnel: (
    <>
      <path d="M4 5h16M6.5 10h11M9 15h6M11 20h2" />
    </>
  ),
  entity: (
    <>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="M4 7.5 12 12l8-4.5M12 12v9" />
    </>
  ),
  tag: (
    <>
      <path d="M3.5 12.5V4.5h8l9 9-8 8z" />
      <path d="M8 8.5h.01" />
    </>
  ),
  table: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <path d="M3.5 10h17M9.5 10v9.5" />
    </>
  ),
  function: (
    <>
      <path d="M15.5 5c-1.5-.8-3 0-3.5 2l-1.5 10c-.4 2-2 2.8-3.5 2" />
      <path d="M7 11h8" />
      <path d="m14 14 4 4M18 14l-4 4" />
    </>
  ),
  template: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="1.5" />
      <path d="M3.5 9h17M9 9v11" />
    </>
  ),
  gauge: (
    <>
      <path d="M4 17a8 8 0 1 1 16 0" />
      <path d="m12 17 3.5-5" />
      <path d="M12 17h.01" />
    </>
  ),
  dashboard: (
    <>
      <rect x="4" y="4" width="7" height="8" rx="1" />
      <rect x="13" y="4" width="7" height="5" rx="1" />
      <rect x="13" y="11" width="7" height="9" rx="1" />
      <rect x="4" y="14" width="7" height="6" rx="1" />
    </>
  ),
  verified: (
    <>
      <path d="m12 3 2.3 1.7 2.8-.1.9 2.7 2.3 1.6-.9 2.7.9 2.7-2.3 1.6-.9 2.7-2.8-.1L12 21l-2.3-1.7-2.8.1-.9-2.7-2.3-1.6.9-2.7-.9-2.7 2.3-1.6.9-2.7 2.8.1z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  blocks: (
    <>
      <rect x="4" y="13" width="7" height="7" rx="1" />
      <rect x="13" y="13" width="7" height="7" rx="1" />
      <rect x="8.5" y="4" width="7" height="7" rx="1" />
    </>
  ),
  window: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 9h17M6.5 6.8h.01M9 6.8h.01" />
    </>
  ),
  panel: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15M17.5 9h.01M17.5 12h.01" />
    </>
  ),
  quote: (
    <>
      <path d="M4 7h16M4 12h10M4 17h13" />
    </>
  ),
  bolt: <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />,
  plug: (
    <>
      <path d="M9 3v5M15 3v5" />
      <path d="M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0z" />
      <path d="M12 17v4" />
    </>
  ),
  rss: (
    <>
      <path d="M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8" />
      <circle cx="6" cy="18" r="1.4" />
    </>
  ),
  filegrid: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6M12 12v6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  terminal: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="m7.5 10 3 2.5-3 2.5M13 15h4" />
    </>
  ),
  pie: (
    <>
      <path d="M12 3.5v8.5h8.5A8.5 8.5 0 0 0 12 3.5z" />
      <path d="M10.5 5A8.5 8.5 0 1 0 19 13.5" />
    </>
  ),
  bot: (
    <>
      <rect x="4.5" y="8" width="15" height="11" rx="2.5" />
      <path d="M12 8V4.5M9 13h.01M15 13h.01M9.5 16.5h5" />
      <circle cx="12" cy="4" r=".8" />
    </>
  ),
  flag: (
    <>
      <path d="M6 21V4" />
      <path d="M6 5h11l-2 4 2 4H6" />
    </>
  ),
};

export function NavIcon({ name }: { name: string }) {
  const shape = SHAPES[name as NavIconName];
  if (!shape) return null;
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {shape}
    </svg>
  );
}
