import { comparisonContextLabel } from './filters.js';
import { numVal } from './numbers.js';
import { resolveCountryName } from './players.js';
import { state } from './state.js';
import { minutesSummary } from './statistics.js';

const SHORTLIST_STORAGE_KEY = 'ruedaPercentiles_shortlist_v1';
const SHORTLISTS_STORAGE_KEY = 'ruedaPercentiles_shortlists_v2';
export const SHORTLIST_STATES = ['Pendiente', 'Descartado', 'Prioridad baja', 'Prioridad media', 'Prioridad alta', 'Prioridad máxima'];

export function shortlistKey(row){
  if(!row) return '';
  return [state.playerCol ? row[state.playerCol] : '', state.teamCol ? row[state.teamCol] : '', state.ageCol ? row[state.ageCol] : '']
    .map(v => String(v ?? '').trim().toLowerCase()).join('|');
}
function safeListName(value){
  return String(value || 'Seguimiento sin nombre').trim().replace(/\s+/g, ' ').slice(0, 80) || 'Seguimiento sin nombre';
}
function normalizeShortlistStatus(status, item={}){
  if(SHORTLIST_STATES.includes(status)) return status;
  // Los estados anteriores se traducen sin borrar el seguimiento: lo que ya
  // estaba recomendado queda arriba; el resto vuelve a pendiente de decisión.
  if(status === 'Recomendado') return 'Prioridad máxima';
  if(['Ver video', 'Evaluado'].includes(status)) return 'Pendiente';
  if(['Prioridad alta', 'Prioridad media', 'Prioridad baja'].includes(item.priority)) return item.priority;
  return 'Pendiente';
}
function migrateShortlistStatuses(store){
  let changed = false;
  Object.values(store.lists || {}).forEach(list => {
    if(!Array.isArray(list.items)) { list.items = []; changed = true; return; }
    list.items.forEach(item => {
      const next = normalizeShortlistStatus(item.status, item);
      if(item.status !== next){ item.status = next; changed = true; }
    });
  });
  if(changed) try{ localStorage.setItem(SHORTLISTS_STORAGE_KEY, JSON.stringify(store)); }catch(e){}
  return store;
}
function fileShortlistId(file){
  // Mismo archivo = misma lista incluso después de recargar la página.
  const source = `${file?.name || ''}|${file?.size || 0}|${file?.lastModified || 0}`;
  let hash = 2166136261;
  for(let i=0; i<source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return `archivo_${(hash >>> 0).toString(36)}`;
}
function nameFromFile(file){
  const raw = String(file?.name || 'Seguimiento').replace(/\.[^.]+$/, '');
  return safeListName(raw);
}
function loadShortlistStore(){
  try{
    const parsed = JSON.parse(localStorage.getItem(SHORTLISTS_STORAGE_KEY) || 'null');
    if(parsed && parsed.lists && typeof parsed.lists === 'object') return migrateShortlistStatuses(parsed);
  }catch(e){ /* se reconstruye abajo */ }
  // Migración sin pérdida: el seguimiento previo queda disponible como una
  // lista histórica, separado de los nuevos Excels.
  let legacy = [];
  try{
    const parsedLegacy = JSON.parse(localStorage.getItem(SHORTLIST_STORAGE_KEY) || '[]');
    legacy = Array.isArray(parsedLegacy) ? parsedLegacy : [];
  }catch(e){ legacy = []; }
  const legacyId = 'historial_anterior';
  const store = {
    activeId: legacyId,
    lists: {
      [legacyId]: { id:legacyId, name:'Seguimiento anterior', sourceName:'Datos previos', items:legacy, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString() },
    },
  };
  try{ localStorage.setItem(SHORTLISTS_STORAGE_KEY, JSON.stringify(store)); }catch(e){}
  return migrateShortlistStatuses(store);
}
function saveShortlistStore(store){
  try{ localStorage.setItem(SHORTLISTS_STORAGE_KEY, JSON.stringify(store)); return true; }
  catch(e){ alert('No se pudo guardar el seguimiento en este navegador.'); return false; }
}
function activeShortlist(store=loadShortlistStore()){
  const id = state.shortlistId || store.activeId || 'historial_anterior';
  const list = store.lists[id] || store.lists[store.activeId] || Object.values(store.lists)[0];
  if(list) state.shortlistId = list.id;
  return list || null;
}
export function loadShortlist(){
  return activeShortlist()?.items || [];
}
function saveShortlist(items){
  const store = loadShortlistStore();
  const list = activeShortlist(store);
  if(!list) return false;
  list.items = Array.isArray(items) ? items : [];
  list.updatedAt = new Date().toISOString();
  store.activeId = list.id;
  return saveShortlistStore(store);
}
export function activateShortlistForFile(file){
  const store = loadShortlistStore();
  const id = fileShortlistId(file);
  if(!store.lists[id]){
    const now = new Date().toISOString();
    store.lists[id] = { id, name:nameFromFile(file), sourceName:file?.name || 'Excel', items:[], createdAt:now, updatedAt:now };
  }
  store.activeId = id;
  state.shortlistId = id;
  saveShortlistStore(store);
  return store.lists[id];
}
export function currentShortlistInfo(){
  const list = activeShortlist();
  return list ? { id:list.id, name:list.name, sourceName:list.sourceName, createdAt:list.createdAt } : {id:'',name:'Seguimiento',sourceName:''};
}
export function renameCurrentShortlist(name){
  const store = loadShortlistStore();
  const list = activeShortlist(store);
  if(!list) return null;
  list.name = safeListName(name);
  list.updatedAt = new Date().toISOString();
  saveShortlistStore(store);
  return list;
}
export function isShortlisted(row){ return loadShortlist().some(item => item.key === shortlistKey(row)); }
export function getShortlistItem(row){ return loadShortlist().find(item => item.key === shortlistKey(row)) || null; }
export function upsertShortlist(row, snapshot={}){
  const key = shortlistKey(row);
  if(!key) return null;
  const items = loadShortlist();
  const idx = items.findIndex(item => item.key === key);
  const existing = idx >= 0 ? items[idx] : {};
  const next = {
    ...existing, ...snapshot, key,
    minuteInfo: minutesSummary(row), minuteContext: comparisonContextLabel(),
    name: state.playerCol ? String(row[state.playerCol] ?? '') : 'Jugador',
    team: state.teamCol ? String(row[state.teamCol] ?? '') : '',
    age: state.ageCol ? numVal(row, state.ageCol) : null,
    minutes: state.minutesCol ? numVal(row, state.minutesCol) : null,
    foot: state.footCol ? String(row[state.footCol] ?? '') : '',
    nationality: resolveCountryName(row),
    addedAt: existing.addedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: normalizeShortlistStatus(snapshot.status || existing.status, existing), note: snapshot.note ?? existing.note ?? '', evaluator: snapshot.evaluator ?? existing.evaluator ?? '',
    conclusion: snapshot.conclusion ?? existing.conclusion ?? '',
    evaluationDate: snapshot.evaluationDate ?? existing.evaluationDate ?? '',
    videoChecks: snapshot.videoChecks ?? existing.videoChecks ?? {},
  };
  if(idx >= 0) items[idx] = next; else items.unshift(next);
  saveShortlist(items);
  return next;
}
export function updateShortlistItem(key, changes){
  const items = loadShortlist();
  const idx = items.findIndex(item => item.key === key);
  if(idx < 0) return null;
  items[idx] = { ...items[idx], ...changes, updatedAt:new Date().toISOString() };
  saveShortlist(items);
  return items[idx];
}
export function removeShortlistItem(key){ saveShortlist(loadShortlist().filter(item => item.key !== key)); }
