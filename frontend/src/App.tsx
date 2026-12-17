import {useShortcuts} from './shortcuts';
import ShortcutHelp from './components/ShortcutHelp';
import CardEditor from './components/CardEditor';
import { Icon } from './components/Ui';
import { usePane } from './store/reading';
import { useCallback, useEffect, useRef, useState } from 'react';
import CaseHomeView from './components/CaseHomeView';
import DocDrawer from './components/DocDrawer';
import PasswordDialog from './components/PasswordDialog';
import SearchModal from './components/SearchModal';
import SmapDialog, { type SmapMode } from './components/SmapDialog';
import StatusBar from './components/StatusBar';
import MindMapCanvas from './components/MindMapWorkspace/MindMapCanvas';
import PdfViewer from './components/PdfWorkspace/PdfViewer';
import { applyJump, handleDeepLink } from './services/deeplink';
import { api } from './services/api';
import { useAppStore } from './store/useAppStore';
import { onLiveEvent, useLiveStore } from './store/useLiveStore';
import { useMapStore } from './store/useMapStore';
import { usePdfStore } from './store/usePdfStore';

const SPLIT_KEY = 'yueluo.split';
const DRAWER_KEY = 'yueluo.drawer';

export default function App() {
  const keys=useShortcuts();
  const {mode,show} = usePane();
  const importing = useAppStore(s=>s.importing);
  const [help,setHelp]=useState(false);
  const [dropping,setDropping]=useState(false);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const booting = useAppStore((s) => s.booting);
  const bootError = useAppStore((s) => s.bootError);
  const [waitingForLibrary,setWaitingForLibrary]=useState(false);
  useEffect(()=>{
    if(!booting){setWaitingForLibrary(false);return}
    const timer=window.setTimeout(()=>setWaitingForLibrary(true),4000);
    return ()=>window.clearTimeout(timer);
  },[booting]);
  const activeCase = useAppStore((s) => s.activeCase);
  const documents = useAppStore((s) => s.documents);
  const importPdfs = useAppStore((s) => s.importPdfs);
  const closeCase = useAppStore((s) => s.closeCase);

  const [smapOpen, setSmapOpen] = useState(false);
  const [smapMode, setSmapMode] = useState<SmapMode>('export');
  const [smapPath, setSmapPath] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerCollapsed, setDrawerCollapsed] = useState(
    () => localStorage.getItem(DRAWER_KEY) === 'collapsed',
  );
  const [split, setSplit] = useState(() => Number(localStorage.getItem(SPLIT_KEY) ?? 46));
  const workspaceRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // 打开项目 → 载入导图卡片树；关闭项目 → 清空（M3）
  useEffect(() => {
    const store = useMapStore.getState();
    if (activeCase?.id) void store.load(activeCase.id);
    else store.reset();
  }, [activeCase?.id]);

  useEffect(() => {
    const map=useMapStore.getState();
    if(activeCase?.id && map.caseId===activeCase.id && !map.loading && map.cards.length) {
      void map.refresh();
    }
  }, [activeCase?.doc_count, activeCase?.id]);

  // ---- M4：实时通道（后台任务进度）+ 双击 .smap 导入 ----
  useEffect(() => {
    const live = useLiveStore.getState();
    live.connect();
    const openSmap = (paths: string[]) => {
      const path = paths.find((p) => /\.smap$/i.test(p));
      if (!path) return;
      setSmapMode('import');
      setSmapPath(path);
      setSmapOpen(true);
    };
    void window.yj.takeSmapPaths().then((paths) => {
      if (paths.length) openSmap(paths);
    });
    const off = window.yj.onSmapOpen?.(openSmap);
    return () => {
      off?.();
      live.disconnect();
    };
  }, []);

  // ---- M5：深链（yueluo://）与外部桥推送 ----
  useEffect(() => {
    const openPackage = (file: string) => {
      setSmapMode('import');
      setSmapPath(file);
      setSmapOpen(true);
    };
    const run = (url: string) => {
      void handleDeepLink(url, openPackage);
    };

    // 冷启动时可能已经带着深链（Windows/Linux 走 argv，macOS 走 open-url 事件）
    void window.yj?.takeDeepLinks?.().then((urls) => {
      urls.forEach(run);
    });
    const offLink = window.yj?.onDeepLink?.(run);

    // 后端 /api/v1/jump（外部工具 或脚本调用）经 WS 推过来
    const offLive = onLiveEvent((event, payload) => {
      if (event === 'integration.jump' && payload) {
        const jump = payload as Parameters<typeof applyJump>[0];
        (window as unknown as { __lastJump?: unknown }).__lastJump = { at: Date.now(), jump, source: 'ws' };
        void applyJump(jump, { focus: (payload as { focus_window?: boolean }).focus_window !== false })
          .then((level) => {
            (window as unknown as { __lastJumpLevel?: number }).__lastJumpLevel = level;
          })
          .catch((err) => {
            console.error('[jump] 失败', err);
            useAppStore.getState().setToast({
              kind: 'error',
              text: `外部跳转失败：${err instanceof Error ? err.message : String(err)}`,
            });
          });
        return;
      }
      if (event === 'integration.anchors') {
        const caseId = (payload as { case_id?: string }).case_id;
        const current = useAppStore.getState().activeCase?.id;
        if (caseId && current === caseId) {
          void useMapStore.getState().load(caseId);
          useAppStore.getState().setToast({ kind: 'info', text: '外部写入锚点，已刷新导图' });
        }
      }
    });

    return () => {
      offLink?.();
      offLive();
    };
  }, []);

  // 把「当前在看的项目/文档/页」报给后端：外部工具调 /api/v1/health 就能知道该跳到哪
  // 依赖里必须带上 page，否则用户翻页/被外部跳转后，health 里仍是打开项目那一刻的旧页
  const currentPage = usePdfStore((s) => s.page);
  const focusHit = usePdfStore((s) => s.searchHit);
  const currentMd5 = useAppStore((s) => s.selectedMd5);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      // 有命中框时以「被要求看的那一页」为准：虚拟滚动的 page 在跳转瞬间常常滞后
      const page = focusHit ? focusHit.page : currentPage;
      void api
        .reportSession({
          case_id: activeCase?.id ?? null,
          doc_md5: currentMd5,
          page,
        })
        .catch(() => {
          /* 后端还没起好，忽略 */
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeCase?.id, currentMd5, currentPage, focusHit, documents.length]);

  // ⌘⇧F 全文搜索（⌘F 已给画布内搜索，这里不抢）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if(e.key==='Escape') {setHelp(false);return}
      if(document.querySelector('.overlay'))return;
      const redoY=!keys.mac && e.ctrlKey && !e.metaKey && !e.shiftKey && e.code==='KeyY';
      if(activeCase&&!e.defaultPrevented&&!e.isComposing&&!e.altKey&&((e.metaKey||e.ctrlKey)&&e.code==='KeyZ'||redoY)&&
        !(e.target as HTMLElement)?.closest('textarea,input,select,[contenteditable=true]')){
        e.preventDefault();
        const map=useMapStore.getState();
        void (e.shiftKey||redoY?map.redo():map.undo());return;
      }
      if(activeCase && currentMd5 && e.altKey && e.code==='KeyQ' && !e.metaKey && !e.ctrlKey && !e.shiftKey &&
        !e.isComposing && !(e.target as HTMLElement)?.closest('textarea,input,select,[contenteditable=true]')){
        e.preventDefault();
        if(!e.repeat){
          usePane.getState().revealPdf();
          window.getSelection()?.removeAllRanges();
          usePdfStore.getState().setTool('rect');
        }
        return;
      }
      if(activeCase && (e.metaKey||e.ctrlKey) && ['1','2','3'].includes(e.key)){
        e.preventDefault();show(e.key==='1'?'map':e.key==='2'?'both':'pdf');return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (activeCase) setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeCase,currentMd5,keys.mac]);

  const onPointerDown = useCallback(() => {
    draggingRef.current = true;
    document.body.classList.add('is-resizing');
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current || !workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      const drawerWidth = workspaceRef.current.querySelector('aside')?.offsetWidth ?? 0;
      const usable = rect.width - drawerWidth;
      const pct = ((e.clientX - rect.left - drawerWidth) / usable) * 100;
      setSplit(Math.min(78, Math.max(24, pct)));
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      document.body.classList.remove('is-resizing');
      localStorage.setItem(SPLIT_KEY, String(Math.round(split)));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [split, drawerCollapsed]);

  const toggleDrawer = () => {
    setDrawerCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(DRAWER_KEY, next ? 'collapsed' : 'open');
      return next;
    });
  };

  const modes = [['map','Network','导图'],['both','Columns2','并排'],['pdf','BookOpen','文档']] as const;
  function openPackage(mode: SmapMode){
    setSmapMode(mode);setSmapPath(null);setSmapOpen(true);
  }
  return (
    <div className="app"
      onDragOver={e=>{e.preventDefault(); if(activeCase&&!importing&&!document.querySelector('.overlay')&&e.dataTransfer.types.includes('Files'))setDropping(true)}}
      onDragLeave={e=>{if(!e.relatedTarget)setDropping(false)}}
      onDrop={e=>{
        e.preventDefault();setDropping(false);
        if(!activeCase||importing||document.querySelector('.overlay'))return;
        const files=Array.from(e.dataTransfer.files).filter(f=>/\.pdf$/i.test(f.name)).map(f=>window.yj.filePath(f)).filter(Boolean);
        if(files.length) void useAppStore.getState().runImport(files,null);
        else useAppStore.getState().setToast({kind:'info',text:'请拖入 PDF 格式的文档'});
      }}>
      {activeCase && <header className="topbar">
        <div className="case-heading">
          <button className="btn btn--primary" disabled={!!importing} onClick={()=>{closeCase();setSearchOpen(false)}}><Icon name="ChevronLeft"/>返回</button>
          <i className="sep"/><strong className="ellipsis" title={activeCase.name}>{activeCase.name}</strong>
        </div>
        <div className="segments">
          {modes.map(([key,icon,title],i)=><button key={key} className={mode===key?'on':''} onClick={()=>show(key)} title={title+' '+keys.mod+' + '+(i+1)}><Icon name={icon} size={16}/>{title}</button>)}
        </div>
        <div className="case-tools">
          <button className="btn shortcut-help" onClick={()=>setHelp(true)}>快捷键</button>
          <button className="btn btn--ghost" onClick={()=>setSearchOpen(true)} title={'全文搜索 '+keys.search}><Icon name="Search"/>全文搜索</button>
          <button className="btn btn--ghost" onClick={()=>openPackage('export')} title="导出 .smap 项目包"><Icon name="FileDown"/>导出</button>
          <button className="btn btn--primary" disabled={!!importing} onClick={()=>void importPdfs()}><Icon name="Plus"/>{importing?'导入中…':'导入文档'}</button>
        </div>
      </header>}
      {dropping&&<div className="drop-cover"><Icon name="FileUp" size={40}/>松开以导入 PDF 文档</div>}
      {help&&<ShortcutHelp close={()=>setHelp(false)}/>}
      {booting ? (
        <div className="boot-screen">
          <div className="spinner" />
          <div>正在打开本地阅读库…</div>
          {waitingForLibrary&&<section className="library-wait" role="status">
            <strong>正在等待读取本地文件</strong>
            <p>正在从本机载入阅读项目与笔记。</p>
            <p>没有看到提示时，可在「系统设置 → 隐私与安全性 → 文件与文件夹」中查看阅络的访问状态。更改后请重新打开应用。</p>
          </section>}
        </div>
      ) : bootError ? (
        <div className="boot-screen boot-screen--error">
          <div className="placeholder-title">暂时无法打开阅读库</div>
          <div className="placeholder-sub">{bootError}</div>
          <div className="placeholder-sub">
            日志：<code>~/Library/Application Support/阅络 · 结构化阅读/logs/sidecar.log</code>
          </div>
          <button className="btn" onClick={() => void bootstrap()}>
            重试
          </button>
        </div>
      ) : !activeCase ? (
        <CaseHomeView
          onImportSmap={() => {
            setSmapMode('import');
            setSmapPath(null);
            setSmapOpen(true);
          }}
        />
      ) : (
        <div className={"workspace mode-"+mode} ref={workspaceRef} key={activeCase.id}>
          <DocDrawer collapsed={drawerCollapsed} onToggle={toggleDrawer} />
          <section className="split-left" style={{ flexGrow: split }}>
            <MindMapCanvas />
          </section>
          <div className="divider" onPointerDown={onPointerDown} title="拖动调整分栏，双击恢复默认" onDoubleClick={()=>{setSplit(46);localStorage.setItem(SPLIT_KEY,"46")}} role="separator" aria-orientation="vertical" />
          <section className="split-right" style={{ flexGrow: 100-split }}>
            <PdfViewer />
          </section>
        </div>
      )}

      <StatusBar />
      <PasswordDialog />
      <SmapDialog
        open={smapOpen}
        mode={smapMode}
        initialPath={smapPath}
        onClose={() => {
          setSmapOpen(false);
          setSmapPath(null);
        }}
      />
      {activeCase&&<CardEditor key={"editor-"+activeCase.id} caseId={activeCase.id}/>}
      <SearchModal key={"search-"+activeCase?.id} open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
