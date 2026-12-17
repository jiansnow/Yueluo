import {useReading} from '../../store/reading';
import {useMapStore} from '../../store/useMapStore';
import { useEffect, useState } from 'react';
import { api, ApiError, type NormalizeA4Result } from '../../services/api';
import { useAppStore } from '../../store/useAppStore';
import { usePdfStore } from '../../store/usePdfStore';

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (result: NormalizeA4Result) => void;
}

const PRESETS = ['全部页面', '当前页', '自定义范围'] as const;
type Preset = (typeof PRESETS)[number];

/** 一键统一 A4：范围（全部/当前/自定义）+ 方向策略（保持原方向 / 强制纵向） */
export default function NormalizeA4Modal({ open, onClose, onDone }: Props) {
  const md5 = usePdfStore((s) => s.md5);
  const page = usePdfStore((s) => s.page);
  const pageCount = usePdfStore((s) => s.pageCount);
  const pages = usePdfStore((s) => s.pages);
  const refreshAnchors = usePdfStore((s) => s.refreshAnchors);
  const refreshCase = useAppStore((s) => s.openCaseById);
  const selectDoc = useAppStore((s) => s.selectDocument);
  const activeCase = useAppStore((s) => s.activeCase);
  const setToast = useAppStore((s) => s.setToast);

  const [preset, setPreset] = useState<Preset>('全部页面');
  const [range, setRange] = useState('');
  const [forcePortrait, setForcePortrait] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPreset('全部页面');
      setRange('');
      setForcePortrait(false);
      setError(null);
      setBusy(false);
    }
  }, [open]);

  if (!open || !md5) return null;

  const mixed = new Set(pages.map((p) => `${Math.round(p.width)}x${Math.round(p.height)}`)).size;
  const landscapeCount = pages.filter((p) => p.width > p.height).length;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.normalizeA4(md5, {
        scope: preset === '全部页面' ? 'all' : preset === '当前页' ? 'current' : 'custom',
        current_page: preset === '当前页' ? page : null,
        pages: preset === '自定义范围' ? range : null,
        force_portrait: forcePortrait,
      });
      if (result.status === 'normalized') {
        setToast({
          kind: 'success',
          text: `已统一 ${result.pages.length} 页为 A4，红框 ${result.anchors_updated} 个已同步，旧件已备份`,
        });
      } else {
        setToast({ kind: 'info', text: result.message ?? '文件未变化' });
      }
      onDone(result);
      // 新 md5 生效后重新拉项目，并把选中文档切到新 md5（否则会跳回第一份文档）
      if (activeCase) await refreshCase(activeCase.id);
      if (result.status === 'normalized' && result.md5) {
        if(activeCase){
          const r=useReading.getState(),h=r.book[activeCase.id];
          r.update(activeCase.id,{last:result.md5,pages:{...h?.pages,[result.md5]:page},marks:{...h?.marks,[result.md5]:h?.marks?.[md5]||[]}});
          await useMapStore.getState().refresh();
        }
        selectDoc(result.md5);
        // 选中文档换了新 md5，PdfViewer 会因为 selectedMd5 变化自动重载，无需手动清缓存
      }
      await refreshAnchors();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal modal--a4" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>统一页面尺寸为标准 A4</h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </header>

        <div className="modal-body">
          <p className="hint">
            共 {pageCount} 页，检测到 <b>{mixed}</b> 种页面尺寸
            {landscapeCount > 0 ? `（其中 ${landscapeCount} 页为横向）` : ''}。
            采用 pypdf 矢量重排：文字层、书签保留，不转位图不变形；原件自动备份到
            <code>.smap_work/backups/</code>。
          </p>

          <div className="a4-row">
            <span className="a4-label">应用范围</span>
            <div className="seg">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  className={`seg-btn ${preset === p ? 'is-on' : ''}`}
                  onClick={() => setPreset(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {preset === '当前页' && (
            <p className="hint">
              只处理第 <b>{page}</b> 页。
            </p>
          )}

          {preset === '自定义范围' && (
            <label className="field">
              <span>页码范围（支持 1-20, 35, 40-52）</span>
              <input
                value={range}
                onChange={(e) => setRange(e.target.value)}
                placeholder="例如：1-20, 35, 40-52"
                autoFocus
              />
            </label>
          )}

          <div className="a4-row">
            <span className="a4-label">方向策略</span>
            <div className="seg">
              <button
                className={`seg-btn ${!forcePortrait ? 'is-on' : ''}`}
                onClick={() => setForcePortrait(false)}
              >
                保持原方向（竖→竖 / 横→横）
              </button>
              <button
                className={`seg-btn ${forcePortrait ? 'is-on' : ''}`}
                onClick={() => setForcePortrait(true)}
              >
                全部强制纵向（宽页转 90°）
              </button>
            </div>
          </div>

          <p className="hint">
            缩放策略固定为「等比缩放 + 居中留白」，绝不拉伸变形。已有红框会按同一仿射变换同步平移缩放到新坐标。
          </p>

          {error && <p className="hint hint--error">{error}</p>}

          <div className="modal-actions">
            <button className="btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button
              className="btn btn--primary"
              onClick={() => void submit()}
              disabled={busy || (preset === '自定义范围' && !range.trim())}
            >
              {busy ? '处理中…' : '开始重排'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
