'use client';

/**
 * Right-click on a figure in a written report. A page that knows which section wrote the blocks
 * provides an explainer; the figure then says which section wrote it and whether the figure check
 * found it in the evidence that section read. Without a provider the blocks render as plain text.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { Derived } from '@/components/detail/DerivedValue';

import type { FigureHow } from '@/lib/narrative-figures';

export { sectionFigureHow } from '@/lib/narrative-figures';

export const FigureHowContext = createContext<FigureHow | null>(null);

/** Wraps a figure so it answers right-click, when the page explains its figures. */
export function Figure({ value, label, blockKey, children }: { value: string; label: string; blockKey: string; children: ReactNode }) {
  const how = useContext(FigureHowContext);
  if (!how || !/\d/.test(value)) return <>{children}</>;
  return <Derived name={label} how={() => how(value, label, blockKey)}>{children}</Derived>;
}

