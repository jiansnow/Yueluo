import {useShortcuts} from '../shortcuts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type SmapInfo } from '../services/api';
import { useAppStore } from '../store/useAppStore';
import { useJob, useLiveStore } from '../store/useLiveStore';

export type SmapMode = 'export' | 'import';

interface Props {
  open: boolean;
  mode: SmapMode;
  /** 双击 .smap 或从首页选定文件时带进来的路径 */
  initialPath?: string | null;
  onClose: () => void;
}

function humanSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

/**
 * `.smap` 导出/导入对话框：
 * 严格遵循「先点导入选文件 → 再弹窗输密码 → 后台进度条还原」的自然交互流程。
 */
export default function SmapDialog({ open, mode, initialPath, onClose }: Props) {
  const keys=useShortcuts();
  const activeCase = useAppStore((s) => s.activeCase);
  const documents = useAppStore((s) => s.documents);
  const refreshCases = useAppStore((s) => s.refreshCases);
  const openCaseById = useAppStore((s) => s.openCaseById);
  const setToast = useAppStore((s) => s.setToast);

  const [includeDocs, setIncludeDocs] = useState(false);
  const [password, setPassword] = useState('');
  const [outPath, setOutPath] = useState<string | null>(null);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [info, setInfo] = useState<SmapInfo | null>(null);


  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const handled = useRef<string | null>(null);
  const pwInputRef = useRef<HTMLInputElement>(null);

  const defaultName = useMemo(
    () => `${(activeCase?.name ?? '项目').replace(/[/:]/g, '_')}-${stamp()}.smap`,
    [activeCase?.name],
  );

  useEffect(() => {
    if (!open) {
      setError(null);
      setJobId(null);
      setInfo(null);
      setImportPath(null);
      setPassword('');
      handled.current = null;
      return;
    }

    if (mode === 'import') {
      if (initialPath) {
        void inspectSmap(initialPath);
      } else {
        // 先选文件，再决定是否输密码
        void pickSmapFile(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, initialPath]);

  // 选定需要密码的文件后自动聚焦密码框
  useEffect(() => {
    if (!open) return;
    if ((info?.encrypted && !jobId)) {
      window.setTimeout(() => pwInputRef.current?.focus(), 60);
    }
  }, [open, info?.encrypted, jobId]);

  useEffect(() => {
    if (!job || !jobId || handled.current === jobId) return;
    if (job.status === 'done') {
      handled.current = jobId;
      const result = (job.result ?? {}) as Record<string, unknown>;
      if (job.kind === 'smap_export') {
        setToast({
          kind: 'success',
          text: `已导出 ${String(result.path ?? '')}（${humanSize(Number(result.size) || 0)}）`,
        });
        onClose();
      } else if (job.kind === 'smap_import') {
        const caseId = String(result.case_id ?? '');
        const warnings = (result.warnings as string[]) ?? [];
        void (async () => {
          await refreshCases();
          if (caseId) await openCaseById(caseId);
          const docs = Number(result.documents ?? result.documents_packed ?? 0);
          const missing = (result.missing_docs as string[]) ?? [];
          setToast({
            kind: missing.length ? 'info' : 'success',
            text:
              `已导入「${String(result.case_name ?? '项目')}」：${String(result.cards ?? 0)} 张卡片 / ${String(result.anchors ?? 0)} 个锚点 / ${docs} 份文档` +
              (missing.length
                ? `；${missing.length} 份文档待匹配，导入对应 PDF 后会自动关联`
                : warnings.length
                  ? `（${warnings.length} 条提示）`
                  : ''),
          });
          onClose();
        })();
      }
    } else if (job.status === 'error' || job.status === 'cancelled') {
      handled.current = jobId;
      setError(job.error || job.message || '任务失败');
      // 密码输错时保留已选文件，清空 jobId 让用户直接重输密码再试，无需重选文件
      setJobId(null);
      window.setTimeout(() => {
        pwInputRef.current?.focus();
        pwInputRef.current?.select();
      }, 60);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  async function inspectSmap(path: string) {
    setError(null);
    setInfo(null);
    setImportPath(path);
    try {
      const res = await api.smapInspect(path);
      setInfo(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function pickSmapFile(closeOnCancel = false) {
    const path = await window.yj.pickSmap();
    if (!path) {
      if (closeOnCancel) onClose();
      return;
    }
    await inspectSmap(path);
  }

  async function pickSave() {
    const path = await window.yj.pickSmapSave(defaultName);
    if (path) setOutPath(path);
  }

  async function startExport() {
    if (!activeCase) return;
    setError(null);
    const target = outPath ?? (await window.yj.pickSmapSave(defaultName));
    if (!target) return;
    setOutPath(target);
    try {
      const started = await api.smapExport(activeCase.id, {
        out_path: target,
        include_documents: includeDocs,
        password: password.trim() || null,
      });
      setJobId(started.id);
      useLiveStore.getState().upsertJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function startImport() {
    if (!importPath) return;
    if (info?.encrypted && !password.trim()) {
      setError('这个 .smap 包已加密，请输入密码');
      pwInputRef.current?.focus();
      return;
    }
    setError(null);
    try {
      const started = await api.smapImport(importPath, password.trim() || null);
      setJobId(started.id);
      useLiveStore.getState().upsertJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!open) return null;

  // 在尚未选定文件（等待系统文件选择框返回）时暂不闪烁空弹窗
  if (mode === 'import' && !importPath && !error) return null;

  const running = job?.status === 'running' || job?.status === 'pending';
  const pct = job && job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;

  return (
    <div className="overlay" onClick={running ? undefined : onClose}>
      <div
        className="modal modal--smap"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2>
              {mode === 'export'
                ? '导出 .smap 开放包'
                  : '导入 .smap 开放包'}
            </h2>
            <div className="modal-sub">
              {mode === 'export'
                ? '支持可选密码保护。项目名称和文档清单始终以明文保存。'
                  : '导入后在阅读库新建项目并自动打开，导图、截图、红框全部还原'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={running} title="关闭">
            ✕
          </button>
        </header>

        <div className="modal-body">
          {mode === 'export' ? (
            <>
              <div className="field">
                <span>包含内容</span>
                <div className="seg">
                  <button
                    className={`seg-btn ${includeDocs ? '' : 'is-on'}`}
                    onClick={() => setIncludeDocs(false)}
                    disabled={running}
                  >
                    仅导图轻量包
                    <em>卡片 + 锚点 + 缩略图，几百 KB～几 MB</em>
                  </button>
                  <button
                    className={`seg-btn ${includeDocs ? 'is-on' : ''}`}
                    onClick={() => setIncludeDocs(true)}
                    disabled={running}
                  >
                    含文档完整包
                    <em>{documents.length} 份 PDF 原件也会打进去</em>
                  </button>
                </div>
              </div>

              <div className="field">
                <span>密码保护（可选）</span>
                <input
                  className="input"
                  type="password"
                  placeholder="选填，导图及附件加密，项目清单仍可见"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={running}
                />
              </div>

              <div className="field">
                <span>保存到</span>
                <div className="path-row">
                  <input
                    className="input"
                    value={outPath ?? ''}
                    onChange={(e) => setOutPath(e.target.value)}
                    placeholder="点右侧选择位置，或直接粘贴完整路径"
                    spellCheck={false}
                  />
                  <button className="btn btn--ghost" onClick={() => void pickSave()} disabled={running}>
                    选择位置
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="smap-summary">
                <div className="smap-summary-title">
                  {info?.case.name ?? (importPath ? baseName(importPath) : '未选择文件')}
                </div>
                {info && (
                  <>
                    <div className="smap-summary-grid">
                      <span>卡片 {info.stats.cards ?? 0}</span>
                      <span>锚点 {info.stats.anchors ?? 0}</span>
                      <span>缩略图 {info.stats.assets ?? 0}</span>
                      <span>文档 {info.stats.documents ?? 0}</span>
                      <span>共 {info.stats.pages ?? 0} 页</span>
                      <span>{humanSize(info.size)}</span>
                    </div>
                    <div className="smap-summary-tags">
                      {info.options.include_documents ? <b className="tag tag--ok">含文档</b> : <b className="tag">仅导图</b>}
                      {info.encrypted ? <b className="tag tag--warn">已加密</b> : <b className="tag">未加密</b>}
                    </div>
                  </>
                )}
                <div style={{ marginTop: 8 }}>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void pickSmapFile(false)}
                    disabled={running}
                  >
                    重新选择文件
                  </button>
                </div>
              </div>

              {(info?.encrypted || password) && (
                <div className="field">
                  <span>请输入密码</span>
                  <input
                    ref={pwInputRef}
                    className="input"
                    type="password"
                    placeholder={'输入导出时设置的密码，按 '+keys.enter+' 导入'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !running) void startImport();
                    }}
                    disabled={running}
                  />
                </div>
              )}

            </>
          )}

          {job && (
            <div className="job-box">
              <div className="job-head">
                <span>{job.message || job.stage || job.title}</span>
                <span className="job-pct">
                  {job.total ? `${job.done}/${job.total}` : ''} {job.status === 'running' ? `${pct}%` : ''}
                </span>
              </div>
              <div className="job-bar">
                <div className="job-bar-fill" style={{ width: `${job.status === 'done' ? 100 : pct}%` }} />
              </div>
              {job.status === 'error' && <div className="job-err">{job.error}</div>}
            </div>
          )}

          {error && <div className="form-error">{error}</div>}
        </div>

        <footer className="modal-foot">
          <button className="btn btn--ghost" onClick={onClose} disabled={running}>
            {job?.status === 'done' ? '完成' : '取消'}
          </button>
          {mode === 'export' ? (
            <button className="btn btn--primary" onClick={() => void startExport()} disabled={!activeCase || running}>
              {running ? '正在打包…' : '开始导出'}
            </button>
          ) : (
            <button
              className="btn btn--primary"
              onClick={() => void startImport()}
              disabled={!importPath || !info || running}
            >
              {running ? '正在导入…' : '导入并打开'}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
