'use client';

/**
 * The property rail: what the selected band or setting is, and everything about it
 * that can be changed. Tables and charts open their builders; the template's settings
 * open the theme and font designer, the header and footer, named formulas and checks.
 */
import { atPointer } from '@/lib/report-builder';
import { SLIDE_MASTERS, type BandDef, type FrameDef } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { bandAt, barsToChart, cardFor, duplicateBand, fieldFormula, isFramePointer, KIND_LABEL, moveBand, removeBand, replaceBand, snapFrame, splitPointer } from '@tapestrai/graphql/src/lib/report-engine/edit';
import { SETTINGS, useDesigner } from './context';
import { ChartBuilder } from './ChartBuilder';
import { CheckValueDefault, Field, FormatValue, FormulaInput, ListEditor, NumberValue, SelectValue, TextInput, TextValue, withPointerValue } from './inputs';
import { Checks, HeaderFooter, NamedFormulas, PageAndTheme } from './ThemeDesigner';
import { QuerySelect, TableBuilder } from './TableBuilder';

/** The query whose rows are in scope at a pointer: the nearest repeat around it. */
export function rowsInScope(def: Parameters<typeof bandAt>[0], pointer: string): string | undefined {
  const parts = pointer.split('/').filter(Boolean);
  let found: string | undefined;
  for (let i = 2; i <= parts.length; i += 2) {
    const b = bandAt(def, `/${parts.slice(0, i).join('/')}`);
    if (b?.kind === 'repeat' && i < parts.length) found = b.over;
  }
  return found;
}

const TITLES: Record<string, string> = {
  [SETTINGS.page]: 'Page and theme',
  [SETTINGS.header]: 'Header and footer',
  [SETTINGS.names]: 'Named formulas',
  [SETTINGS.checks]: 'Checks',
};

export function Properties({ selection }: { selection: string | null }) {
  const api = useDesigner();
  if (!selection) return <p className="rd-hint">Select a block on the page or in the outline to change it, or choose Page and theme to set fonts, styles and colours.</p>;
  if (TITLES[selection])
    return (
      <div className="rd-props">
        <h3 className="rd-props-title">{selection === SETTINGS.page && api.def.canvas !== 'document' ? (api.def.canvas === 'deck' ? 'Slides and theme' : 'Workbook and theme') : selection === SETTINGS.header && api.def.canvas !== 'document' ? 'Footer' : TITLES[selection]}</h3>
        {selection === SETTINGS.page ? <PageAndTheme /> : selection === SETTINGS.header ? <HeaderFooter /> : selection === SETTINGS.names ? <NamedFormulas /> : <Checks />}
      </div>
    );
  if (isFramePointer(selection)) return <FrameProperties pointer={selection} />;
  const band = bandAt(api.def, selection);
  if (!band) return <p className="rd-hint">That block is no longer in the template. Select another.</p>;
  const { container, index } = splitPointer(selection);
  const siblings = (atPointer(api.def, container) as BandDef[]).length;
  const rowsOf = rowsInScope(api.def, selection);
  return (
    <div className="rd-props">
      <div className="rd-props-head">
        <h3 className="rd-props-title">{KIND_LABEL[band.kind]}</h3>
        <span className="rd-item-actions">
          <button type="button" className="rd-icon" disabled={index === 0} aria-label="Move up" onClick={() => api.change(moveBand(api.def, selection, container, index - 1).def, { select: `${container}/${index - 1}` })}>
            ↑
          </button>
          <button type="button" className="rd-icon" disabled={index >= siblings - 1} aria-label="Move down" onClick={() => api.change(moveBand(api.def, selection, container, index + 2).def, { select: `${container}/${index + 1}` })}>
            ↓
          </button>
          <button type="button" className="btn" onClick={() => {
            const d = duplicateBand(api.def, selection);
            api.change(d.def, { select: d.pointer });
          }}>
            Duplicate
          </button>
          <button type="button" className="btn" onClick={() => api.change(removeBand(api.def, selection), { select: null })}>
            Delete
          </button>
        </span>
      </div>
      {rowsOf ? <p className="rd-hint">Inside “For each row of {rowsOf}”: a field of {rowsOf} names that row’s value.</p> : null}
      <BandProperties pointer={selection} band={band} rowsOf={rowsOf} />
    </div>
  );
}

