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

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2];

function isPdf(deck: DeckAttachment): boolean {
  return (
    deck.contentType === 'application/pdf' ||
    deck.filename.toLowerCase().endsWith('.pdf')
  );
}

function getWatermarkText(): string {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;
  return `Dealstar · View Only · ${stamp}`;
}

function drawWatermark(
  ctx: CanvasRenderingContext2D,
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  text: string
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const fontSize = Math.max(12, Math.min(20, Math.round(cssWidth * 0.028)));
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.fillStyle = 'rgba(17, 17, 17, 0.085)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const stepX = Math.max(240, cssWidth * 0.55);
  const stepY = Math.max(160, cssHeight * 0.34);

  for (let y = stepY * 0.4; y < cssHeight + stepY; y += stepY) {
    for (let x = stepX * 0.3; x < cssWidth + stepX; x += stepX) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-Math.PI / 7);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}

export function DeckViewerModal({
  deck,
  fetchDeckBytes,
  onClose,
}: DeckViewerModalProps) {
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoomIndex, setZoomIndex] = useState(1); // 100%
  const [docxHtml, setDocxHtml] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pagesHostRef = useRef<HTMLDivElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const watermarkTextRef = useRef<string>(getWatermarkText());

  const zoom = ZOOM_STEPS[zoomIndex];

  useEffect(() => {
    const blockKeys = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (
        (e.ctrlKey || e.metaKey) &&
        (key === 's' || key === 'p' || key === 'c' || key === 'u')
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const blockAction = (e: Event) => {
      e.preventDefault();
    };
    const handleOffline = () => {
      if (pagesHostRef.current) {
        pagesHostRef.current.innerHTML = '';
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

  // Step 1: Load document bytes once
  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    watermarkTextRef.current = getWatermarkText();

    async function loadDocument() {
      setLoading(true);
      setError(null);
      setDocxHtml(null);
      setPageCount(0);
      setCurrentPage(1);
      setZoomIndex(1);
      pdfDocRef.current = null;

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
          pdfDocRef.current = pdfDoc;
          setPageCount(pdfDoc.numPages);
          setLoading(false);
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

    loadDocument();

    return () => {
      cancelled = true;
      pdfDocRef.current = null;
      if (pagesHostRef.current) {
        pagesHostRef.current.innerHTML = '';
      }
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [deck, fetchDeckBytes]);

  // Step 2: Render PDF pages at current zoom with proper HiDPI transform + diagonal watermark
  useEffect(() => {
    if (loading || !isPdf(deck)) return;
    const pdfDoc = pdfDocRef.current;
    const host = pagesHostRef.current;
    const body = bodyRef.current;
    if (!pdfDoc || !host || !body) return;

    let cancelled = false;
    const activeTasks: Array<{ cancel: () => void }> = [];
    let observer: IntersectionObserver | null = null;

    async function renderPages() {
      if (!pdfDoc || !host || !body) return;
      setRendering(true);

      // Wait one animation frame so layout dimensions are settled
      await new Promise((r) => window.requestAnimationFrame(r));
      if (cancelled) return;

      host.innerHTML = '';
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const availableWidth = Math.max(body.clientWidth - 24, 260);
      const maxFitWidth = Math.min(availableWidth, 820);
      const watermark = watermarkTextRef.current;

      const pageElements: HTMLElement[] = [];

      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        if (cancelled) break;
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) break;

        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = maxFitWidth / baseViewport.width;
        const viewport = page.getViewport({ scale: fitScale * zoom });

        const cssWidth = Math.floor(viewport.width);
        const cssHeight = Math.floor(viewport.height);

        const wrap = document.createElement('div');
        wrap.className = 'viewer-page-wrap';
        wrap.dataset.page = String(pageNum);

        const canvas = document.createElement('canvas');
        canvas.className = 'viewer-canvas';
        canvas.width = Math.floor(cssWidth * dpr);
        canvas.height = Math.floor(cssHeight * dpr);
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
        canvas.setAttribute('draggable', 'false');
        canvas.oncontextmenu = (ev) => ev.preventDefault();

        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

        wrap.appendChild(canvas);
        host.appendChild(wrap);
        pageElements.push(wrap);

        const renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        activeTasks.push(renderTask);

        try {
          await renderTask.promise;
          if (!cancelled) {
            drawWatermark(ctx, cssWidth, cssHeight, dpr, watermark);
          }
        } catch {
          // Cancelled during zoom/unmount
        }
      }

      if (!cancelled) {
        setRendering(false);
        observer = new IntersectionObserver(
          (entries) => {
            let bestPage: number | null = null;
            let bestRatio = 0;
            for (const entry of entries) {
              if (entry.isIntersecting && entry.intersectionRatio >= bestRatio) {
                bestRatio = entry.intersectionRatio;
                const p = Number((entry.target as HTMLElement).dataset.page);
                if (!Number.isNaN(p)) bestPage = p;
              }
            }
            if (bestPage !== null) {
              setCurrentPage(bestPage);
            }
          },
          { root: body, threshold: [0.25, 0.5, 0.75] }
        );
        pageElements.forEach((el) => observer?.observe(el));
      }
    }

    void renderPages();

    return () => {
      cancelled = true;
      activeTasks.forEach((t) => {
        try {
          t.cancel();
        } catch {
          // Ignore
        }
      });
      observer?.disconnect();
    };
  }, [loading, deck, zoom]);

  const canZoomOut = zoomIndex > 0;
  const canZoomIn = zoomIndex < ZOOM_STEPS.length - 1;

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
              View only
              {pageCount > 0 ? ` · ${currentPage} / ${pageCount}` : ''}
              {rendering ? ' · Rendering…' : ''}
            </span>
          </div>

          <div className="viewer-controls">
            <div className="zoom-group" aria-label="Zoom controls">
              <button
                type="button"
                className="zoom-btn"
                disabled={!canZoomOut}
                onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
                aria-label="Zoom out"
              >
                −
              </button>
              <span className="zoom-label">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                className="zoom-btn"
                disabled={!canZoomIn}
                onClick={() =>
                  setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))
                }
                aria-label="Zoom in"
              >
                +
              </button>
            </div>

            <button type="button" className="deck-btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div ref={bodyRef} className="viewer-body">
          {loading && (
            <div className="viewer-state">
              <span className="spinner" aria-hidden="true" />
              <p>Loading pitch deck…</p>
            </div>
          )}

          {error && (
            <div className="viewer-state viewer-error">
              <p>{error}</p>
            </div>
          )}

          {isPdf(deck) ? (
            <div
              ref={pagesHostRef}
              className={`viewer-pages ${zoom > 1 ? 'viewer-pages-zoomed' : ''}`}
            />
          ) : (
            docxHtml !== null && (
              <div
                className="viewer-docx-wrap"
                style={{ fontSize: `${Math.round(zoom * 100)}%` }}
              >
                <div className="viewer-docx-watermark" aria-hidden="true">
                  {watermarkTextRef.current}
                </div>
                <div
                  className="viewer-docx"
                  dangerouslySetInnerHTML={{ __html: docxHtml }}
                />
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
