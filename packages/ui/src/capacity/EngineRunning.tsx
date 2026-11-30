/**
 * Says the allocation engine is running, so a person waits for it instead of typing into
 * figures it is about to replace. Grids that show it also dim and lock their amounts.
 * Drawn by the deal page's allocation and the OCIO deal page alike.
 */
export function EngineRunning({ running, label = 'Allocation engine running…' }: { running: boolean; label?: string }) {
  if (!running) return null;
  return (
    <span className="da-runchip" role="status" aria-live="polite">
      <span className="da-spin" aria-hidden="true" />
      {label}
    </span>
  );
}
