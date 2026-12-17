import WheelMode, { useWheelMode } from '../WheelMode';
import { pageAt } from '../../wheel';
import { useLayoutEffect } from 'react';
import { useReading, usePane } from '../../store/reading';
import { Icon } from '../Ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ANCHOR_COLORS, MARKS } from '../../types/anchor';
import { api, authHeaders, type NormalizeA4Result } from '../../services/api';
import { useAppStore } from '../../store/useAppStore';
import { usePdfStore } from '../../store/usePdfStore';
import PdfPageItem from './PdfPageItem';
import PdfToolbar from './PdfToolbar';
import NormalizeA4Modal from './NormalizeA4Modal';
import type { PdfRect } from './AnnotOverlay';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const SIDE_PAD = 18;

interface SelectionBar {
  text: string;
  rect: PdfRect;
  page: number;
  x: number;
  y: number;
  /** Shift 划词 = 挂到与当前节点平级 */
  sibling: boolean;
}

export default function PdfViewer() {
  const caseId=useAppStore(s=>s.activeCase?.id??'');
  const [color,setColor]=useState<string>(ANCHOR_COLORS.neutral);
  const documents = useAppStore((s) => s.documents);
  const selectedMd5 = useAppStore((s) => s.selectedMd5);
  const doc = documents.find((d) => d.md5 === selectedMd5) ?? null;

  const pages = usePdfStore((s) => s.pages);
  const pageCount = usePdfStore((s) => s.pageCount);
  const scale = usePdfStore((s) => s.scale);
  const fitWidth = usePdfStore((s) => s.fitWidth);
  const tool = usePdfStore((s) => s.tool);
  const anchors = usePdfStore((s) => s.anchors);
  const selectedAnchorId = usePdfStore((s) => s.selectedAnchorId);
  const focus = usePdfStore((s) => s.focus);
  const searchHit = usePdfStore((s) => s.searchHit);
  const hasTextLayer = usePdfStore((s) => s.hasTextLayer);
  const error = usePdfStore((s) => s.error);
  const loadDocument = usePdfStore((s) => s.loadDocument);
  const clearDocument = usePdfStore((s) => s.clearDocument);
  const addAnchor = usePdfStore((s) => s.addAnchor);
  const selectAnchor = usePdfStore((s) => s.selectAnchor);
  const setPage = usePdfStore((s) => s.setPage);

  const containerRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set());
  const viewports = useRef(new Map<number,PageViewport>());
  const [selection, setSelection] = useState<SelectionBar | null>(null);
  const [a4Open, setA4Open] = useState(false);
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  const [loadError, setLoadError] = useState<string | null>(null);

  // ---- 打开 PDF ----
  useEffect(() => {
    if (!doc) {
      setPdfDoc(null);
      clearDocument();
      return;
    }
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    setPdfDoc(null);
    setLoadError(null);
    viewports.current.clear();
    setSelection(null);
    setVisiblePages(new Set());
    clearDocument();
    const resume=useReading.getState().book[caseId]?.pages?.[doc.md5] || 1;
    let task:ReturnType<typeof pdfjsLib.getDocument>|undefined;

    void (async () => {
      try {
        const url = await api.pdfFileUrl(doc.md5);
        const headers = await authHeaders();
        const base = new URL('pdfjs/', document.baseURI).href;
        if(cancelled)return;
        task = pdfjsLib.getDocument({
          url,
          httpHeaders: headers,
          cMapUrl: `${base}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${base}standard_fonts/`,
          isEvalSupported: false,
        });
        const pdf = await task.promise;
        loaded = pdf;
        if (cancelled) {
          void pdf.destroy();
          return;
        }
        setPdfDoc(pdf);
        await loadDocument(doc.md5, !!doc.has_text_layer,resume);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      if (loaded) void loaded.destroy();
      else if(task)void task.destroy();
      clearDocument();
    };
  }, [caseId, doc?.md5, doc?.has_text_layer, loadDocument, clearDocument]);

  // ---- 适宽 & 分辨率变化 ----
  const applyFitWidth = useCallback(() => {
    const el = containerRef.current;
    const list = usePdfStore.getState().pages;
    if (!el || !el.clientWidth || !list.length) return;
    const widest = Math.max(...list.map((p) => p.width));
    const next = Math.max(0.1, Math.min(3,(el.clientWidth - SIDE_PAD * 2) / widest));
    usePdfStore.setState({ scale: Math.floor(next*1000)/1000 });
  }, []);

  useEffect(() => {
    if (fitWidth && pages.length) applyFitWidth();
  }, [fitWidth, pages, applyFitWidth]);

  useEffect(() => {
    const onResize = () => {
      setDpr(window.devicePixelRatio || 1);
      if (usePdfStore.getState().fitWidth) applyFitWidth();
    };
    const ro=new ResizeObserver(onResize);
    if(containerRef.current)ro.observe(containerRef.current);
    window.addEventListener('resize', onResize);
    return () => {ro.disconnect();window.removeEventListener('resize',onResize)};
  }, [applyFitWidth,doc?.md5]);

  // Slot offsets match the CSS gap and padding. Preloading must never decide the page indicator.
  const offsets=useMemo(()=>{
    let y=16;
    return pages.map(g=>{const top=y;y+=g.height*scale+14;return top});
  },[pages,scale]);
  const position=useRef({page:0,ratio:0});
  const updatePage=useCallback(()=>{
    const el=containerRef.current;
    if(!el?.clientHeight||!pages.length||usePdfStore.getState().md5!==doc?.md5)return;
    const line=el.scrollTop+Math.min(el.clientHeight*.48,pages[0].height*scale*.5);
    let lo=pageAt(offsets,line);
    if(el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<2)lo=pages.length-1;
    position.current={page:lo+1,ratio:(el.scrollTop-offsets[lo])/(pages[lo].height*scale)};
    if(usePdfStore.getState().page!==lo+1)setPage(lo+1);
    useReading.getState().remember(caseId,doc!.md5,lo+1);
    let first=lo,last=lo;
    while(first>0&&offsets[first]>el.scrollTop-380)first--;
    while(last+1<pages.length&&offsets[last+1]<el.scrollTop+el.clientHeight+380)last++;
    const from=first+1,to=last+1;
    setVisiblePages(old=>{
      if(old.size===to-from+1&&old.has(from)&&old.has(to))return old;
      return new Set(Array.from({length:to-from+1},(_,i)=>from+i));
    });
  },[pages,offsets,caseId,doc?.md5,scale,setPage]);
  const renderSet=visiblePages;
  const anchorsByPage=useMemo(()=>{
    const index=new Map<number,typeof anchors>();
    for(const a of anchors){
      const group=index.get(a.page)??[];
      group.push(a);
      index.set(a.page,group);
    }
    return index;
  },[anchors]);
  // Preserve a point on the actual page, excluding the fixed padding and
  // the gaps between pages. Auto margins change when a page becomes wider.
  const wheelAnchor=useRef<{doc:string;index:number;x:number;y:number;rx:number;ry:number}|null>(null);
  const wheel=useWheelMode('pdf',containerRef,doc?.md5,{
    zoom(x,y,factor){
      const el=containerRef.current;
      const pdf=usePdfStore.getState();
      if(!doc||!el||!pages.length||pdf.md5!==doc.md5)return;
      const index=pageAt(offsets,el.scrollTop+y);
      const slot=el.querySelector<HTMLElement>(`.pdf-slot[data-page="${index+1}"]`);
      if(!slot)return;
      const rect=slot.getBoundingClientRect(), frame=el.getBoundingClientRect();
      if(!rect.width||!rect.height)return;
      wheelAnchor.current={doc:doc.md5,index,x,y,
        rx:(x+frame.left-rect.left)/rect.width,ry:(y+frame.top-rect.top)/rect.height};
      pdf.zoomBy(factor);
      if(usePdfStore.getState().scale===scale)wheelAnchor.current=null;
    },
  });
  const pane=usePane(s=>s.mode);
  useLayoutEffect(()=>{
    const el=containerRef.current;
    const anchor=wheelAnchor.current;
    wheelAnchor.current=null;
    if(!pages.length){position.current={page:0,ratio:0};return}
    if(!el?.clientHeight||!pages[0])return;
    const slot=anchor && anchor.doc===doc?.md5 &&
      el.querySelector<HTMLElement>(`.pdf-slot[data-page="${anchor.index+1}"]`);
    if(slot&&anchor){
      const rect=slot.getBoundingClientRect(), frame=el.getBoundingClientRect();
      el.scrollTop+=rect.top-frame.top+anchor.ry*rect.height-anchor.y;
      el.scrollLeft+=rect.left-frame.left+anchor.rx*rect.width-anchor.x;
    }else{
      const {page,ratio}=position.current;
      const i=Math.min(pages.length,page||usePdfStore.getState().page)-1;
      el.scrollTop=offsets[i]+(page?ratio*pages[i].height*scale:-16);
    }
    updatePage();
    setSelection(null);
  },[offsets,updatePage,pane]);
  const jumpToPage=useCallback((n:number)=>{
    const el=containerRef.current;
    if(!el||!pages.length)return;
    const i=Math.max(0,Math.min(pages.length-1,n-1));
    el.scrollTop=offsets[i]-16;
    updatePage();
  },[offsets,pages.length,updatePage]);
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if(document.querySelector('.overlay')||usePane.getState().mode==='map'||(e.target as HTMLElement)?.closest('input,textarea,select'))return;
      if(e.key==='PageUp'||e.key==='PageDown'){e.preventDefault();jumpToPage(usePdfStore.getState().page+(e.key==='PageDown'?1:-1))}
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[jumpToPage]);
  // A virtualized page has no annotations until it has been rendered.
  const lastJump=useRef<unknown>(null);
  useEffect(()=>{
    const target=focus||searchHit;
    if(!target||!pages.length||!pdfDoc)return;
    if(lastJump.current!==target){jumpToPage(target.page);lastJump.current=target}
    if(!focus&&!searchHit?.rect)return;
    let tries=0,timer=0;
    const seek=()=>{
      const slot=containerRef.current?.querySelector('.pdf-slot[data-page="'+target.page+'"]');
      const box=slot?.querySelector<HTMLElement>(focus?'[data-anchor-id="'+CSS.escape(focus.anchorId)+'"]':'.annot-hit');
      if(box){
        const viewport=containerRef.current!;
        const frame=viewport.getBoundingClientRect();
        const rect=box.getBoundingClientRect();
        viewport.scrollTop+=rect.top-frame.top+(rect.height-viewport.clientHeight)/2;
        if(rect.left<frame.left||rect.right>frame.right){
          viewport.scrollLeft+=rect.left-frame.left+(rect.width-viewport.clientWidth)/2;
        }
        box.classList.remove('is-pulse');
        void box.offsetWidth;
        box.classList.add('is-pulse');
        if(focus)usePdfStore.setState({focus:null});
      } else if(tries++<65)timer=window.setTimeout(seek,80);
      else if(focus)usePdfStore.setState({focus:null});
    };
    seek();
    return ()=>clearTimeout(timer);
  },[focus,searchHit,pdfDoc,pages.length]);

  // ---- 划词 → 标注颜色 ----
  const handleMouseUp = useCallback((e: React.MouseEvent) => {
    if(e.button!==0||tool==='rect'||!hasTextLayer)return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      setSelection(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (!rects.length) {
      setSelection(null);
      return;
    }

    let pageEl: HTMLElement | null = (range.startContainer.parentElement ?? null) as HTMLElement | null;
    while (pageEl && !pageEl.dataset.page) pageEl = pageEl.parentElement;
    if (!pageEl) {
      setSelection(null);
      return;
    }
    const pageNo = Number(pageEl.dataset.page);
    if(!pageEl.contains(range.endContainer)){
      useAppStore.getState().setToast({kind:'info',text:'请按页摘录，避免跨页标注错位'});
      setSelection(null);return;
    }
    const vp = viewports.current.get(pageNo);
    if (!vp) {
      setSelection(null);
      return;
    }

    const pageBox = pageEl.getBoundingClientRect();
    const points = rects.map((r) => {
      const [x1, y1] = vp.convertToPdfPoint(r.left - pageBox.left, r.top - pageBox.top);
      const [x2, y2] = vp.convertToPdfPoint(r.right - pageBox.left, r.bottom - pageBox.top);
      return {
        x1: Math.min(x1, x2),
        y1: Math.min(y1, y2),
        x2: Math.max(x1, x2),
        y2: Math.max(y1, y2),
      };
    });
    const union = points.reduce((acc, r) => ({
      x1: Math.min(acc.x1, r.x1),
      y1: Math.min(acc.y1, r.y1),
      x2: Math.max(acc.x2, r.x2),
      y2: Math.max(acc.y2, r.y2),
    }));

    const last = rects[rects.length - 1];
    setSelection({
      text,
      rect: union,
      page: pageNo,
      x: Math.min(innerWidth-219,Math.max(219,last.left+last.width/2)),
      y: last.top < 180 ? last.bottom + 54 : last.top - 10,
      sibling: e.shiftKey,
    });
  }, [tool,hasTextLayer]);

  const confirmSelection = useCallback(
    async (color: string) => {
      if (!selection) return;
      const s = selection;
      setSelection(null);
      window.getSelection()?.removeAllRanges();
      await addAnchor(s.rect, s.page, color, s.text, { sibling: s.sibling });
    },
    [selection, addAnchor],
  );

  const handleCreateRect = useCallback(
    async (pageNo: number, rect: PdfRect, shiftKey: boolean) => {
      // Shift + 拉框 = 与当前选中节点平级（默认是落到它的下一级）
      await addAnchor(rect, pageNo, color, '', { sibling: shiftKey });
    },
    [addAnchor,color],
  );

  const handleA4Done = useCallback(
    (result: NormalizeA4Result) => {
      if (result.status === 'normalized') viewports.current.clear();
    },
    [],
  );

  // 扫描件（无文字层）默认就是拉框模式；文字页默认划词，点「拉框」按钮可强制切换
  const rectMode = tool === 'rect' || !hasTextLayer;
  useEffect(()=>{
    setSelection(null);
    if(rectMode)window.getSelection()?.removeAllRanges();
  },[rectMode]);

  if (!doc) {
    return (
      <div className="pane pane--pdf">
        <PdfToolbar wheelButton={<WheelMode {...wheel}/>} color={color} setColor={setColor} onJumpPage={jumpToPage} onOpenA4={() => setA4Open(true)} />
        <div className="empty-pdf">
          <Icon name="FileUp" size={40}/><strong>拖入 PDF 文档</strong>
          <span>可以一次添加多份文件，原件保留在原位置</span>
          <button className="btn btn--primary" onClick={()=>void useAppStore.getState().importPdfs()}>选择文件</button>
        </div>
      </div>
    );
  }

  return (
    <div className="pane pane--pdf">
      <PdfToolbar wheelButton={<WheelMode {...wheel}/>} color={color} setColor={setColor} onJumpPage={jumpToPage} onOpenA4={() => setA4Open(true)} />

      <div
        className="pdf-scroll"
        ref={containerRef}
        onMouseUp={handleMouseUp}
        onScroll={() => {updatePage();if(selection)setSelection(null)}}
      >
        {!pages.length&&!loadError&&!error&&<div className="blank"><div className="spinner"/>正在读取文档…</div>}
        {(loadError || error) && (
          <div className="pdf-error">
            <b>{loadError||!pages.length?'打开文档失败':'摘录提示'}</b>
            <span>{loadError ?? error}</span>
            {error&&pages.length>0&&<button onClick={()=>usePdfStore.getState().setError(null)}>关闭</button>}
          </div>
        )}

        {pages.map((geom) => (
          <div
            key={doc.md5+geom.page}
            className="pdf-slot"
            data-page={geom.page}
            style={{ height: geom.height * scale, width: geom.width * scale }}
          >
            {pdfDoc && renderSet.has(geom.page) ? (
              <PdfPageItem
                doc={pdfDoc}
                md5={doc.md5}
                geom={geom}
                scale={scale}
                dpr={dpr}
                anchors={anchorsByPage.get(geom.page)??[]}
                selectedId={selectedAnchorId}
                rectMode={rectMode}
                showText={!!hasTextLayer}
                highlight={searchHit && searchHit.page === geom.page ? searchHit : null}
                onCreateRect={(rect, shift) => void handleCreateRect(geom.page, rect, shift)}
                onAnchorClick={(id) => {
                  selectAnchor(id);
                  // 点 PDF 框 → 左侧展开祖先枝、280ms 居中并选中对应卡片
                  void import('../../store/useMapStore').then(({ useMapStore }) =>
                    useMapStore.getState().focusByAnchor(id),
                  );
                }}
                onViewport={(vp) =>
                  viewports.current.set(geom.page,vp)
                }
              />
            ) : (
              <div className="pdf-slot-ghost">
                <span>{geom.page}</span>
              </div>
            )}
          </div>
        ))}

        {selection && (
          <div
            className="selbar"
            style={{ left: selection.x, top: selection.y }}
            onMouseDown={(e) => e.preventDefault()} onMouseUp={e=>e.stopPropagation()}
          >
            <span className="selbar-text" title={selection.text}>
              {selection.text.length > 24 ? `${selection.text.slice(0, 24)}…` : selection.text}
            </span>
            {MARKS.map(({value:c,label:t})=>
              <button className="tool" key={t} onClick={()=>void confirmSelection(c)}><i style={{background:c}}/>{t}</button>)}
          </div>
        )}
      </div>

      <NormalizeA4Modal open={a4Open} onClose={() => setA4Open(false)} onDone={handleA4Done} />
    </div>
  );
}
