import type { CSSProperties } from 'react';

/**
 * "Eleven surfaces. One platform." band on the welcome page, under the record graphic.
 * The picture is the exploded layer slide; the numbered labels sit beside each layer on a
 * wide screen and fall into a list under the picture on a narrow one. Styles are scoped
 * to #surfaces so they never touch the rest of the page.
 */

const LAYERS: { no: string; name: string; what: string; side: 'l' | 'r'; y: string }[] = [
  { no: '01', name: 'Pipeline management', what: 'Sourcing, screening, IC', side: 'l', y: '14.41%' },
  { no: '02', name: 'Deal closing', what: 'Docs, conditions, funding', side: 'r', y: '15.81%' },
  { no: '03', name: 'Allocation', what: 'Splits across funds and sleeves', side: 'l', y: '27.42%' },
  { no: '04', name: 'Portfolio monitoring', what: 'Covenants, KPIs, early warnings', side: 'r', y: '28.82%' },
  { no: '05', name: 'Liquidity management', what: 'Cash, facilities, capital calls', side: 'l', y: '40.54%' },
  { no: '06', name: 'Compliance', what: 'Limits checked before every trade', side: 'r', y: '41.94%' },
  { no: '07', name: 'Position management', what: 'Holdings, lots, trades, transfers', side: 'l', y: '53.66%' },
  { no: '08', name: 'Investment accounting', what: 'Accruals, income, marks', side: 'r', y: '55.05%' },
  { no: '09', name: 'Fund accounting', what: 'Ledger, NAV, month-end close', side: 'l', y: '66.67%' },
  { no: '10', name: 'Performance', what: 'IRR, MOIC, attribution', side: 'r', y: '68.06%' },
  { no: '11', name: 'Investor reporting', what: 'Statements, letters, notices', side: 'l', y: '79.89%' },
];

const CSS = `
#surfaces{background:#002235;color:#fff;padding:clamp(48px,8vw,96px) 24px clamp(56px,8vw,104px)}
#surfaces .sf-in{max-width:1240px;margin:0 auto;container-type:inline-size}
#surfaces h2{margin:0;font-size:clamp(32px,5vw,52px);line-height:1.05;font-weight:600;letter-spacing:-.01em;color:#fff}
#surfaces .sf-sub{margin:14px 0 0;max-width:42em;font-size:clamp(16px,1.9vw,20px);line-height:1.45;color:#bfd6e2}
#surfaces .fig{position:relative;margin-top:clamp(24px,4vw,40px)}
#surfaces .fig img{display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:cover;object-position:50% 100%;border-radius:12px}
#surfaces .lys{list-style:none;margin:24px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:18px 28px}
#surfaces .ly{display:flex;align-items:flex-start;gap:12px}
#surfaces .tx{display:flex;flex-direction:column;gap:2px}
#surfaces .ly b{font:700 15px/1.3 ui-monospace,"IBM Plex Mono",Consolas,monospace;letter-spacing:.04em;text-transform:uppercase;color:#fff}
#surfaces .no{margin-right:.75em;color:#67e8f9}
#surfaces .tx>span{font-size:16px;line-height:1.35;color:#a9c7d6}
#surfaces .ln{display:none}
#surfaces .dot{order:-1;flex:none;width:10px;height:10px;margin-top:6px;border-radius:50%;background:#67e8f9;box-shadow:0 0 0 2px #002235,0 0 10px rgba(103,232,249,.55)}
#surfaces .ly.base{grid-column:1/-1;border-top:1px solid #1d4a63;padding-top:16px}
#surfaces .ly.base b{color:#67e8f9}
@container (min-width:1100px){
 #surfaces .fig{--u:calc(100cqw/1920)}
 #surfaces .fig img{aspect-ratio:1920/930;border-radius:0}
 #surfaces .lys{position:absolute;inset:0;margin:0;display:block}
 #surfaces .ly{position:absolute;top:calc(var(--y) - var(--u)*17);gap:0}
 #surfaces .ly.l{left:calc(var(--u)*92);width:calc(var(--u)*548)}
 #surfaces .ly.r{left:calc(var(--u)*1317);width:calc(var(--u)*560)}
 #surfaces .tx{flex:1;gap:calc(var(--u)*2)}
 #surfaces .ly.l .tx{align-items:flex-end;text-align:right}
 #surfaces .ly b{font-size:max(12px,calc(var(--u)*26));line-height:calc(var(--u)*34);white-space:nowrap}
 #surfaces .no{margin-right:calc(var(--u)*16);color:inherit}
 #surfaces .tx>span{font-size:max(12px,calc(var(--u)*23));white-space:nowrap}
 #surfaces .ln{display:block;flex:none;height:2px;margin-top:calc(var(--u)*16);background:#5f8ba3;width:calc(var(--u)*112)}
 #surfaces .ly.l .ln{margin-left:calc(var(--u)*14)}
 #surfaces .ly.r .ln{width:calc(var(--u)*72);margin-right:calc(var(--u)*14)}
 #surfaces .dot{order:0;width:calc(var(--u)*12);height:calc(var(--u)*12);margin-top:calc(var(--u)*11)}
 #surfaces .ly.r .dot{order:-2}
 #surfaces .ly.r .ln{order:-1}
 #surfaces .ly.base{border:0;padding:0}
}
`;

type YStyle = CSSProperties & { '--y': string };

export function PlatformSurfaces() {
  return (
    <section id="surfaces" aria-labelledby="surfaces-h" className="scroll-mt-20">
      <style>{CSS}</style>
      <div className="sf-in">
        <h2 id="surfaces-h" className="font-display">Eleven surfaces. One platform.</h2>
        <p className="sf-sub">Each team works in its own view. Every view reads and writes the same golden record.</p>
        <div className="fig">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/platform-layers.jpg"
            width={2400}
            height={1162}
            alt="Eleven product screens stacked in layers above one glowing base plane labelled golden record"
            loading="lazy"
          />
          <ol className="lys">
            {LAYERS.map((l) => (
              <li key={l.no} className={`ly ${l.side}`} style={{ '--y': l.y } as YStyle}>
                <span className="tx">
                  <b><span className="no">{l.no}</span>{l.name}</b>
                  <span>{l.what}</span>
                </span>
                <i className="ln" />
                <i className="dot" />
              </li>
            ))}
            <li className="ly r base" style={{ '--y': '86.34%' } as YStyle}>
              <span className="tx">
                <b>One platform</b>
                <span>Shared data layer: one golden record</span>
              </span>
              <i className="ln" />
              <i className="dot" />
            </li>
          </ol>
        </div>
      </div>
    </section>
  );
}
