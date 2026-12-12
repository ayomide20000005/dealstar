import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import type { DeckAttachment } from '../../shared/protocol';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface DeckViewerModalProps {
  deck: DeckAttachment;
  fetchDeckBytes: (deck: DeckAttachment) => Promise<ArrayBuffer>;
  onClose: () => void;
}

function isPdf(deck: DeckAttachment): boolean {
  return (
    deck.contentType === 'application/pdf' ||
    deck.filename.toLowerCase().endsWith('.pdf')
  );
}

export function DeckViewerModal({
  deck,
  fetchDeckBytes,
  onClose,
}: DeckViewerModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [docxHtml, setDocxHtml] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const blockKeys = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (key === 's' || key === 'p' || key === 'c' || key === 'u')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const blockAction = (e: Event) => {
      e.preventDefault();
    };
    const handleOffline = () => {
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
      setDocxHtml(null);
      onClose();
    };

    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('copy', blockAction, true);
    document.addEventListener('cut', blockAction, true);
    return () => {
      window.removeEventListener('keydown', blockKeys, true);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('copy', blockAction, true);
      document.removeEventListener('cut', blockAction, true);
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    async function load() {
      setLoading(true);
      setError(null);
      setDocxHtml(null);
      setPageCount(0);

      try {
        const buffer = await fetchDeckBytes(deck);
        if (cancelled) return;

        if (isPdf(deck)) {
          loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(buffer),
          });
          const pdfDoc = await loadingTask.promise;
          if (cancelled) {
            await loadingTask.destroy();
            return;
          }

          setPageCount(pdfDoc.numPages);
          setLoading(false);

          const host = containerRef.current;
          if (!host) return;
          host.innerHTML = '';

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const containerWidth = Math.max(host.clientWidth - 24, 280);

          for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
            if (cancelled) break;
            const page = await pdfDoc.getPage(pageNum);
            const baseViewport = page.getViewport({ scale: 1 });
            const scale = Math.min(containerWidth / baseViewport.width, 1.8);
            const viewport = page.getViewport({ scale });

            const canvas = document.createElement('canvas');
            canvas.className = 'viewer-canvas';
            canvas.width = Math.floor(viewport.width * dpr);
            canvas.height = Math.floor(viewport.height * dpr);
            canvas.style.width = `${Math.floor(viewport.width)}px`;
            canvas.style.height = `${Math.floor(viewport.height)}px`;
            canvas.setAttribute('draggable', 'false');
            canvas.oncontextmenu = (ev) => ev.preventDefault();

            const ctx = canvas.getContext('2d');
            if (!ctx) continue;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            host.appendChild(canvas);
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          }
        } else {
          const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
          if (cancelled) return;
          setDocxHtml(result.value || '<p>Empty document.</p>');
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Document is no longer available.'
          );
          setLoading(false);
        }
      }
    }

    load();

    return () => {
      cancelled = true;
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [deck, fetchDeckBytes]);

  return (
    <div
      className="modal-backdrop viewer-protected"
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      role="dialog"
      aria-modal="true"
      aria-label={deck.filename}
    >
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <span className="modal-title">{deck.filename}</span>
            <span className="viewer-badge">
              View only{pageCount > 0 ? ` · ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}` : ''}
            </span>
          </div>
          <button type="button" className="deck-btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="viewer-body">
          {loading && (
            <div className="viewer-state">
              <span className="spinner" aria-hidden="true" />
              <p>Loading document…</p>
            </div>
          )}

          {error && (
            <div className="viewer-state viewer-error">
              <p>{error}</p>
            </div>
          )}

          {isPdf(deck) ? (
            <div ref={containerRef} className="viewer-pages" />
          ) : (
            docxHtml !== null && (
              <div
                className="viewer-docx"
                dangerouslySetInnerHTML={{ __html: docxHtml }}
              />
            )
          )}
        </div>
      </div>
    </div>
  );
}
