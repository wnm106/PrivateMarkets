/**
 * What each home section looks like while it loads: the same outline as what
 * replaces it, so the page keeps its shape. The words are for screen readers.
 */

function Bone({ w = '100%', h = 12 }: { w?: string | number; h?: number }) {
  return <span className="hx-bone" style={{ width: w, height: h }} aria-hidden />;
}

function Loading({ label, className, children }: { label: string; className: string; children: React.ReactNode }) {
  return (
    <div className={`hx-skeleton ${className}`} role="status">
      <span className="hx-sr">{label}</span>
      {children}
    </div>
  );
}

const times = (count: number) => Array.from({ length: count }, (_, index) => index);

export function BriefSkeleton() {
  return (
    <Loading label="Loading your brief" className="hx-brief">
      <Bone w={240} h={12} />
      <div className="hx-bones">
        <Bone w="92%" h={14} />
        <Bone w="86%" h={14} />
        <Bone w="54%" h={14} />
      </div>
      <div className="hx-brief-cards">
        {times(4).map((card) => (
          <div key={card} className="hx-bone-card">
            <Bone w="45%" h={10} />
            <Bone w="70%" h={15} />
            <Bone />
            <Bone w="88%" />
            <Bone w="64%" />
          </div>
        ))}
      </div>
    </Loading>
  );
}

export function QueueSkeleton() {
  return (
    <Loading label="Checking what is waiting on you" className="hx-queue">
      <Bone w={220} h={34} />
      <div className="hx-rows">
        {times(3).map((row) => (
          <div key={row} className="hx-row">
            <div className="hx-row-main">
              <div className="hx-row-text hx-bones">
                <Bone w={150} h={10} />
                <Bone w="62%" h={14} />
                <Bone w="84%" />
              </div>
              <Bone w={84} h={30} />
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}

export function AgentsSkeleton() {
  return (
    <Loading label="Checking what the agents are doing" className="hx-agents">
      <div className="hx-roster">
        {[110, 140, 96, 124].map((width) => <Bone key={width} w={width} h={26} />)}
      </div>
      {times(2).map((block) => (
        <div key={block} className="hx-agents-block">
          <Bone w={110} h={10} />
          <Bone w="72%" h={14} />
          <Bone />
          <Bone w="58%" />
        </div>
      ))}
    </Loading>
  );
}

export function FollowingSkeleton() {
  return (
    <Loading label="Loading what you follow" className="hx-bone-list">
      {times(5).map((row) => (
        <div key={row} className="hx-bone-follow">
          <Bone w={46} h={16} />
          <div className="hx-bones">
            <Bone w="66%" h={13} />
            <Bone w="88%" h={11} />
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** Bars standing in for a line of text, inside a heading or a paragraph. */
export function TextSkeleton({ widths, size = 14 }: { widths: string[]; size?: number }) {
  return (
    <span className="hx-bones" aria-hidden>
      {widths.map((width, index) => <Bone key={index} w={width} h={size} />)}
    </span>
  );
}
