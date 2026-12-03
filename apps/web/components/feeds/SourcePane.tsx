'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

/** Where a value sits on a page of the original document, in points from the top left of the page. */
export interface SourceBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  precision: 'cell' | 'row' | 'table';
}

interface LocationsResponse {
  tableId: string | null;
  headers: string[];
  pages: { page: number; width: number; height: number }[];
  locations: (SourceBox | null)[][];
}

interface RowsResponse {
  headers: string[];
  from: number;
  rowCount: number;
  rows: Record<string, string>[];
}

/**
 * What to point at: one cell (row and column), a whole column, a whole row, several cells, or a
 * place on the page given directly. Nothing shows the file as it is.
 */
export interface SourceTarget {
  /** The table of the file the row and column are in. Left out, the file's loaded table. */
  tableId?: string;
  row?: number;
  column?: string;
  /** Further cells pointed at with the first, such as the lines a figure adds up. */
  also?: { row: number; column?: string }[];
  label?: string;
  /** A place on the page given directly, as a stored value's lineage records it. */
  box?: SourceBox | null;
}

/** A value the reader took from the page, chosen on the page. */
export interface SourcePick {
  tableId: string;
  row: number;
  column: string;
}

const PRECISION_NOTE: Record<SourceBox['precision'], string> = {
  cell: 'The highlighted box is the value itself.',
  row: 'The reader boxed the row, not the value. The highlight covers the row.',
  table: 'The reader boxed only the table. The highlight covers the table.',
};

const WINDOW = 40;
const HIGHLIGHT = 'rgba(250, 204, 21, 0.35)';
const OUTLINE = '#ca8a04';
const MARK = 'rgba(46, 144, 250, 0.10)';
const MARK_LINE = 'rgba(46, 144, 250, 0.45)';
/** Space between pages in the scroll. */
const GAP = 12;
/** Pages this far outside the window are drawn ahead, so scrolling does not show blanks. */
const AHEAD = '800px 0px';

function isPdf(name: string) {
  return name.toLowerCase().endsWith('.pdf');
}

function isImage(name: string) {
  return /\.(png|jpe?g)$/i.test(name);
}

const cellStyle: CSSProperties = { padding: '3px 8px', borderBottom: '1px solid #eaecf0', fontSize: 12, whiteSpace: 'nowrap', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: 1.5 };

type PdfDocument = { numPages: number; getPage: (page: number) => Promise<any>; destroy?: () => Promise<void> };

/**
 * A stored file with the place a value was read from marked on it.
 *
 * A PDF is drawn page after page in one scrolling window, each page drawn as it
 * comes near the view. A box marks where the reader found the value pointed at,
 * and the window scrolls to it. With `marks`, every value read from those tables
 * is outlined faintly on the page, and choosing one calls `onPick`, so the screen
 * beside it can show the line it went to. A picture is drawn as one page. Any
 * other file (a spreadsheet, a CSV) is shown as the table that was read, with
 * the cell, column or row marked. The pane fills the width it is given, so it
 * can sit beside the work or in a drawer.
 */
