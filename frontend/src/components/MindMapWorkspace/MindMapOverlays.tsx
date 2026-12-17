import {MARKS,findMark} from '../../types/anchor';
import {useShortcuts} from '../../shortcuts';
import {Icon} from '../Ui';
/** 导图左栏的浮层：标题条 / 搜索 / IME 编辑框 / 小地图 / 快捷键提示（M3）。 */
import { useEffect, useRef } from 'react';
import type { MindCard } from '../../types/mindmap';

interface Props {
  title: string;
  selectedCard: MindCard | null;
  mountCard: MindCard | null;
  canDelete:boolean;
  undoDepth: number;
  redoDepth: number;
  error: string | null;
  searchOpen: boolean;
  searchTerm: string;
  searchCount: number;
  onSearchChange: (v: string) => void;
  onSearchClose: () => void;
  onSearchNext: (direction?:number) => void;
  onSearchOpen: ()=>void;
  onCreateSibling: ()=>void;
  onCenter: ()=>void;
  onEdit: ()=>void;
  showMini:boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCreateChild: () => void;
  onDelete: () => void;
  onReload: () => void;
  onRecolor: (color: string) => void;
  minimapRef: React.RefObject<HTMLCanvasElement>;
}

export default function MindMapOverlays(props: Props) {
  const keys=useShortcuts();
  const {
    title,
    selectedCard,
    mountCard,
    undoDepth,
    redoDepth,
    error,
    searchOpen,
    searchTerm,
    searchCount,
    onSearchChange,
    onSearchClose,
    onSearchNext,
    onUndo,
    onRedo,
    onCreateChild,
    onDelete,
    onReload,
    onRecolor,
    minimapRef,
  } = props;

  const inputRef = useRef<HTMLInputElement>(null);


  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen]);

  return (
    <>
      <header className="pane-title">
        <Icon name="Network"/><strong className="ellipsis">思维导图</strong>
        <div className="grow"/>
        <button className="icon-btn" title={'搜索节点 '+keys.find} onClick={props.onSearchOpen}><Icon name="Search" size={16}/></button>
        <button className="tool history-action" title={'撤销 '+keys.undo} disabled={!undoDepth} onClick={onUndo}>撤销</button>
        <button className="tool history-action" title={'重做 '+keys.redo} disabled={!redoDepth} onClick={onRedo}>重做</button>
        <i className="sep"/>
        <button className="tool" title={'同级节点 '+keys.enter} disabled={!selectedCard?.parent_id} onClick={props.onCreateSibling}>同级</button>
        <button className="tool on" title="新建子节点 Tab" onClick={onCreateChild} disabled={!selectedCard}><Icon name="Plus" size={14}/>子节点</button>
      </header>
      <div className="toolstrip">
        <button className="mount" title={'定位摘录目标 · '+mountCard?.content} onClick={props.onCenter}><Icon name="Crosshair" size={14}/>摘录至<span className="ellipsis">{mountCard?.content||'根节点'}</span></button>
        <div className="grow"/>
        {MARKS.map(c=><button key={c.value} className={'map-color '+(findMark(selectedCard?.color)===c?'marked':'')}
          disabled={!selectedCard} aria-pressed={findMark(selectedCard?.color)===c} style={{color:c.value}} title={'标为'+c.label} onClick={()=>onRecolor(c.value)}><i style={{background:c.value}}/></button>)}
        <i className="sep"/>
        <button className="icon-btn" title="编辑选中的节点" onClick={props.onEdit}><Icon name="PenLine" size={15}/></button>
        <button className="icon-btn" title="删除节点" onClick={onDelete} disabled={!props.canDelete}><Icon name="Trash2" size={15}/></button>
      </div>
      {searchOpen && (
        <div className="map-search">
          <input
            ref={inputRef}
            className="map-search-input"
            value={searchTerm}
            placeholder="搜索节点正文或原文…"
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onSearchClose();
              if (e.key === 'Enter') {
                e.preventDefault();
                onSearchNext(e.shiftKey?-1:1);
              }
            }}
          />
          <span>{searchCount} 条</span>
          <button className="icon-btn" onClick={()=>onSearchNext(-1)} title="上一条"><Icon name="ChevronUp"/></button>
          <button className="icon-btn" onClick={()=>onSearchNext(1)} title="下一条"><Icon name="ChevronDown"/></button>
          <button className="icon-btn" onClick={onSearchClose}>
            ✕
          </button>
        </div>
      )}

      <div className="map-minimap" hidden={!props.showMini}>
        <canvas ref={minimapRef} className="map-minimap-canvas" />
      </div>

      {error && <div className="map-error">{error} <button onClick={onReload}>重新加载</button></div>}
    </>
  );
}
