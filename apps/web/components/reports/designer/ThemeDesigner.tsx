'use client';

/**
 * The template's own settings. Page and theme: the page size and margins, the font
 * family, every text style (family, weight, size, line height, colour) and the colour
 * palette, all on the open-licence families shipped with the app (report-engine/fonts.ts)
 * so the preview and every file break lines alike. Also the header and footer, the
 * named formulas and the checks.
 */
import { useState } from 'react';
import { SLIDE_SIZES, type CheckDef, type NamedFormula } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { FONT_FAMILIES, fontFamily, HOUSE_FAMILY } from '@tapestrai/graphql/src/lib/report-engine/fonts';
import { COLOR_LABELS, HOUSE_SERIES, MIN_TEXT_PT, PAGE_SIZES, STYLE_ROLE_LABELS, STYLE_ROLES, themeFor, type StyleDef, type StyleRole, type ThemeColors } from '@tapestrai/graphql/src/lib/report-engine/theme';
import { useDesigner } from './context';
import { Field, FormatValue, FormulaInput, ListEditor, NumberValue, TextInput, TextValue, withPointerValue } from './inputs';

const SIZES: Array<{ key: keyof typeof PAGE_SIZES; label: string }> = [
  { key: 'LETTER', label: 'Letter, portrait' },
  { key: 'LETTER_LANDSCAPE', label: 'Letter, landscape' },
  { key: 'A4', label: 'A4, portrait' },
  { key: 'A4_LANDSCAPE', label: 'A4, landscape' },
];

const WEIGHTS = [
  { value: 'regular', label: 'Regular' },
  { value: 'bold', label: 'Bold' },
  { value: 'italic', label: 'Italic' },
];

