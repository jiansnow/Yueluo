import { useEffect, useRef, useState } from 'react';
import { TextLayer, type PDFDocumentProxy, type PageViewport } from 'pdfjs-dist';
import type { AnchorRecord } from '../../types/anchor';
import type { PageGeometry } from '../../types/case';
import { api } from '../../services/api';
import AnnotOverlay, { type PdfRect } from './AnnotOverlay';

const RENDER_TIMEOUT_MS = 4000;

interface Props {
  doc: PDFDocumentProxy;
  md5: string;
  geom: PageGeometry;
  scale: number;
  dpr: number;
  anchors: AnchorRecord[];
  selectedId: string | null;
  rectMode: boolean;
  showText: boolean;
  highlight?: { page: number; rect: number[] | null; at: number } | null;
  onCreateRect: (rect: PdfRect, shiftKey: boolean) => void;
  onAnchorClick: (id: string) => void;
  onViewport?: (viewport: PageViewport) => void;
}

/**
 * 单页：Canvas 渲染 + 文字层 + 标注层。
 * 4 秒内没渲染完就取消 pdfjs 任务，改用后端 pypdfium2 出的 JPEG（降级兜底），
 * 保证「纯文字 PDF / 畸形 PDF 渲染挂起」时不会白屏。
 */
export default function PdfPageItem({
  doc,
  md5,
  geom,
  scale,
  dpr,
  anchors,
  selectedId,
  rectMode,
  showText,
  highlight,
  onCreateRect,
  onAnchorClick,
  onViewport,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [mode, setMode] = useState<'idle' | 'canvas' | 'image'>('idle');

  const cssWidth = geom.width * scale;
  const cssHeight = geom.height * scale;

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let textLayer: TextLayer | null = null;

    const run = async () => {
      const page = await doc.getPage(geom.page);
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      setViewport(vp);
      onViewport?.(vp);

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;

      task = page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }) as unknown as { cancel: () => void; promise: Promise<unknown> };

      let timer=0;
      const timeout = new Promise<never>((_, reject) =>
        timer=window.setTimeout(() => reject(new Error('render-timeout')), RENDER_TIMEOUT_MS),
      );

      try {
        await Promise.race([task.promise, timeout]);
        if (cancelled) return;
        setMode('canvas');
      } catch {
        try {
          task?.cancel();
        } catch {
          /* ignore */
        }
        if (cancelled) return;
        setMode('image');
        return;
      }finally{clearTimeout(timer)}

      if (!showText || !textRef.current) return;
      try {
        const textContent = await page.getTextContent();
        if (cancelled || !textRef.current) return;
        const container = textRef.current;
        container.textContent = '';
        container.style.setProperty('--scale-factor', String(scale));
        container.style.width = `${vp.width}px`;
        container.style.height = `${vp.height}px`;
        textLayer = new TextLayer({ textContentSource: textContent, container, viewport: vp } as never);
        await textLayer.render();
      } catch {
        /* 文字层失败不影响看图 */
      }
    };

    setMode('idle');
    if(textRef.current)textRef.current.textContent="";
    void run().catch(()=>{if(!cancelled)setMode("image")});

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        /* ignore */
      }
      try {
        textLayer?.cancel();
      } catch {
        /* ignore */
      }
      const canvas = canvasRef.current;
      if (canvas) {
        // 离屏卸载时把显存还回去
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [doc, geom.page, scale, dpr, showText]);

  return (
    <div
      className="pdf-page"
      id={`pdf-page-${geom.page}`}
      data-page={geom.page}
      style={{ width: cssWidth, height: cssHeight }}
    >
      <div className="pdf-page-shadow" />

      <canvas ref={canvasRef} className="pdf-page-canvas" style={{display:mode==='image'?'none':'block'}} />
      {mode === 'image' && (
        <img
          className="pdf-page-img"
          src={api.pageImageUrlSync(md5, geom.page, scale)}
          width={cssWidth}
          height={cssHeight}
          alt={`第 ${geom.page} 页（后端兜底出图）`}
          draggable={false}
        />

      )}

      {showText && <div ref={textRef} className={`textLayer ${rectMode ? 'is-inert' : ''}`} />}

      <AnnotOverlay
        viewport={viewport}
        anchors={anchors}
        selectedId={selectedId}
        rectMode={rectMode}
        highlight={highlight ?? null}
        onCreateRect={onCreateRect}
        onAnchorClick={onAnchorClick}
      />

      <span className="pdf-page-label">{geom.page}</span>
    </div>
  );
}
