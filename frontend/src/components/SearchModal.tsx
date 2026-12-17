import {useShortcuts} from '../shortcuts';
import { navigate } from '../services/navigate';
import { Icon } from './Ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type OcrStatus, type SearchHit, type SearchResult } from '../services/api';
import { useAppStore } from '../store/useAppStore';
import { useJob, useLiveStore } from '../store/useLiveStore';

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * 跨文档全文搜索（M4）。
 *
 * 数据来源：后端全文档索引（文字层直取 / 扫描件 Vision 行级 OCR），命中带 PDF 坐标矩形；
 * 点一条 → 右侧切换文档、滚到该页并脉冲框亮命中行。索引没建好时给一键「整份文档 OCR」。
 */
export default function SearchModal({ open, onClose }: Props) {
  const keys=useShortcuts();
  const activeCase = useAppStore((s) => s.activeCase);
  const setToast = useAppStore((s) => s.setToast);

  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchResult | null>(null);
  const [status, setStatus] = useState<OcrStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const [activeIdx, setActiveIdx] = useState(0);
  const [mini, setMini] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  const caseId = activeCase?.id ?? null;

  const refreshStatus = useCallback(async () => {
    if (!caseId) return;
    try {
      setStatus(await api.ocrStatus(caseId));
    } catch {
      /* 项目切换中，忽略 */
    }
  }, [caseId]);

  useEffect(() => {
    if (!open) return;
    setMini(false);
    setActiveIdx(0);
    window.setTimeout(() => inputRef.current?.focus(), 60);
    void refreshStatus();
  }, [open, refreshStatus]);

  // 搜索：260ms 防抖；用请求序号丢弃过期结果
  useEffect(() => {
    if (!open || !caseId) return;
    const my = ++requestId.current;
    setError(null);
    const needle = q.trim();
    if (needle.length < 1) {
      setRes(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const out = await api.searchCase(caseId, needle, 400);
          if (my === requestId.current) {
            setRes(out);
            setError(null);
            setActiveIdx(0);
          }
        } catch (err) {
          if (my === requestId.current) setError(err instanceof Error ? err.message : String(err));
        } finally {
          if (my === requestId.current) setBusy(false);
        }
      })();
    }, 260);
    return () => window.clearTimeout(timer);
  }, [q, open, caseId]);

  // 索引任务结束 → 刷新状态并重跑当前查询
  useEffect(() => {
    if (!job || job.status !== 'done') return;
    if (job.kind !== 'ocr_index') return;
    void refreshStatus();
    setToast({ kind: 'success', text: `全文档索引完成：${String((job.result?.pages as number) ?? 0)} 页` });
    if (q.trim()) setQ((prev) => `${prev} `);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  const hits = res?.hits ?? [];
  const groups = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const hit of hits) {
      const key = hit.doc ?? hit.md5;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(hit);
    }
    return [...map.entries()];
  }, [hits]);

  const goto = useCallback(
    (hit: SearchHit) => {
      navigate({md5:hit.md5,page:hit.page,box:hit.box});
      setMini(true); // 收起面板，别挡住刚框住的那一行
    },
    [],
  );

  async function startIndex() {
    if (!caseId) return;
    setError(null);
    try {
      const started = await api.ocrQueue(caseId);
      setJobId(started.id);
      useLiveStore.getState().upsertJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (!hits.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(hits.length - 1, i + 1));
      goto(hits[Math.min(hits.length - 1, activeIdx + 1)]);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
      goto(hits[Math.max(0, activeIdx - 1)]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (hits[activeIdx]) goto(hits[activeIdx]);
    }
  }

  if (!open) return null;

  if (mini) {
    return (
      <div className="search-mini" tabIndex={-1} ref={el=>{if(el&&!el.contains(document.activeElement))el.focus()}} onKeyDown={e=>{if(e.key==='Enter'&&e.target!==e.currentTarget)return;e.stopPropagation();onKeyDown(e)}}>
        {[-1,1].map(d=><button key={d} className="icon-btn" disabled={!hits[activeIdx+d]} title={d<0?'上一条':'下一条'} onClick={()=>{setActiveIdx(activeIdx+d);goto(hits[activeIdx+d])}}><Icon name={d<0?'ChevronUp':'ChevronDown'}/></button>)}
        <span className="search-mini-q">「{q.trim()}」</span>
        <span className="search-mini-meta">
          {hits.length ? `${activeIdx + 1}/${hits.length}` : '无结果'}
        </span>
        <button className="search-mini-open" onClick={() => setMini(false)}>
          展开结果
        </button>
        <button className="search-mini-close" onClick={onClose} title="关闭搜索">
          ✕
        </button>
      </div>
    );
  }

  const indexedPct =
    status && status.total_pages > 0 ? Math.round((status.indexed_pages / status.total_pages) * 100) : 0;
  const runningIndex = job?.status === 'running' || job?.status === 'pending';
  const indexPct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;

  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="modal modal--search"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <header className="modal-head">
          <div style={{ flex: 1 }}>
            <h2>全文搜索</h2>
            <div className="modal-sub">
              {status
                ? `索引 ${status.indexed_pages}/${status.total_pages} 页 · ${status.documents.length} 份文档`
                : '正在读取索引状态…'}
              {status && !status.complete && ` · 可运行整份文档 OCR 补全索引`}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </header>

        <div className="search-input-row">
          <input
            ref={inputRef}
            className="input input--search"
            placeholder="输入关键词（跨全部文档，含扫描件 OCR 文本）"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {busy && <span className="search-spinner" />}
        </div>

        {status && !status.complete && (
          <div className="search-indexbar">
            <span>索引完整度 {indexedPct}%</span>
            <div className="job-bar job-bar--slim">
              <div className="job-bar-fill" style={{ width: `${runningIndex ? indexPct : indexedPct}%` }} />
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void startIndex()} disabled={runningIndex}>
              {runningIndex ? `${job?.done ?? 0}/${job?.total ?? 0}` : '整份文档 OCR'}
            </button>
          </div>
        )}

        <div className="modal-body search-body">
          {error && <div className="form-error">{error}</div>}
          {!q.trim() && <div className="search-empty">输入关键词查找原文。未建立索引的文档可先运行整份文档 OCR。</div>}
          {q.trim() && !busy && res && hits.length === 0 && (
            <div className="search-empty">没有找到「{q.trim()}」{res.indexed_pages === 0 ? '（该项目还没有索引）' : ''}</div>
          )}
          {groups.map(([docName, list]) => (
            <div key={docName} className="search-group">
              <div className="search-group-head">
                {docName}
                <em>{list.length} 处</em>
              </div>
              {list.map((hit, i) => {
                const flat = hits.indexOf(hit);
                return (
                  <button
                    key={`${hit.md5}-${hit.page}-${i}`}
                    className={`search-hit ${flat === activeIdx ? 'is-active' : ''}`}
                    onClick={() => {
                      setActiveIdx(flat);
                      goto(hit);
                    }}
                    title={hit.text}
                  >
                    <span className="search-hit-page">第 {hit.page} 页</span>
                    <span className="search-hit-text">{hit.snippet || hit.text}</span>
                    <span className={`search-hit-kind ${hit.kind === 'ocr' ? 'is-ocr' : ''}`}>
                      {hit.kind === 'ocr' ? 'OCR' : '文字'}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <footer className="modal-foot search-foot">
          <span className="search-tip">↑↓ 切换 · {keys.enter} 跳转 · Esc 关闭</span>
          {res && <span className="search-count">{res.total} 条结果</span>}
          <button className="btn btn--ghost" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
