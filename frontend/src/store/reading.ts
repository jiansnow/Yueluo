import { create } from 'zustand';

type History = {opened?:number; last?:string; pages?: Record<string, number>; star?:boolean; marks?:Record<string, number[]>};
type Book = Record<string,History>;
const key = 'studio.reading.v1';
function read():Book { try { return JSON.parse(localStorage.getItem(key) || '{}') || {} } catch { return {} } }
export const useReading = create<{
  book: Book;
  update: (id:string, changes:History)=>void;
  forget: (id:string)=>void;
  mark: (id:string, md5:string, page:number)=>void;
  remember: (id:string, md5:string, page:number)=>void;
}>((set,get)=>({
  book: read(),
  update(id,changes) {
    const book={...get().book,[id]:{...get().book[id],...changes}};
    set({book});
    try { localStorage.setItem(key,JSON.stringify(book)) } catch { console.warn('无法保存阅读位置') }
  },
  forget(id) {
    const book={...get().book};
    delete book[id];
    set({book});
    try { localStorage.setItem(key,JSON.stringify(book)) } catch { console.warn('无法更新阅读记录') }
  },
  mark(id,md5,page) {
    const marks=get().book[id]?.marks ?? {};
    const old=marks[md5] || [];
    const next=old.includes(page)? old.filter(n=>n!==page): [...old,page].sort((a,b)=>a-b);
    get().update(id,{marks:{...marks,[md5]:next}});
  },
  remember(id,md5,page) {
    const h=get().book[id];
    if(h?.last===md5 && h?.pages?.[md5]===page) return;
    get().update(id,{last:md5,pages:{...h?.pages,[md5]:page}});
  },
}));

export type Pane = 'map'|'both'|'pdf';
export const usePane = create<{mode:Pane; show:(mode:Pane)=>void; revealPdf:()=>void}>((set,get)=>({
  mode:'both', show:mode=>set({mode}), revealPdf:()=>{ if(get().mode==='map') set({mode:'both'}) }
}));
