import {mockIPC, mockWindows} from '@tauri-apps/api/mocks';
import {useAppStore} from '../src/store';
import type {TabItem} from '../src/types';
let acknowledged = 0;
let failRead = false;
const incoming: TabItem = {id:'incoming',noteId:'new-note',title:'Research',relativePath:'research.md',rootName:'Notes',mode:'edit',draftContent:'# Unsaved draft',expectedHash:'original',isDirty:true,scrollTop:287,targetLine:null,targetHeading:null,hasExternalUpdate:false};
mockWindows('main');
mockIPC((cmd) => {
  if (cmd === 'get_window_transfer') return incoming;
  if (cmd === 'read_note') {
    if (failRead) throw new Error('disk unavailable');
    return {note:{id:'new-note',content_hash:'external'}, content:'# Disk', frontmatter:{},sections:[],read_only:false};
  }
  if (cmd === 'complete_window_transfer') acknowledged++;
  return null;
});
const assert = (ok: unknown, text: string) => {if (!ok) throw new Error(text);};
async function run() {
  const existing = {...incoming,id:'existing',noteId:'existing-note',draftContent:'# Existing draft'};
  useAppStore.setState({tabs:[existing],activeTabId:existing.id,noteDetails:{}});
  await useAppStore.getState().receiveTab();
  let state = useAppStore.getState();
  assert(state.tabs.length === 2, 'existing tabs must be retained');
  assert(state.tabs[1].draftContent === incoming.draftContent && state.tabs[1].isDirty, 'unsaved draft must survive');
  assert(state.tabs[1].scrollTop === 287 && state.tabs[1].hasExternalUpdate, 'scroll and external change must survive');
  assert(acknowledged === 1, 'acknowledge only after successful receive');
  await state.receiveTab();
  assert(useAppStore.getState().tabs.length === 2 && acknowledged === 1, 'duplicate must not overwrite or acknowledge');
  useAppStore.setState({tabs:[existing],activeTabId:existing.id}); failRead = true;
  await useAppStore.getState().receiveTab();
  assert(useAppStore.getState().tabs.length === 1 && acknowledged === 1, 'failed read must not acknowledge or alter tabs');
  document.getElementById('result')!.textContent = 'PASS: existing tabs, unsaved draft, scroll position, external changes preserved\nPASS: duplicate and failed read retain source via no acknowledgement\nALL TRANSFER TESTS PASSED';
}
run().catch(e => {document.getElementById('result')!.textContent = 'FAIL: '+String(e);});
