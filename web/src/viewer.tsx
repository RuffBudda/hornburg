import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getDocument, GlobalWorkerOptions, PDFWorker, type PDFPageProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, ApiError, apiUrl, readable } from './api';
import { useRoom } from './room-context';
import type { DocumentInfo } from './types';
import { Actions, ErrorText, Loading, Notice, useData } from './ui';

GlobalWorkerOptions.workerSrc = worker;
const resourcePath = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/pdfjs/';
const letterRatio = 612 / 792;

export function Viewer() {
  const { base } = useRoom();
  const { docId = '' } = useParams();
  const path = base + '/documents/' + encodeURIComponent(docId);
  const document = useData<DocumentInfo>(path);
  const info = document.data;
  return <section className="viewer">
    <Link className="breadcrumb" to={base + '/documents'}>← Documents</Link>
    {!info ? <Loading error={document.error} /> : <>
      <div className="page-heading"><h1>{info.name}</h1><Actions>
        {!!info.pages && (info.right === 'download' || info.right === 'original') && <a className="button" download href={apiUrl(path + '/download')}>Download</a>}
        {!!info.pages && info.right === 'original' && <a className="button" download href={apiUrl(path + '/original')}>Original</a>}
      </Actions></div>
      {info.pages ? <Pages key={path + '/' + info.n} path={path} count={info.pages} /> :
        <Notice>This document has no available PDF version yet.</Notice>}
    </>}
  </section>;
}

function Pages({ path, count }: { path: string; count: number }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [pdfWorker, setPdfWorker] = useState<PDFWorker>();
  const [current, setCurrent] = useState(1);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [available, setAvailable] = useState(0);
  const [near, setNear] = useState<Set<number>>(() => new Set());
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const numbers = Array.from({ length: count }, (_, index) => index + 1);

  useEffect(() => {
    const instance = PDFWorker.create({});
    setPdfWorker(instance);
    return () => instance.destroy();
  }, []);

  useEffect(() => {
    if (!root) return;
    const pages = Array.from(root.querySelectorAll<HTMLElement>('[data-page]'));
    const observer = new IntersectionObserver((entries) => {
      setNear((previous) => {
        const next = new Set(previous);
        for (const entry of entries) {
          const number = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) next.add(number); else next.delete(number);
        }
        return next;
      });
    }, { root, rootMargin: '160px 0px' });
    for (const page of pages) observer.observe(page);
    const resize = new ResizeObserver(() => setAvailable(Math.max(100, root.clientWidth - 32)));
    resize.observe(root);
    setAvailable(Math.max(100, root.clientWidth - 32));

    function measure() {
      if (pages.length === 0) return;
      const viewport = root!.getBoundingClientRect();
      const center = viewport.top + Math.min(viewport.height / 2, 220);
      // Pages are contiguous in document order. Binary search keeps scroll work
      // proportional to the number of visible pages even for very long PDFs.
      let first = 0;
      let last = pages.length - 1;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (pages[middle].getBoundingClientRect().bottom < center) first = middle + 1;
        else last = middle;
      }
      setCurrent(first + 1);
    }
    root.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      resize.disconnect();
      root.removeEventListener('scroll', measure);
    };
  }, [root, count]);

  const fit = available || 720;
  const width = zoom === 'fit' ? fit : 720 * zoom;
  function changeZoom(delta: number) {
    const old = zoom === 'fit' ? fit / 720 : zoom;
    const next = Math.round((old + delta) * 100) / 100;
    setZoom(Math.max(0.2, Math.min(3, next)));
  }

  return <div className="viewer-frame">
    <div className="viewer-tools">
      <span aria-live="polite">Page {current} of {count}</span>
      <Actions>
        <button aria-label="Zoom out" disabled={width <= 144} onClick={() => changeZoom(-0.15)}>−</button>
        <button aria-label="Zoom in" disabled={width >= 2160} onClick={() => changeZoom(0.15)}>+</button>
        <button aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>Fit width</button>
      </Actions>
    </div>
    <div ref={setRoot} className="viewer-scroll" tabIndex={0} role="region" aria-label="PDF pages">
      <div className="page-stack" style={{ minWidth: width + 32 }}>
        {numbers.map((number) => <PdfPage key={number} path={path + '/pages/' + number} number={number} width={width}
          ratio={ratios[number] ?? letterRatio} near={near.has(number)} pdfWorker={pdfWorker} onRatio={(ratio) => {
            setRatios((previous) => previous[number] === ratio ? previous : { ...previous, [number]: ratio });
          }} />)}
      </div>
    </div>
  </div>;
}