export function PageAndTheme() {
  const [tab, setTab] = useState<'page' | 'styles' | 'colours'>('styles');
  return (
    <div className="rd-builder">
      <div className="rd-seg" role="tablist" aria-label="Page and theme">
        {(
          [
            ['styles', 'Fonts and styles'],
            ['colours', 'Colours'],
            ['page', 'Size'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'page' ? <PageSettings /> : tab === 'styles' ? <Styles /> : <Colours />}
    </div>
  );
}

function SlideSettings() {
  const api = useDesigner();
  const { width, height } = api.def.page;
  const size = (Object.keys(SLIDE_SIZES) as Array<keyof typeof SLIDE_SIZES>).find((k) => SLIDE_SIZES[k].width === width && SLIDE_SIZES[k].height === height) ?? '';
  return (
    <div className="rd-grid">
      <Field label="Slide size" hint="Frames keep their places in points; check them after changing the size.">
        <select
          value={size}
          onChange={(e) => {
            const s = SLIDE_SIZES[e.target.value as keyof typeof SLIDE_SIZES];
            if (s) api.change({ ...api.def, page: { ...api.def.page, width: s.width, height: s.height } });
          }}
        >
          {(Object.keys(SLIDE_SIZES) as Array<keyof typeof SLIDE_SIZES>).map((k) => (
            <option key={k} value={k}>
              {SLIDE_SIZES[k].label} ({SLIDE_SIZES[k].width} × {SLIDE_SIZES[k].height} pt)
            </option>
          ))}
          {!size ? <option value="">Custom</option> : null}
        </select>
      </Field>
      <p className="rd-hint">A content slide&apos;s title and rule take the top 70 pt, and its footer the bottom 30 pt; new frames start below the title.</p>
    </div>
  );
}

function WorkbookSettings() {
  const api = useDesigner();
  return (
    <div className="rd-grid">
      <label className="rd-check">
        <input type="checkbox" checked={!!api.def.tap} onChange={(e) => api.change(withPointerValue(api.def, '/tap', e.target.checked || undefined))} />
        Write figures read from records as =TAP formulas
      </label>
      <p className="rd-hint">
        With the Tapestrai add-in, Excel refreshes those figures itself from Tapestrai. Without it, Excel shows the figures as they were when the file was made until it recalculates. Totals and worked-out columns are Excel formulas either way.
      </p>
      <p className="rd-hint">Each sheet prints landscape with its columns fitted to the page width; the PDF of a run is that print.</p>
    </div>
  );
}

function PageSettings() {
  const api = useDesigner();
  if (api.def.canvas === 'deck') return <SlideSettings />;
  if (api.def.canvas === 'workbook') return <WorkbookSettings />;
  const { width, height } = api.def.page;
  const preset = SIZES.find((s) => Math.abs(PAGE_SIZES[s.key].width - width) < 0.5 && Math.abs(PAGE_SIZES[s.key].height - height) < 0.5)?.key ?? '';
  return (
    <div className="rd-grid">
      <Field label="Page size">
        <select
          value={preset}
          onChange={(e) => {
            const s = PAGE_SIZES[e.target.value as keyof typeof PAGE_SIZES];
            if (s) api.change({ ...api.def, page: { ...api.def.page, width: s.width, height: s.height } });
          }}
        >
          {SIZES.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
          {!preset ? <option value="">Custom</option> : null}
        </select>
      </Field>
      <NumberValue pointer="/page/width" label="Width (pt)" min={200} max={2000} hint="72 pt to the inch." />
      <NumberValue pointer="/page/height" label="Height (pt)" min={200} max={2000} />
      <NumberValue pointer="/page/margin/top" label="Top margin (pt)" min={24} max={200} hint="The header sits 30 pt above the top margin." />
      <NumberValue pointer="/page/margin/bottom" label="Bottom margin (pt)" min={24} max={200} hint="The footer sits 16 pt below the bottom margin." />
      <NumberValue pointer="/page/margin/left" label="Left margin (pt)" min={18} max={200} />
      <NumberValue pointer="/page/margin/right" label="Right margin (pt)" min={18} max={200} />
    </div>
  );
}

function Styles() {
  const api = useDesigner();
  const theme = themeFor(api.def.theme);
  const familyNow = api.def.theme?.family ?? HOUSE_FAMILY;
  const setStyle = (role: StyleRole, patch: Partial<StyleDef> | null) => {
    const current = api.def.theme?.styles?.[role] ?? {};
    const next = patch === null ? undefined : { ...current, ...patch };
    if (next) for (const k of Object.keys(next) as Array<keyof StyleDef>) if (next[k] === undefined || (next[k] as unknown) === '') delete next[k];
    api.change(withPointerValue(api.def, `/theme/styles/${role}`, next && Object.keys(next).length ? next : undefined), { key: `/theme/styles/${role}` });
  };
  return (
    <>
      <Field label="Font for the whole report" hint="Open-licence families shipped with the app. The page is measured and drawn with the same files in every output.">
        <select value={familyNow} onChange={(e) => api.change(withPointerValue(api.def, '/theme/family', e.target.value === HOUSE_FAMILY ? undefined : e.target.value))}>
          {FONT_FAMILIES.map((f) => (
            <option key={f.family} value={f.family}>
              {f.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="rd-styles" aria-label="Text styles">
        {STYLE_ROLES.map((role) => {
          const st = theme.styles[role];
          const own = api.def.theme?.styles?.[role];
          const fam = fontFamily(st.family ?? familyNow);
          const name = STYLE_ROLE_LABELS[role];
          const custom = !!own?.color && /^[0-9A-F]{6}$/i.test(own.color);
          return (
            <fieldset key={role} className={`rd-style${own ? ' rd-own' : ''}`}>
              <legend className="rd-style-name">
                <span
                  className="rd-sample"
                  style={{ fontFamily: `'${fam.css}'`, fontWeight: st.font === 'bold' ? 700 : 400, fontStyle: st.font === 'italic' ? 'italic' : 'normal', fontSize: `${Math.max(12, Math.min(st.size, 16) * (4 / 3))}px`, color: `#${st.color}` }}
                >
                  {name}
                </span>
                {own ? (
                  <button type="button" className="rd-link" onClick={() => setStyle(role, null)}>
                    Reset
                  </button>
                ) : null}
              </legend>
              <div className="rd-style-grid">
                <Field label="Font">
                  <select value={own?.family ?? ''} onChange={(e) => setStyle(role, { family: e.target.value || undefined })}>
                    <option value="">Report font</option>
                    {FONT_FAMILIES.map((f) => (
                      <option key={f.family} value={f.family}>
                        {f.family}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Weight">
                  <select value={st.font} onChange={(e) => setStyle(role, e.target.value === 'italic' ? { italic: true, weight: undefined } : { italic: undefined, weight: e.target.value as 'regular' | 'bold' })}>
                    {WEIGHTS.map((w) => (
                      <option key={w.value} value={w.value}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Size (pt)">
                  <input type="number" min={MIN_TEXT_PT} max={72} step={0.5} value={own?.size ?? st.size} onChange={(e) => setStyle(role, { size: e.target.value === '' ? undefined : Math.max(MIN_TEXT_PT, Number(e.target.value)) })} />
                </Field>
                <Field label="Line (pt)">
                  <input type="number" min={st.size} max={96} step={0.5} value={own?.lineHeight ?? st.lineHeight} onChange={(e) => setStyle(role, { lineHeight: e.target.value === '' ? undefined : Number(e.target.value) })} />
                </Field>
                <Field label="Colour">
                  <span className="rd-color">
                    <select value={own?.color && !custom ? own.color : custom ? 'custom' : ''} onChange={(e) => setStyle(role, { color: e.target.value === 'custom' ? st.color : e.target.value || undefined })}>
                      <option value="">House</option>
                      {(Object.keys(COLOR_LABELS) as Array<keyof ThemeColors>).map((k) => (
                        <option key={k} value={k}>
                          {COLOR_LABELS[k]}
                        </option>
                      ))}
                      <option value="custom">Custom</option>
                    </select>
                    {custom ? <input type="color" aria-label={`Custom colour of ${name}`} value={`#${own!.color}`} onChange={(e) => setStyle(role, { color: e.target.value.slice(1).toUpperCase() })} /> : null}
                  </span>
                </Field>
              </div>
            </fieldset>
          );
        })}
      </div>
      <p className="rd-hint">Sizes are in points and never go below {MIN_TEXT_PT} pt (12 px). A line height is the exact distance between baselines.</p>
    </>
  );
}

function Colours() {
  const api = useDesigner();
  const theme = themeFor(api.def.theme);
  const series = api.def.theme?.series ?? HOUSE_SERIES;
  const setColor = (k: keyof ThemeColors, hex: string | undefined) => api.change(withPointerValue(api.def, `/theme/colors/${k}`, hex), { key: `/theme/colors/${k}` });
  return (
    <>
      <div className="rd-grid">
        {(Object.keys(COLOR_LABELS) as Array<keyof ThemeColors>).map((k) => (
          <Field key={k} label={COLOR_LABELS[k]}>
            <span className="rd-color">
              <input type="color" value={`#${theme.colors[k]}`} aria-label={COLOR_LABELS[k]} onChange={(e) => setColor(k, e.target.value.slice(1).toUpperCase())} />
              <code>#{theme.colors[k]}</code>
              {api.def.theme?.colors?.[k] ? (
                <button type="button" className="rd-link" onClick={() => setColor(k, undefined)}>
                  Reset
                </button>
              ) : null}
            </span>
          </Field>
        ))}
      </div>
      <Field label="Chart series, in order" hint="The first is also a waterfall's start and total; the fifth and sixth draw its rises and falls.">
        <span className="rd-color">
          {series.map((hex, i) => (
            <input
              key={i}
              type="color"
              aria-label={`Series colour ${i + 1}`}
              value={`#${hex}`}
              onChange={(e) => {
                const next = [...series];
                next[i] = e.target.value.slice(1).toUpperCase();
                api.change(withPointerValue(api.def, '/theme/series', next), { key: '/theme/series' });
              }}
            />
          ))}
          {api.def.theme?.series ? (
            <button type="button" className="rd-link" onClick={() => api.change(withPointerValue(api.def, '/theme/series', undefined))}>
              Reset
            </button>
          ) : null}
        </span>
      </Field>
    </>
  );
}

export function HeaderFooter() {
  const api = useDesigner();
  if (api.def.canvas === 'deck' || api.def.canvas === 'workbook')
    return (
      <div className="rd-builder">
        <TextInput pointer="/footer/left" label="Footer" rows={2} hint="Printed at the foot of every slide but a title or blank slide, with the slide number on the right." />
      </div>
    );
  return (
    <div className="rd-builder">
      <TextInput pointer="/header/left" label="Header, left" rows={1} hint="Blank prints the report's name." />
      <TextInput pointer="/header/right" label="Header, right" rows={1} />
      <TextInput pointer="/footer/left" label="Footer" rows={2} hint="Page x of y is printed on the right of every footer." />
    </div>
  );
}

export function NamedFormulas() {
  return (
    <ListEditor<NamedFormula>
      pointer="/names"
      label="Named formulas: worked out once and named anywhere in the report"
      addLabel="Add a named formula"
      itemLabel={(n) => n.label ?? n.name}
      make={() => ({ name: 'NEW_FIGURE', label: 'New figure', formula: '0' })}
      fromField={(c) => ({ name: (c.field ?? c.ref).replace(/[^A-Z0-9_]/gi, '_').toUpperCase(), label: c.label, formula: c.ref })}
      render={(p) => (
        <div className="rd-grid">
          <TextValue pointer={`${p}/name`} label="Name (capitals, digits and _)" />
          <TextValue pointer={`${p}/label`} label="Label" />
          <FormulaInput pointer={`${p}/formula`} label="Formula" formatPointer={`${p}/format`} />
          <FormatValue pointer={`${p}/format`} />
        </div>
      )}
    />
  );
}

export function Checks() {
  return (
    <ListEditor<CheckDef>
      pointer="/checks"
      label="Checks: a difference that should be zero"
      addLabel="Add a check"
      itemLabel={(c) => c.label || c.key}
      make={() => ({ key: 'NEW_CHECK', label: 'New tie-out', formula: '0', tolerance: 0.5 })}
      render={(p) => (
        <div className="rd-grid">
          <TextValue pointer={`${p}/key`} label="Key" />
          <TextValue pointer={`${p}/label`} label="Label" />
          <FormulaInput pointer={`${p}/formula`} label="Difference" formatPointer={`${p}/format`} hint="Such as statement.NAV_BS_NET_ASSETS - SUM(positions.MARKET_VALUE)." />
          <NumberValue pointer={`${p}/tolerance`} label="Ties within" min={0} step={0.01} placeholder="0.5" />
          <FormatValue pointer={`${p}/format`} />
        </div>
      )}
    />
  );
}
