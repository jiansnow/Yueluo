import { useAppStore } from '../../store/useAppStore';
import { usePdfStore } from '../../store/usePdfStore';
import { MARKS, findMark } from '../../types/anchor';
import { api } from '../../services/api';

/**
 * M2 的左侧验证列表：把摘录锚点按页码排开，点一条就跳右侧对应红框。
 * M3 换 60fps 导图画布后，这份列表降级为「摘录清单」侧栏。
 */
export default function AnchorList() {
  const md5 = usePdfStore((s) => s.md5);
  const anchors = usePdfStore((s) => s.anchors);
  const selectedId = usePdfStore((s) => s.selectedAnchorId);
  const jumpToAnchor = usePdfStore((s) => s.jumpToAnchor);
  const deleteAnchor = usePdfStore((s) => s.deleteAnchor);
  const recolorAnchor = usePdfStore((s) => s.recolorAnchor);
  const pages = usePdfStore((s) => s.pageCount);
  const documents = useAppStore((s) => s.documents);
  const selectedMd5 = useAppStore((s) => s.selectedMd5);
  const doc = documents.find((d) => d.md5 === selectedMd5) ?? null;

  if (!md5 || !doc) return null;

  return (
    <div className="anchor-list">
      <div className="anchor-list-head">
        <span>摘录清单</span>
        <span className="anchor-list-meta">
          {anchors.length} 条 / {pages} 页
        </span>
      </div>

      {anchors.length === 0 && (
        <div className="anchor-empty">
          右侧 PDF 上<strong>拖一个方框</strong>，或选中文字后点颜色按钮，摘录就会落到这里。
          <span className="anchor-empty-hint">
            扫描件松手即识别原文（本地离线 OCR），文字页直接用文字层取字。
          </span>
        </div>
      )}

      {anchors.map((a, i) => (
        <div
          key={a.id}
          className={`anchor-row ${a.id === selectedId ? 'is-active' : ''}`}
          onClick={() => jumpToAnchor(a.id, a.page)}
        >
          <div className="anchor-row-top">
            <span className="anchor-idx">{String(i + 1).padStart(2, '0')}</span>
            <span className="anchor-page">P{a.page}</span>
            <span
              className="anchor-color"
              style={{ background: a.color }}
              title="切换颜色"
              onClick={(e) => {
                e.stopPropagation();
                const index = MARKS.findIndex(mark => mark===findMark(a.color));
                const next = MARKS[(index+1) % MARKS.length].value;
                void recolorAnchor(a.id, next);
              }}
            />
            <span className="anchor-quote">
              {a.quote_text
                ? a.quote_text.replace(/\s+/g, ' ').slice(0, 60)
                : a.crop_image
                  ? '（框内未识别出文字）'
                  : '（识别中…）'}
            </span>
            <button
              className="anchor-del"
              title="删除这条摘录"
              onClick={(e) => {
                e.stopPropagation();
                void deleteAnchor(a.id);
              }}
            >
              ✕
            </button>
          </div>
          {a.crop_image && (
            <img
              className="anchor-thumb"
              src={api.anchorCropUrlSync(md5, a.id)}
              alt="摘录缩略图"
              loading="lazy"
              draggable={false}
            />
          )}
        </div>
      ))}
    </div>
  );
}
