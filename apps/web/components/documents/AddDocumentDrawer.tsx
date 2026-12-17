'use client';

import { useEffect, useState } from 'react';
import { EntityLinksEditor, type DocumentTypeRow, type EntityLink } from './shared';

/**
 * Add a document, in a panel that slides in beside the page so the library stays in view.
 * Stores the file, links the records it is about, and queues it to be read.
 */
export function AddDocumentDrawer({ types, entities, error: given, onClose, onAdded }: {
  types: DocumentTypeRow[];
  /** Records to link from the start (arriving from a record's Documents tab). */
  entities: EntityLink[];
  error?: string;
  onClose: () => void;
  onAdded: (notice: string) => void;
}) {
  const active = types.filter((type) => type.isActive);
  const [file, setFile] = useState<File | null>(null);
  const [typeId, setTypeId] = useState(active[0]?.id || '');
  const [title, setTitle] = useState('');
  const [documentDate, setDocumentDate] = useState('');
  const [tags, setTags] = useState('');
  const [links, setLinks] = useState<EntityLink[]>(entities);
  const [error, setError] = useState(given || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!typeId && active[0]) setTypeId(active[0].id);
  }, [active, typeId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const upload = async () => {
    if (!file) return setError('Choose a file to add.');
    if (!typeId) return setError('Choose a document type.');
    setSaving(true);
    setError('');
    const form = new FormData();
    form.set('file', file);
    form.set('typeId', typeId);
    form.set('title', title);
    form.set('documentDate', documentDate);
    form.set('tags', tags);
    form.set('entities', JSON.stringify(links.map((link) => ({ entityId: link.entityId, role: link.role }))));
    try {
      const response = await fetch('/api/documents', { method: 'POST', body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) setError(body.error || 'The document could not be added.');
      else onAdded(body.duplicate ? `That file is already here as "${body.title}".` : `"${body.title}" was added and is waiting to be read.`);
    } catch {
      setError('The document could not be sent. Check the connection and try again.');
    }
    setSaving(false);
  };

  return (
    <div className="dw-scrim" onMouseDown={onClose}>
      <form
        className="dw-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Add a document"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          upload();
        }}
      >
        <div className="dw-drawerhead">
          <h2>Add a document</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        <section className="dw-sec">
          <h3>File</h3>
          <input type="file" aria-label="File" accept=".pdf,.html,.htm,.txt,.md,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.docx,.doc" onChange={(event) => setFile(event.target.files?.[0] || null)} />
          <p className="dw-meta">A PDF, an HTML file or a text file, up to 50 MB. A scan, a picture of a page or a Word file is read by the outside reader when one is set up.</p>
        </section>
        <section className="dw-sec">
          <h3>What it is</h3>
          <label className="dw-field">
            <span>Document type</span>
            <select className="text-input" value={typeId} onChange={(event) => setTypeId(event.target.value)}>
              {active.map((type) => <option key={type.id} value={type.id}>{type.typeName}</option>)}
            </select>
          </label>
          <label className="dw-field">
            <span>Title (optional)</span>
            <input className="text-input" value={title} placeholder="Taken from the document when left blank" onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="dw-field">
            <span>Document date (optional)</span>
            <input className="text-input" type="date" value={documentDate} onChange={(event) => setDocumentDate(event.target.value)} />
          </label>
          <label className="dw-field">
            <span>Tags (optional, separated by commas)</span>
            <input className="text-input" value={tags} placeholder="revolver, 2022 vintage" onChange={(event) => setTags(event.target.value)} />
          </label>
        </section>
        <section className="dw-sec">
          <h3>Records it is about</h3>
          <EntityLinksEditor links={links} saveLabel="Add document" onChange={setLinks} />
        </section>
        {error && <div role="alert" className="dw-alert">{error}</div>}
        <div className="dw-drawerfoot">
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Adding…' : 'Add document'}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
