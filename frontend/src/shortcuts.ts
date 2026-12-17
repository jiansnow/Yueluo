import { useAppStore } from './store/useAppStore';

export function shortcutsFor(platform: string){
  const mac=platform==='darwin';
  const mod=mac?'⌘ Command':'Ctrl';
  const alt=mac?'⌥ Option':'Alt';
  const enter=mac?'Return':'Enter';
  return {
    mac, platform:mac?'macOS':platform==='win32'?'Windows':'Linux',
    mod,alt,enter,
    find:mod+' + F',search:mod+' + Shift + F',create:mod+' + N',
    undo:mod+' + Z', redo:mac?mod+' + Shift + Z':'Ctrl + Y',
    save:mod+' + '+enter, box:alt+' + Q',
  };
}

const keys={darwin:shortcutsFor('darwin'),win32:shortcutsFor('win32'),linux:shortcutsFor('linux')};
export function useShortcuts(){
  return useAppStore(s=>s.config?.platform==='darwin'?keys.darwin:
    s.config?.platform==='win32'?keys.win32:keys.linux);
}
