/**
 * How tall each section of the home page was the last time it finished loading.
 * The server reads it from a cookie and holds that space while the section loads,
 * so nothing below it moves when the data arrives. It holds heights only, never
 * what the sections said.
 */

export const HOME_SHAPE_COOKIE = 'tapestr-home-shape';

export const SHAPE_SECTIONS = ['hero', 'brief', 'needs', 'agents', 'following'] as const;

export type ShapeSection = (typeof SHAPE_SECTIONS)[number];

export interface HomeShape {
  heights: Record<ShapeSection, number>;
  /** The page showed the setup card in place of the brief and the follow list. */
  setup: boolean;
}

/** What to hold on a first visit: the usual height of each section. */
export const DEFAULT_SHAPE: HomeShape = {
  heights: { hero: 256, brief: 560, needs: 360, agents: 420, following: 320 },
  setup: false,
};

const MIN_HEIGHT = 60;
/** A section opened out to an unusual length is not held at that size next time. */
const MAX_HEIGHT = 1600;

const clamp = (height: number) => Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height)));

/** Reads the cookie. Anything missing or unreadable falls back to the default. */
export function parseHomeShape(value: string | null | undefined): HomeShape {
  const heights = { ...DEFAULT_SHAPE.heights };
  let setup = DEFAULT_SHAPE.setup;
  for (const part of (value || '').split('.')) {
    const [key, raw] = part.split('_');
    if (!raw || !/^\d+$/.test(raw)) continue;
    if (key === 'setup') setup = raw === '1';
    else if ((SHAPE_SECTIONS as readonly string[]).includes(key)) heights[key as ShapeSection] = clamp(Number(raw));
  }
  return { heights, setup };
}

export function serializeHomeShape(shape: HomeShape): string {
  return [...SHAPE_SECTIONS.map((key) => `${key}_${clamp(shape.heights[key])}`), `setup_${shape.setup ? 1 : 0}`].join('.');
}

/** The shape with the sections just measured folded over it. A section not on the page keeps its last height. */
export function mergeHomeShape(shape: HomeShape, measured: Partial<Record<ShapeSection, number>>, setup: boolean): HomeShape {
  const heights = { ...shape.heights };
  for (const key of SHAPE_SECTIONS) {
    const height = measured[key];
    if (height !== undefined && height > 0) heights[key] = clamp(height);
  }
  return { heights, setup };
}