export function SourcePane({
  instanceId,
  fileName,
  target,
  height = 520,
  /** Bump to make the pane read the file again, after another table is chosen. */
  revision = 0,
  marks,
  onPick,
}: {
  instanceId: string;
  fileName: string;
  target: SourceTarget | null;
  height?: number | string;
  revision?: number;
  /** Tables of the file whose read values are outlined on the page. */
  marks?: string[];
  onPick?: (pick: SourcePick) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLTableCellElement>(null);
  const pdfRef = useRef<PdfDocument | null>(null);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  /** The width each page was last drawn at, so a page is drawn again only when the width changes. */
  const drawn = useRef(new Map<number, number>());
  const tasks = useRef(new Map<number, { cancel: () => void; promise: Promise<unknown>; width: number }>());
  const [tables, setTables] = useState<Record<string, LocationsResponse | null>>({});
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [grid, setGrid] = useState<RowsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<{ page: number; width: number; height: number }[]>([]);
  const [visible, setVisible] = useState<Set<number>>(new Set());
  const [currentPage, setCurrentPage] = useState(1);
  const [viewWidth, setViewWidth] = useState(560);
  const [asTable, setAsTable] = useState(false);

  const viewable = isPdf(fileName) || isImage(fileName);
  const showPage = viewable && !asTable;
  /** '' is the file's loaded table. */
  const targetTable = target?.tableId || '';
  const markKey = (marks || []).join('|');
  const wantedTables = useMemo(() => [...new Set([targetTable, ...(marks || [])])], [targetTable, markKey]);

  // The pane takes the width of whatever holds it.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => setViewWidth(Math.max(240, Math.floor(frame.clientWidth) - 2));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  // The file is read again after another table is chosen for it.
  useEffect(() => {
    setTables({});
  }, [instanceId, revision]);

  // Where each value of each table asked about sits on the page.
  useEffect(() => {
    const missing = wantedTables.filter((table) => !(table in tables));
    if (!missing.length) return;
    let cancelled = false;
    Promise.all(missing.map(async (table) => {
      const query = table ? `?table=${encodeURIComponent(table)}` : '';
      const body = await fetch(`/api/feeds/position-file/${instanceId}/locations${query}`).then((response) => response.json()).catch(() => null);
      return [table, body && !body.error && body.locations?.length ? (body as LocationsResponse) : null] as const;
    })).then((found) => {
      if (!cancelled) setTables((current) => ({ ...current, ...Object.fromEntries(found) }));
    });
    return () => { cancelled = true; };
  }, [instanceId, wantedTables, tables]);

  useEffect(() => {
    if (!viewable) return;
    let cancelled = false;
    setError(null);
    (async () => {
      try {
        const response = await fetch(`/api/feeds/position-file/${instanceId}/file`);
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'The file could not be opened');
        const file = await response.arrayBuffer();
        if (!cancelled) setBytes(file);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'The file could not be opened');
      }
    })();
    return () => { cancelled = true; };
  }, [instanceId, viewable, revision]);

  // The rows around the one pointed at, for a file that is shown as its table.
  const wantedRow = target?.row;
  const windowStart = wantedRow === undefined ? 0 : Math.max(0, wantedRow - Math.floor(WINDOW / 3));
  useEffect(() => {
    if (showPage) return;
    let cancelled = false;
    const table = targetTable ? `&table=${encodeURIComponent(targetTable)}` : '';
    fetch(`/api/feeds/position-file/${instanceId}/rows?from=${windowStart}&count=${WINDOW}${table}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'The rows could not be read');
        if (!cancelled) setGrid(body);
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => { cancelled = true; };
  }, [instanceId, showPage, windowStart, revision, targetTable]);

  const located = tables[targetTable] ?? null;

  /** The boxes pointed at: the place given, or the cells of the table named. */
  const boxes: SourceBox[] = useMemo(() => {
    if (!target) return [];
    if (target.box) return [target.box];
    if (!located) return [];
    const columnIndex = target.column ? located.headers.indexOf(target.column) : -1;
    const at = (row: number, column?: string) => {
      const cells = located.locations[row];
      if (!cells) return null;
      const index = column ? located.headers.indexOf(column) : columnIndex;
      return (index >= 0 ? cells[index] : null) || cells.find(Boolean) || null;
    };
    if (target.row !== undefined) {
      return [at(target.row), ...(target.also || []).map((cell) => at(cell.row, cell.column))].filter(Boolean) as SourceBox[];
    }
    // A column with no row: the first place the reader found a value in that column.
    if (columnIndex < 0) return [];
    for (const row of located.locations) {
      if (row?.[columnIndex]) return [row[columnIndex]!];
    }
    return [];
  }, [target, located]);
  const first = boxes[0] || null;

  // Open the document: the size of every page, so the whole file can be laid out before any page is drawn.
  useEffect(() => {
    if (!bytes || !showPage) return;
    let cancelled = false;
    (async () => {
      try {
        if (isPdf(fileName)) {
          const { getDocumentProxy } = await import('unpdf');
          const pdf = (await getDocumentProxy(new Uint8Array(bytes.slice(0)))) as unknown as PdfDocument;
          if (cancelled) return;
          // Lay every page out at once at the first page's size, then put in each page's own size
          // (a landscape schedule, say) as they are read together. A long filing opens without waiting.
          const sizeOf = async (page: number) => {
            const view = (await pdf.getPage(page)).getViewport({ scale: 1 });
            return { page, width: view.width, height: view.height };
          };
          const first = await sizeOf(1);
          if (cancelled) return;
          pdfRef.current = pdf;
          drawn.current.clear();
          setRead(Array.from({ length: pdf.numPages }, (_, index) => ({ ...first, page: index + 1 })));
          const found = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => sizeOf(index + 1)));
          if (cancelled) return;
          if (found.some((size) => size.width !== first.width || size.height !== first.height)) {
            drawn.current.clear();
            setRead(found);
          }
        } else {
          const bitmap = await createImageBitmap(new Blob([bytes]));
          if (cancelled) return;
          pdfRef.current = null;
          drawn.current.clear();
          setRead([{ page: 1, width: bitmap.width, height: bitmap.height }]);
          bitmap.close();
        }
        setError(null);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'The file could not be read');
      }
    })();
    return () => { cancelled = true; };
  }, [bytes, fileName, showPage]);

  /** Each page's size in the units its boxes are measured in. A picture takes the size the reader reported for it. */
  const sizes = useMemo(() => {
    if (!isImage(fileName) || read.length !== 1) return read;
    const reported = Object.values(tables).flatMap((table) => table?.pages || []).find((page) => page.page === 1);
    return reported ? [{ page: 1, width: reported.width, height: reported.height }] : read;
  }, [read, tables, fileName]);

  const scaleOf = useCallback((page: number) => {
    const size = sizes.find((item) => item.page === page);
    return size ? viewWidth / size.width : 1;
  }, [sizes, viewWidth]);

  /** The top of each page in the scroll, in pixels. */
  const offsets = useMemo(() => {
    const out = new Map<number, number>();
    let top = 0;
    for (const size of sizes) {
      out.set(size.page, top);
      top += Math.round(size.height * (viewWidth / size.width)) + GAP;
    }
    return out;
  }, [sizes, viewWidth]);

  // Which pages are near the view: those are drawn, the rest wait.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !sizes.length || !showPage) return;
    const observer = new IntersectionObserver((entries) => {
      setVisible((current) => {
        const next = new Set(current);
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) next.add(page);
          else next.delete(page);
        }
        return next;
      });
    }, { root: frame, rootMargin: AHEAD });
    frame.querySelectorAll<HTMLElement>('[data-page]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [sizes, showPage, viewWidth]);

  // Draw each page near the view at the width shown, sharp on a high-density screen.
  useEffect(() => {
    if (!bytes || !sizes.length || !showPage) return;
    let cancelled = false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    (async () => {
      for (const page of [...visible].sort((a, b) => a - b)) {
        if (cancelled) return;
        if (drawn.current.get(page) === viewWidth) continue;
        const canvas = canvases.current.get(page);
        const context = canvas?.getContext('2d');
        if (!canvas || !context) continue;
        try {
          const pdf = pdfRef.current;
          if (pdf) {
            const pdfPage = await pdf.getPage(page);
            const viewport = pdfPage.getViewport({ scale: scaleOf(page) * ratio });
            // pdf.js refuses to draw on a canvas it is still drawing on. A draw at this width is let finish;
            // one at another width is cancelled first.
            const earlier = tasks.current.get(page);
            if (earlier?.width === viewWidth) continue;
            if (earlier) {
              earlier.cancel();
              await earlier.promise.catch(() => undefined);
            }
            if (cancelled) return;
            canvas.width = Math.round(viewport.width);
            canvas.height = Math.round(viewport.height);
            const task = pdfPage.render({ canvasContext: context, viewport } as any);
            tasks.current.set(page, { cancel: () => task.cancel(), promise: task.promise, width: viewWidth });
            try {
              await task.promise;
              drawn.current.set(page, viewWidth);
            } catch (err: any) {
              // A draw that was cancelled for a newer one is not a failure.
              if (err?.name !== 'RenderingCancelledException') throw err;
            } finally {
              if (tasks.current.get(page)?.promise === task.promise) tasks.current.delete(page);
            }
          } else {
            const bitmap = await createImageBitmap(new Blob([bytes]));
            if (cancelled) return;
            canvas.width = Math.round(viewWidth * ratio);
            canvas.height = Math.round(bitmap.height * ((viewWidth * ratio) / bitmap.width));
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close();
            drawn.current.set(page, viewWidth);
          }
        } catch (err: any) {
          if (!cancelled) setError(err?.message || 'A page could not be drawn');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [bytes, sizes, visible, viewWidth, showPage, scaleOf]);

  // Stop every draw when the file goes.
  useEffect(() => () => {
    for (const task of tasks.current.values()) task.cancel();
    void pdfRef.current?.destroy?.();
  }, [bytes]);

  // Scroll to the value pointed at, a third of the way down the window.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !showPage || !first || !sizes.length) return;
    const top = offsets.get(first.page);
    if (top === undefined) return;
    const scale = scaleOf(first.page);
    frame.scrollTo({
      top: Math.max(0, top + first.y * scale - frame.clientHeight / 3),
      left: Math.max(0, first.x * scale - frame.clientWidth / 2),
      behavior: 'smooth',
    });
  }, [first?.page, first?.x, first?.y, offsets, showPage, sizes.length]);

  // The page at the top third of the window is the page shown in the header.
  const onScroll = useCallback(() => {
    const frame = frameRef.current;
    if (!frame || !sizes.length) return;
    const line = frame.scrollTop + frame.clientHeight / 3;
    let page = sizes[0].page;
    for (const size of sizes) {
      if ((offsets.get(size.page) ?? 0) <= line) page = size.page;
    }
    setCurrentPage(page);
  }, [sizes, offsets]);

  const goToPage = (page: number) => {
    const top = offsets.get(page);
    if (top !== undefined) frameRef.current?.scrollTo({ top, behavior: 'smooth' });
  };

  useEffect(() => {
    if (!showPage) markRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [showPage, grid, target?.row, target?.column]);

  /** Every value read from the marked tables, by page, so each can be outlined and chosen. */
  const marked = useMemo(() => {
    const out = new Map<number, Array<SourceBox & SourcePick>>();
    for (const table of marks || []) {
      const found = tables[table];
      if (!found) continue;
      found.locations.forEach((cells, row) => cells?.forEach((cell, index) => {
        if (!cell) return;
        const list = out.get(cell.page) || [];
        list.push({ ...cell, tableId: table, row, column: found.headers[index] });
        out.set(cell.page, list);
      }));
    }
    return out;
  }, [marks, tables]);

  const pointing = Boolean(target && (target.box || target.row !== undefined || target.column));
  const anyLocated = Object.values(tables).some(Boolean) || Boolean(target?.box);
  const note = !pointing
    ? showPage ? (marked.size ? 'The original file. Each value the reader took is outlined; choose one to see the line it went to.' : 'The original file.') : 'The table read from the file.'
    : showPage
      ? first ? (target?.row === undefined && !target?.box ? 'The box marks the first value read for this column.' : `Page ${first.page}. ${PRECISION_NOTE[first.precision] || PRECISION_NOTE.cell}${boxes.length > 1 ? ` ${boxes.length} values are boxed: the figure adds them up.` : ''}`)
        : 'The reader did not report where this value is, so the page is shown without a highlight. Show the table to see the value as it was read.'
      : target?.row !== undefined && target.column ? 'The highlighted cell is the value as it was read.'
        : target?.column ? 'The highlighted column is where this field is read from.' : 'The highlighted row is the record as it was read.';

  let markPlaced = false;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, height, border: '1px solid var(--line, #eaecf0)', borderRadius: 8, background: 'Canvas', color: 'CanvasText', overflow: 'hidden' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid #eaecf0', flexWrap: 'wrap' }}>
        <b style={{ flex: 1, minWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }} title={fileName}>{fileName}</b>
        {showPage && sizes.length > 1 && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
            Page
            <select aria-label="Go to page" value={currentPage} onChange={(event) => goToPage(Number(event.target.value))} style={{ fontSize: 12 }}>
              {sizes.map((size) => <option key={size.page} value={size.page}>{size.page}</option>)}
            </select>
            of {sizes.length}
          </label>
        )}
        {viewable && (
          <button type="button" className="btn" aria-pressed={asTable} onClick={() => setAsTable((value) => !value)}>
            {asTable ? 'Show the page' : 'Show the table'}
          </button>
        )}
      </header>
      <div style={{ padding: '6px 12px', fontSize: 12, color: 'var(--ink-3, #475467)', borderBottom: '1px solid #eaecf0' }}>
        {target?.label && <b style={{ color: 'CanvasText' }}>{target.label}. </b>}
        {note}
        {showPage && pointing && !anyLocated && ' This file was read without positions.'}
      </div>
      <div ref={frameRef} onScroll={onScroll} style={{ flex: 1, overflow: 'auto', minHeight: 0, background: showPage ? '#f2f4f7' : undefined }}>
        {error && <p role="alert" style={{ color: '#b42318', padding: 12, margin: 0 }}>{error}</p>}
        {showPage && (!bytes || !sizes.length) && !error && <p style={{ padding: 12, margin: 0 }}>Opening the file…</p>}
        {showPage && bytes && sizes.length > 0 && (
          <div style={{ width: viewWidth, display: 'grid', gap: GAP }}>
            {sizes.map((size) => {
              const scale = viewWidth / size.width;
              const pageHeight = Math.round(size.height * scale);
              const pageMarks = marked.get(size.page) || [];
              const pageBoxes = boxes.filter((box) => box.page === size.page);
              return (
                <div key={size.page} data-page={size.page} aria-label={`Page ${size.page}`} style={{ position: 'relative', width: viewWidth, height: pageHeight, background: '#fff', boxShadow: '0 1px 2px rgba(16,24,40,0.12)', lineHeight: 0 }}>
                  <canvas
                    ref={(element) => {
                      if (element) canvases.current.set(size.page, element);
                      else canvases.current.delete(size.page);
                    }}
                    style={{ width: viewWidth, height: pageHeight, display: 'block' }}
                  />
                  {pageMarks.map((mark) => (
                    <button
                      key={`${mark.tableId}-${mark.row}-${mark.column}`}
                      type="button"
                      title={onPick ? `Read from here: ${mark.column}. Choose to see the line it went to.` : `Read from here: ${mark.column}`}
                      aria-label={`Value read for ${mark.column}, page ${size.page}`}
                      onClick={onPick ? () => onPick({ tableId: mark.tableId, row: mark.row, column: mark.column }) : undefined}
                      style={{
                        position: 'absolute',
                        left: mark.x * scale - 1,
                        top: mark.y * scale - 1,
                        width: mark.w * scale + 2,
                        height: mark.h * scale + 2,
                        padding: 0,
                        border: `1px solid ${MARK_LINE}`,
                        background: MARK,
                        borderRadius: 2,
                        cursor: onPick ? 'pointer' : 'default',
                        pointerEvents: onPick ? 'auto' : 'none',
                      }}
                    />
                  ))}
                  {pageBoxes.map((box, index) => (
                    <div
                      key={`box-${index}`}
                      aria-label="Where this value was read"
                      style={{
                        position: 'absolute',
                        left: box.x * scale - 2,
                        top: box.y * scale - 2,
                        width: box.w * scale + 4,
                        height: box.h * scale + 4,
                        background: HIGHLIGHT,
                        outline: `2px solid ${OUTLINE}`,
                        borderRadius: 2,
                        pointerEvents: 'none',
                      }}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
        {!showPage && !grid && !error && <p style={{ padding: 12, margin: 0 }}>Reading the rows…</p>}
        {!showPage && grid && (
          grid.headers.length === 0 ? (
            <p style={{ padding: 12, margin: 0 }}>Nothing was read from this file.</p>
          ) : (
            <table style={{ borderCollapse: 'collapse', minWidth: '100%' }}>
              <thead>
                <tr>
                  <th style={{ ...cellStyle, position: 'sticky', top: 0, left: 0, zIndex: 2, background: '#f9fafb', color: '#667085', fontWeight: 500, textAlign: 'right' }}>Row</th>
                  {grid.headers.map((header) => {
                    const on = target?.column === header;
                    return (
                      <th key={header} title={header} style={{ ...cellStyle, position: 'sticky', top: 0, zIndex: 1, textAlign: 'left', fontWeight: 600, background: on ? '#fef08a' : '#f9fafb', boxShadow: on ? `inset 0 -2px 0 ${OUTLINE}` : undefined }}>
                        {header}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {grid.rows.map((row, index) => {
                  const number = grid.from + index;
                  const rowOn = target?.row === number || Boolean(target?.also?.some((cell) => cell.row === number));
                  return (
                    <tr key={number}>
                      <td style={{ ...cellStyle, position: 'sticky', left: 0, background: rowOn ? '#fef08a' : '#f9fafb', color: '#667085', textAlign: 'right' }}>{number + 1}</td>
                      {grid.headers.map((header) => {
                        const columnOn = target?.column === header;
                        const cellOn = target?.row !== undefined ? rowOn && (columnOn || !target?.column) : columnOn;
                        const exact = rowOn && columnOn;
                        // Scroll to the cell itself, or to the first cell of a marked column or row.
                        const firstCell = cellOn && !markPlaced && (exact || target?.row === undefined || !target?.column);
                        if (firstCell) markPlaced = true;
                        return (
                          <td
                            key={header}
                            ref={firstCell ? markRef : undefined}
                            title={row[header]}
                            aria-label={exact ? 'Where this value was read' : undefined}
                            style={{ ...cellStyle, background: cellOn ? HIGHLIGHT : undefined, outline: exact ? `2px solid ${OUTLINE}` : undefined, outlineOffset: exact ? -2 : undefined }}
                          >
                            {row[header]}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        )}
        {!showPage && grid && grid.rowCount > grid.rows.length && (
          <p style={{ padding: '6px 12px', margin: 0, fontSize: 12, color: '#667085' }}>
            Rows {grid.from + 1} to {grid.from + grid.rows.length} of {grid.rowCount.toLocaleString()}.
          </p>
        )}
      </div>
    </div>
  );
}
