import { useEffect, useState } from 'react';
import { useAppStore } from '../store/useAppStore';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 打开「导入」对话框（.smap 开放包），不需要先有项目 */
  onImport?: () => void;
}

export default function CaseLibraryModal({ open, onClose, onImport }: Props) {
  const cases = useAppStore((s) => s.cases);
  const caps = useAppStore((s) => s.caps);
  const createCase = useAppStore((s) => s.createCase);
  const openCaseById = useAppStore((s) => s.openCaseById);
  const openCaseByDir = useAppStore((s) => s.openCaseByDir);
  const refreshCases = useAppStore((s) => s.refreshCases);

  const [name, setName] = useState('');
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      void refreshCases();
      setDir(caps?.data_root ?? '');
    }
  }, [open, caps?.data_root, refreshCases]);

  if (!open) return null;

  const pickDir = async () => {
    const picked = await window.yj.pickDirectory();
    if (picked) setDir(picked);
  };

  const submitCreate = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const ok = await createCase(name.trim(), dir.trim() || null);
    setBusy(false);
    if (ok) {
      setName('');
      onClose();
    }
  };

  const openExisting = async (id: string) => {
    await openCaseById(id);
    onClose();
  };

  const openFolder = async () => {
    const picked = await window.yj.pickDirectory();
    if (!picked) return;
    const ok = await openCaseByDir(picked);
    if (ok) onClose();
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>阅读库</h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </header>

        <div className="modal-body modal-body--two">
          <section className="case-list">
            <div className="section-label">已有项目（{cases.length}）</div>
            {cases.length === 0 && <div className="case-empty">还没有项目，右侧新建一个</div>}
            {cases.map((c) => (
              <button key={c.id} className="case-row" onClick={() => void openExisting(c.id)}>
                <span className="case-name">{c.name}</span>
                <span className="case-meta">
                  {c.doc_count} 份文档 · {c.page_total} 页
                </span>
                <span className="case-dir" title={c.dir}>
                  {shortDir(c.dir)}
                </span>
              </button>
            ))}
            {onImport && (
              <button
                className="btn btn--ghost btn--block"
                onClick={() => {
                  onClose();
                  onImport();
                }}
              >
                导入 .smap 开放包
              </button>
            )}
            <button className="btn btn--ghost btn--block" onClick={() => void openFolder()}>
              打开其他目录中的项目…
            </button>
          </section>

          <section className="case-create">
            <div className="section-label">新建项目</div>
            <label className="field">
              <span>项目名称</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：05 许杰荣 诈骗罪"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitCreate();
                }}
              />
            </label>
            <label className="field">
              <span>存放目录</span>
              <div className="field-row">
                <input value={dir} readOnly placeholder={caps?.data_root ?? '默认：本地阅读库'} />
                <button className="btn" onClick={() => void pickDir()}>
                  选择…
                </button>
              </div>
            </label>
            <p className="hint">
              新建项目后会在该目录下生成 <code>.smap_work/</code>（SQLite 主库 + 截图 + 缓存），
              文档原件复制进 <code>.smap_work/documents/</code>，整个项目目录即可迁移。
            </p>
            <button className="btn btn--primary btn--block" disabled={!name.trim() || busy} onClick={() => void submitCreate()}>
              {busy ? '创建中…' : '新建并打开'}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}

function shortDir(dir: string): string {
  const home = `/Users/${dir.split('/')[2] ?? ''}`;
  return dir.startsWith(home) ? `~${dir.slice(home.length)}` : dir;
}