const MASTER_LABELS: Record<(typeof SLIDE_MASTERS)[number], string> = {
  content: 'Content: title, rule, footer and number',
  title: 'Title: the title large on the accent colour',
  section: 'Section: a divider with a bar at the left',
  blank: 'Blank: no title, footer or number',
};

/** A frame on a slide: where it sits, how it handles text that does not fit, and its block. */
function FrameProperties({ pointer }: { pointer: string }) {
  const api = useDesigner();
  const frame = atPointer(api.def, pointer) as FrameDef | undefined;
  if (!frame) return <p className="rd-hint">That frame is no longer on the slide. Select another.</p>;
  const { container, index } = splitPointer(pointer);
  const frames = atPointer(api.def, container) as FrameDef[];
  const reorder = (to: number) => {
    const next = [...frames];
    const [f] = next.splice(index, 1);
    next.splice(to, 0, f);
    api.change(withPointerValue(api.def, container, next), { select: `${container}/${to}` });
  };
  const duplicate = () => {
    const copy = { ...JSON.parse(JSON.stringify(frame)), ...snapFrame({ x: frame.x + 16, y: frame.y + 16, w: frame.w, h: frame.h }, api.def.page.width, api.def.page.height) };
    api.change(withPointerValue(api.def, container, [...frames, copy]), { select: `${container}/${frames.length}` });
  };
  const rowsOf = rowsInScope(api.def, `${pointer}/block`);
  const isTable = frame.block.kind === 'table';
  return (
    <div className="rd-props">
      <div className="rd-props-head">
        <h3 className="rd-props-title">Frame · {KIND_LABEL[frame.block.kind]}</h3>
        <span className="rd-item-actions">
          <button type="button" className="btn" disabled={index === 0} onClick={() => reorder(index - 1)} title="Draw this frame under the one before it">
            Send back
          </button>
          <button type="button" className="btn" disabled={index >= frames.length - 1} onClick={() => reorder(index + 1)} title="Draw this frame over the one after it">
            Bring forward
          </button>
          <button type="button" className="btn" onClick={duplicate}>
            Duplicate
          </button>
          <button type="button" className="btn" onClick={() => api.change(removeBand(api.def, pointer), { select: container.replace(/\/frames$/, '') })}>
            Delete
          </button>
        </span>
      </div>
      <TextValue pointer={`${pointer}/name`} label="Name in the outline" placeholder="From what it holds" />
      <div className="rd-frame-box">
        <NumberValue pointer={`${pointer}/x`} label="Left (pt)" min={0} max={api.def.page.width} step={4} />
        <NumberValue pointer={`${pointer}/y`} label="Top (pt)" min={0} max={api.def.page.height} step={4} />
        <NumberValue pointer={`${pointer}/w`} label="Width (pt)" min={24} max={api.def.page.width} step={4} />
        <NumberValue pointer={`${pointer}/h`} label="Height (pt)" min={16} max={api.def.page.height} step={4} />
      </div>
      <SelectValue
        pointer={`${pointer}/overflow`}
        label="When it does not fit"
        blank={isTable ? 'Continue onto another slide (a table)' : 'Shrink the text, never below 9 pt'}
        options={[
          { value: 'shrink', label: 'Shrink the text, never below 9 pt' },
          ...(isTable ? [{ value: 'continue' as const, label: 'Continue onto another slide' }] : []),
          { value: 'fail', label: 'Count it on the Checks tab' },
        ]}
      />
      <p className="rd-hint">Drag the frame on the slide to move it, or its handles to size it. Positions snap to 4 pt.</p>
      <BandProperties pointer={`${pointer}/block`} band={frame.block as BandDef} rowsOf={rowsOf} />
    </div>
  );
}

