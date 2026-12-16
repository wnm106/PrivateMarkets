import type { ModelAttachment } from '../workflow/agent';

/**
 * What a triage tool returns when the model should look at a file, not only read about it:
 * the result as text, and the pictures or PDFs to show beside it.
 */
export class ToolOutput {
  constructor(
    readonly result: unknown,
    readonly attachments: ModelAttachment[] = [],
  ) {}
}
