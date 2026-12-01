'use client';

import { useEffect } from 'react';
import { installLongPress } from '@/lib/long-press';

/** Long-press does what right-click does, on every page (lib/long-press.ts). */
export function LongPress() {
  useEffect(() => installLongPress(document), []);
  return null;
}
