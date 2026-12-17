import { useEffect, useMemo, useRef, useState } from 'react';
import type { MindCard } from '../types/mindmap';
import { cardText, groupCards } from '../mindmap/layout';
import { usePane } from '../store/reading';
import { useMapStore } from '../store/useMapStore';
import { navigate } from '../services/navigate';
import { Icon } from './Ui';

interface Row { card: MindCard; depth: number; branch: string; text: string; count: number }

export default function CaseOutline({query}: {query: string}) {
  const cards = useMapStore(s => s.cards);
  const selected = useMapStore(s => s.selectedId);
  const children = useMemo(() => groupCards(cards), [cards]);
  const roots = (children.get(null) ?? []).filter(c=>c.float_origin==null);
  const loose = (children.get(null) ?? []).length-roots.length;
  const [folded, setFolded] = useState(() => new Set(roots.length > 1 ? roots.map(c => c.id) : []));
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const result: Row[] = [];
    function visit(card: MindCard, depth: number, branch: string) {
      const text = cardText(card);
      const kids = children.get(card.id) ?? [];
      const quote = card.anchor?.quote ?? '';
      if (!term || (text + '\n' + quote).toLowerCase().includes(term)) {
        result.push({card, depth, branch, text, count: kids.length});
      }
      if (term || !folded.has(card.id)) {
        for (const child of kids) visit(child, depth + 1, branch);
      }
    }
    for (const root of children.get(null) ?? []) if(root.float_origin==null) visit(root, 0, cardText(root));
    for (const root of children.get(null) ?? []) if(root.float_origin!=null) visit(root, 1, "独立卡片");
    return result;
  }, [children, term, folded]);

  // 只展开大纲中通往选中节点的路径，不改动项目里的导图折叠状态。
  useEffect(() => {
    if (!selected || term) return;
    const byId = new Map(cards.map(c => [c.id, c]));
    setFolded(prev => {
      const next = new Set(prev);
      let id = byId.get(selected)?.parent_id;
      for (let i=0; id && i<cards.length; i++) {
        next.delete(id);
        id = byId.get(id)?.parent_id;
      }
      return next.size === prev.size ? prev : next;
    });
  }, [selected, term, cards]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [term]);
  useEffect(() => {
    if (term) return;
    const frame = requestAnimationFrame(() => list.current?.querySelector('.active')?.scrollIntoView({block:'nearest'}));
    return () => cancelAnimationFrame(frame);
  }, [selected, term]);

  function toggle(id: string) {
    setFolded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function locate(card: MindCard) {
    const pane = usePane.getState();
    if (pane.mode === 'pdf') pane.show('both');
    useMapStore.getState().focusCard(card.id);
    if (card.anchor?.md5 && card.anchor_id) {
      navigate({md5:card.anchor.md5, page:card.anchor.page, anchor:card.anchor_id});
    }
  }
  const hasBranches = cards.length > roots.length;
  return <>
    <div className="outline-options">
      <span>{term ? rows.length+' 个结果' : roots.length+' 个分支'+(loose?' · '+loose+' 张独立卡片':'')}</span>
      {!term && hasBranches && <button onClick={() => setFolded(folded.size ? new Set() : new Set(roots.map(c => c.id)))}>
        {folded.size ? '全部展开' : '仅看顶层'}
      </button>}
    </div>
    <div className="drawer-list outline" ref={list}>
      {rows.map(({card,depth,branch,text,count}) => {
        const index = text.toLowerCase().indexOf(term);
        const current = card.id === selected;
        return <div key={card.id} className={'outline-row'+(current?' active':'')+(depth?'':' heading')}
          style={{paddingLeft:term ? 6 : 2+Math.min(depth,4)*12}}>
          {!term && (count ? <button className="tree-toggle" aria-expanded={!folded.has(card.id)}
            title={folded.has(card.id)?'展开下级':'收起下级'} onClick={()=>toggle(card.id)}>
            <Icon name={folded.has(card.id)?'ChevronRight':'ChevronDown'} size={14}/>
          </button> : <span className="tree-dot" />)}
          <button className="tree-link" title={text} aria-current={current} onClick={()=>locate(card)}>
            {card.float_origin!=null && <small>独立卡片</small>}
            {term && depth>0 && card.float_origin==null && <small className="ellipsis">{branch}</small>}
            <span>{term && index>=0 ? <>{text.slice(0,index)}<mark>{text.slice(index,index+term.length)}</mark>{text.slice(index+term.length)}</> : text}</span>
            {card.anchor?.md5 && <small>原文 · 第 {card.anchor.page} 页</small>}
          </button>
        </div>
      })}
      {!rows.length && <div className="blank"><Icon name="ListTree" size={24}/>{term?'没有匹配的节点':'暂无节点'}</div>}
    </div>
    <footer>共 {cards.length.toLocaleString()} 个节点</footer>
  </>;
}
