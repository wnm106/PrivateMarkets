'use client';

import type { ComponentType, ReactNode } from 'react';
import type { CheckProgress } from '@/lib/workflow-checklist';
import type { StageView } from '@/lib/workflow-stages';
import { FinReviewFilesStage } from './FinReviewFilesStage';
import { FinReviewMapsStage } from './FinReviewMapsStage';
import { FinReviewQualityStage } from './FinReviewQualityStage';
import { LoadMapStage } from './LoadMapStage';
import { LoadQualityStage } from './LoadQualityStage';
import { NavReportLoaded, NavReportStage } from './NavReportStage';
import { ReceiveStage } from './ReceiveStage';
import { RecordStage } from './RecordStage';
import { UnderstandStage } from './UnderstandStage';

export interface StageScreenProps {
  stage: StageView;
  /** The stage is being completed, or the run is moving. */
  busy: boolean;
  /** Leaves the stage with one of its outcomes. Rejects with the reason when it is refused. */
  onComplete: (outcome: string, result: Record<string, unknown>) => Promise<void>;
  /**
   * Reports what the person still has to do on this screen, in order, so the
   * run's checklist can show it under this decision. Called whenever it changes.
   */
  onProgress?: (progress: CheckProgress) => void;
}

/**
 * The component behind each screen a Stage step can show, by the screen's
 * code. The codes, their outcomes and their checks are in
 * packages/graphql/src/lib/workflow-screens.ts.
 */
export const STAGE_COMPONENTS: Record<string, ComponentType<StageScreenProps>> = {
  'load.receive': ReceiveStage,
  'intake.understand': UnderstandStage,
  'intake.record': RecordStage,
  'load.map': LoadMapStage,
  'load.quality': LoadQualityStage,
  'nav.report': NavReportStage,
  'fin.review.files': FinReviewFilesStage,
  'fin.review.maps': FinReviewMapsStage,
  'fin.review.quality': FinReviewQualityStage,
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const fundOf = (output: Record<string, unknown>) => {
  const fund = output.fund;
  return fund && typeof fund === 'object' ? text((fund as Record<string, unknown>).id) : '';
};

/**
 * What a step that ran shows of its work beside what it returned, by the
 * step's tool: a step that does on its own what a screen would have shown a
 * person shows that screen's view, read-only. Loading a NAV report that held
 * nothing skips the check screen, so the load shows the report and its mapping.
 */
export const STEP_VIEWS: Record<string, { title: string; view: (output: Record<string, unknown>) => ReactNode | null }> = {
  load_nav_report: {
    title: 'The report and where each line went',
    view: (output) => {
      const fileId = text(output.instanceId);
      return fileId ? <NavReportLoaded fileId={fileId} fundId={fundOf(output)} periodEnd={text(output.periodEnd)} /> : null;
    },
  },
};
