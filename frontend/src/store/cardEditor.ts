import { create } from 'zustand';
import { useMapStore } from './useMapStore';
import type { AnchorRecord } from '../types/anchor';

type Target = {caseId:string; cardId?:string; anchor?:AnchorRecord};
export const useCardEditor=create<{
  target:Target|null;
  openCard:(id:string)=>void;
  openAnchor:(anchor:AnchorRecord)=>void;
  close:()=>void;
}>(set=>({
  target:null,
  openCard(id) {
    const {caseId,cards}=useMapStore.getState();
    if(caseId && cards.some(c=>c.id===id))set({target:{caseId,cardId:id}});
  },
  openAnchor(anchor) {
    const {caseId,cards}=useMapStore.getState();
    const card=cards.find(c=>c.anchor_id===anchor.id);
    if(caseId)set({target:{caseId,cardId:card?.id ?? anchor.card_id ?? undefined,anchor}});
  },
  close:()=>set({target:null}),
}));
