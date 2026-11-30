/**
 * Registers the guides that live with their features, so the Guide panel, the chat
 * prompt and get_app_guide all read them. Import this module for its effect before
 * reading guides: the chat tools and the Guide panel both do.
 *
 * Today that is each mounted surface's guide, from its manifest. See docs/APP_GUIDE.md.
 */
import type { SurfaceManifest } from '@tapestrai/surface-sdk';
import { registerPageGuides, type PageGuide } from '@tapestrai/graphql/src/lib/app-guide';
import { SURFACE_MANIFESTS } from './surface-manifests';

/** A surface's manifest guide as a page guide for /s/<code>. */
export function surfacePageGuide(manifest: SurfaceManifest): PageGuide {
  return {
    id: `surface-${manifest.code}`,
    title: manifest.title,
    paths: [`/s/${manifest.code}`],
    summary: manifest.guide.summary,
    tasks: manifest.guide.tasks.map((task) => ({ title: task.title, steps: [...task.steps] })),
    terms: manifest.guide.terms?.map((term) => ({ ...term })),
    tips: manifest.guide.tips ? [...manifest.guide.tips] : undefined,
  };
}

registerPageGuides(Object.values(SURFACE_MANIFESTS).map(surfacePageGuide));