function BandProperties({ pointer, band, rowsOf }: { pointer: string; band: BandDef; rowsOf?: string }) {
  const api = useDesigner();
  switch (band.kind) {
    case 'sheet':
      return (
        <div className="rd-builder">
          <TextInput pointer={`${pointer}/name`} label="Sheet name" rows={1} rowsOf={rowsOf} hint="Up to 31 characters, none of \ / ? * [ ] or :. Inside For each row…, a field makes one sheet per row: {{ entity_name }}." />
          <CheckValueDefault pointer={`${pointer}/freezeHeader`} label="Keep the first table's header in view when scrolling" def />
          <Field label="Tab colour">
            <span className="rd-color">
              <input type="color" aria-label="Tab colour" value={`#${band.tabColor ?? 'FFFFFF'}`} onChange={(e) => api.change(withPointerValue(api.def, `${pointer}/tabColor`, e.target.value.slice(1).toUpperCase()), { key: `${pointer}/tabColor` })} />
              {band.tabColor ? (
                <button type="button" className="rd-link" onClick={() => api.change(withPointerValue(api.def, `${pointer}/tabColor`, undefined))}>
                  None
                </button>
              ) : (
                <span className="rd-hint">None</span>
              )}
            </span>
          </Field>
          <p className="rd-hint">Blocks go down the sheet in order with a blank row between. Totals and columns worked out from other columns are written as Excel formulas.</p>
        </div>
      );
    case 'slide':
      return (
        <div className="rd-builder">
          <TextInput pointer={`${pointer}/title`} label="Title" rows={1} rowsOf={rowsOf} hint="A field is written {{ formula }}: {{ SUBJECT_NAME }}: summary." />
          <SelectValue pointer={`${pointer}/master`} label="Layout" options={SLIDE_MASTERS.map((m) => ({ value: m, label: MASTER_LABELS[m] }))} />
          {band.master === 'title' || band.master === 'section' ? <TextInput pointer={`${pointer}/subtitle`} label="Subtitle" rows={1} rowsOf={rowsOf} /> : null}
          <Field label="Frames">
            <span className="rd-static">
              {band.frames.length ? `${band.frames.length} on this slide; select one in the outline or on the slide.` : 'None yet: drag a block from Insert onto the slide.'}
            </span>
          </Field>
        </div>
      );
    case 'heading':
      return (
        <div className="rd-builder">
          <TextInput pointer={`${pointer}/text`} label="Text" rows={1} rowsOf={rowsOf} />
          <Field label="Level">
            <select value={band.level === 1 ? '1' : '2'} onChange={(e) => api.change(replaceBand(api.def, pointer, { ...band, level: e.target.value === '1' ? 1 : 2 }))}>
              <option value="1">Title</option>
              <option value="2">Section heading</option>
            </select>
          </Field>
        </div>
      );
    case 'paragraph':
      return (
        <div className="rd-builder">
          <TextInput pointer={`${pointer}/text`} label="Text" rows={6} rowsOf={rowsOf} hint="A field is written {{ formula | format }}; drag one in from Fields." />
          <SelectValue
            pointer={`${pointer}/tone`}
            label="Style"
            blank="Body text"
            options={[
              { value: 'muted', label: 'Muted text' },
              { value: 'note', label: 'Note' },
            ]}
          />
        </div>
      );
    case 'kpis':
      return (
        <ListEditor<{ label: string; value: string; format?: string }>
          pointer={`${pointer}/items`}
          label="Cards, left to right"
          addLabel="Add a card"
          itemLabel={(it) => it.label || 'Card'}
          make={() => ({ label: 'Figure', value: 'AS_OF', format: 'date' })}
          fromField={(c) => cardFor(api.def, c, rowsOf)}
          minItems={1}
          render={(p) => (
            <div className="rd-grid">
              <TextValue pointer={`${p}/label`} label="Label" />
              <FormulaInput pointer={`${p}/value`} label="Figure" rowsOf={rowsOf} formatPointer={`${p}/format`} />
              <FormatValue pointer={`${p}/format`} />
            </div>
          )}
        />
      );
    case 'lines':
      return (
        <div className="rd-builder">
          <TextInput pointer={`${pointer}/caption`} label="Caption" rows={1} />
          <TextValue pointer={`${pointer}/columnHeader`} label="Column header" />
          <ListEditor<{ label: string; value: string; format?: string; kind?: string }>
            pointer={`${pointer}/lines`}
            label="Lines, top to bottom"
            addLabel="Add a line"
            itemLabel={(l) => l.label || 'Line'}
            make={() => ({ label: 'Line', value: '0', format: 'usd_m' })}
            fromField={(c) => ({ label: c.label.replace(/^.*: /, ''), value: fieldFormula(c, rowsOf), format: 'usd_m' })}
            minItems={1}
            render={(p) => (
              <div className="rd-grid">
                <TextValue pointer={`${p}/label`} label="Label" />
                <FormulaInput pointer={`${p}/value`} label="Figure" rowsOf={rowsOf} formatPointer={`${p}/format`} />
                <FormatValue pointer={`${p}/format`} />
                <SelectValue
                  pointer={`${p}/kind`}
                  label="Line"
                  blank="Plain"
                  options={[
                    { value: 'subtotal', label: 'Subtotal' },
                    { value: 'total', label: 'Total' },
                  ]}
                />
              </div>
            )}
          />
          <TextInput pointer={`${pointer}/empty`} label="When no figure is on file, print" rows={1} />
        </div>
      );
    case 'table':
      return <TableBuilder pointer={pointer} />;
    case 'chart':
      return <ChartBuilder pointer={pointer} />;
    case 'bars':
      return (
        <div className="rd-builder">
          <p className="rd-hint">An earlier kind of bar chart. Turn it into a chart to use the chart builder: several series, stacking, colours and other chart types.</p>
          <button type="button" className="btn btn-primary" onClick={() => api.change(replaceBand(api.def, pointer, barsToChart(band)))}>
            Turn into a chart
          </button>
          <TextInput pointer={`${pointer}/caption`} label="Caption" rows={1} />
          <QuerySelect pointer={`${pointer}/from`} />
          <FormulaInput pointer={`${pointer}/group`} label="Bar for each" rowsOf={band.from} />
          <FormulaInput pointer={`${pointer}/value`} label="Length of each bar" rowsOf={band.from} formatPointer={`${pointer}/format`} />
          <FormatValue pointer={`${pointer}/format`} />
        </div>
      );
    case 'check':
      return (
        <div className="rd-builder">
          <SelectValue pointer={`${pointer}/key`} label="Check" blank="Choose a check" options={(api.def.checks ?? []).map((c) => ({ value: c.key, label: c.label }))} />
          <p className="rd-hint">Prints whether the check ties. Add or change checks under Checks in the outline.</p>
        </div>
      );
    case 'when':
      return (
        <div className="rd-builder">
          <FormulaInput pointer={`${pointer}/test`} label="Show what is inside only when" rowsOf={rowsOf} hint="Such as COUNT(positions) > 0. Drag blocks into it in the outline." />
        </div>
      );
    case 'repeat':
      return (
        <div className="rd-builder">
          <QuerySelect pointer={`${pointer}/over`} label="Once for each row of" />
          <ListEditor<{ by: string; dir?: 'asc' | 'desc' }>
            pointer={`${pointer}/sort`}
            label="In the order of"
            addLabel="Add a sort"
            itemLabel={(s) => s.by || 'Sort'}
            make={() => ({ by: 'entity_name' })}
            render={(p) => (
              <div className="rd-grid">
                <FormulaInput pointer={`${p}/by`} label="By" rowsOf={band.over} />
                <SelectValue pointer={`${p}/dir`} label="Direction" blank="Ascending" options={[{ value: 'desc', label: 'Descending' }]} />
              </div>
            )}
          />
          <p className="rd-hint">Inside, each row is the record its queries read from. Drag blocks into it in the outline.</p>
        </div>
      );
    case 'pagebreak':
      return (
        <Field label="Page break">
          <span className="rd-static">What follows starts on a new page.</span>
        </Field>
      );
  }
}