function PdfPage({ path, number, width, ratio, near, pdfWorker, onRatio }: {
  path: string; number: number; width: number; ratio: number; near: boolean; pdfWorker?: PDFWorker; onRatio: (ratio: number) => void;
}) {
  const [requested, setRequested] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pdfPage, setPdfPage] = useState<PDFPageProxy>();
  const [loadError, setLoadError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [rendered, setRendered] = useState(false);
  const ratioCallback = useRef(onRatio);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => { ratioCallback.current = onRatio; }, [onRatio]);
  useEffect(() => { if (near) setRequested(true); }, [near]);

  useEffect(() => {
    if (!requested || !pdfWorker) return;
    const controller = new AbortController();
    let task: ReturnType<typeof getDocument> | undefined;
    setLoadError('');
    setPdfPage(undefined);
    void (async () => {
      try {
        const data = await api.page(path, controller.signal);
        if (controller.signal.aborted) return;
        task = getDocument({
          data,
          worker: pdfWorker,
          disableWorkerRendering: true,
          cMapUrl: resourcePath + 'cmaps/',
          cMapPacked: true,
          iccUrl: resourcePath + 'iccs/',
          standardFontDataUrl: resourcePath + 'standard_fonts/',
          wasmUrl: resourcePath + 'wasm/',
        });
        const pdf = await task.promise;
        const page = await pdf.getPage(1);
        if (controller.signal.aborted) return;
        const viewport = page.getViewport({ scale: 1 });
        ratioCallback.current(viewport.width / viewport.height);
        setPdfPage(page);
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof ApiError ? readable(error) : 'This PDF page could not be opened.');
      }
    })();
    return () => {
      controller.abort();
      void task?.destroy().catch(() => undefined);
    };
  }, [path, requested, revision, pdfWorker]);

  useEffect(() => {
    const element = canvas.current;
    if (!near || !pdfPage || !element) return;
    const original = pdfPage.getViewport({ scale: 1 });
    const viewport = pdfPage.getViewport({ scale: width / original.width });
    const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12_000_000 / (viewport.width * viewport.height)));
    element.width = Math.max(1, Math.floor(viewport.width * scale));
    element.height = Math.max(1, Math.floor(viewport.height * scale));
    setRendered(false);
    setRenderError('');
    const job = pdfPage.render({ canvas: element, viewport, transform: [scale, 0, 0, scale, 0, 0] });
    let cancelled = false;
    void job.promise.then(() => { if (!cancelled) setRendered(true); }, () => {
      if (!cancelled) setRenderError('This PDF page could not be displayed.');
    });
    return () => {
      cancelled = true;
      job.cancel();
    };
  }, [near, pdfPage, width, revision]);

  const error = loadError || renderError;
  return <div className="pdf-page" data-page={number} style={{ width, aspectRatio: ratio }} aria-label={'Page ' + number}>
    {near && pdfPage && <canvas ref={canvas} role="img" aria-label={'PDF page ' + number}
      draggable={false} onDragStart={(event) => event.preventDefault()} onContextMenu={(event) => event.preventDefault()}
      style={{ visibility: rendered && !error ? 'visible' : 'hidden' }} />}
    {error ? <div className="pdf-placeholder">
      <ErrorText error={error} /><button onClick={() => { setRenderError(''); setRevision((value) => value + 1); }}>Retry page {number}</button>
    </div> : (!near || !rendered || !pdfPage) && <div className="pdf-placeholder">{near ? 'Loading page ' + number + '…' : 'Page ' + number}</div>}
  </div>;
}
