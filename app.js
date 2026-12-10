import { PRESETS, A, PHYS, M, C, withDiscipline, disciplineCat } from './presets.js';
import { countryToFifaCode, flagCdnUrl, normalizeCountryName } from './flags.js';
import { renderModeTabs, renderCompareView } from './compare.js';
import { renderProfileView } from './profile.js';
import { renderShortlistView } from './shortlist.js';

/* =========================================================================
   RUEDA DE PERCENTILES — constructor de gráficos tipo "percentile wheel"
   Optimizado: worker para parseo, detección de columnas en una pasada,
   buildMetricLayout O(n), debounce, fix ordinal y mejoras de render.
   ========================================================================= */

const PALETTE = ['#6089D8','#4B9973','#C9A052','#C15C5C','#8A72C2','#3F9AA8','#B96E8C','#7C9C4A'];
const BUCKET = { elite:'#6089D8', above:'#4B9973', avg:'#C9A052', below:'#C15C5C' };

/* País a mostrar: prioriza la columna de nacionalidad detectada en el
   Excel (Birth country / Passport country); si no hay o no matchea a un
   país conocido, cae al campo manual "Bandera/país" del paso 4. */
/* Devuelve la lista de países candidatos para un jugador, sin duplicados:
   primero el país de nacimiento (si hay), después cada país que aparezca
   en "Passport country" (que puede traer varios separados por coma, caso
   típico de doble nacionalidad). Se usa tanto para resolver qué bandera
   mostrar como para armar el selector manual cuando hay más de un
   candidato — así el usuario elige cuál representa en vez de que la app
   adivine mal (ver casos Lookman vs. Stuani). */
function getNationalityCandidates(row){
  row = row !== undefined ? row : state.selectedRow;
  if(!row) return [];
  const birth = state.birthCol ? String(row[state.birthCol] || '').trim() : '';
  const passportRaw = state.passportCol ? String(row[state.passportCol] || '').trim() : '';
  const passportList = passportRaw.split(',').map(s => s.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];
  for(const c of [birth, ...passportList]){
    if(!c) continue;
    const key = normalizeCountryName(c);
    if(seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/* País a mostrar: si el usuario ya eligió manualmente entre varios
   candidatos (ver getNationalityCandidates), se respeta esa elección.
   Si no, se usa el país de nacimiento por default (es el caso correcto
   la mayoría de las veces); si no hay país de nacimiento, se cae al
   primer país listado en el pasaporte. Último recurso: el campo manual
   "Bandera/país" del paso 4. */
function resolveCountryName(row){
  const isSingleMode = row === undefined;
  row = isSingleMode ? state.selectedRow : row;
  if(row){
    if(isSingleMode && state.meta.selectedNationality) return state.meta.selectedNationality;
    const candidates = getNationalityCandidates(row);
    if(candidates.length) return candidates[0];
  }
  return isSingleMode ? String(state.meta.flag || '').trim() : '';
}

const state = {
  headers: [],
  rows: [],
  numericCols: [],
  playerCol: null,
  teamCol: null,
  posCol: null,
  minutesCol: null,
  footCol: null,
  ageCol: null,
  heightCol: null,
  nationCol: null,
  passportCol: null,
  birthCol: null,
  filters: [],
  categories: [],
  selectedRow: null,
  meta: {
    displayName: '', groupLabel: 'vs. jugadores del grupo', competition: '',
    club: '', season: '', flag: '', centerLabel: '', bio1: '', bio2: '', age: '',
    selectedNationality: ''
  },
  presetUI: { position: '', role: '', includePhysical: false },
  activeRanking: null, // { catName, label, col, invert }
  viewMode: 'single', // 'single' | 'compare' | 'profile' | 'shortlist'
  compare: { rowA: null, rowB: null },
  profile: { weights: {}, lastCategorySignature: null }, // weights[catName] = 0-100, suman <=100 entre todas
  profileExpanded: null,    // fila del jugador con el desglose abierto en el ranking de perfil
  profileFilters: { priority:'', ageMin:'', ageMax:'', minutesMin:'', minutesMax:'', club:'', foot:'', nationality:'', shortlisted:'' },
  profileColumns: { age:true, minutes:true, club:true, foot:false, nationality:false, shortlisted:true },
  shortlistView: 'table',   // 'table' | 'kanban'
  shortlistId: null,        // lista de seguimiento vinculada al Excel activo
  exportFormat: '4:5',
};

const SHORTLIST_STORAGE_KEY = 'ruedaPercentiles_shortlist_v1';
const SHORTLISTS_STORAGE_KEY = 'ruedaPercentiles_shortlists_v2';
const SHORTLIST_STATES = ['Pendiente', 'Descartado', 'Prioridad baja', 'Prioridad media', 'Prioridad alta', 'Prioridad máxima'];

let catSeq = 0, metSeq = 0;
const uid = (p) => p + '_' + (Date.now().toString(36)) + Math.random().toString(36).slice(2,7);

/* ---------------------------- Utilities ---------------------- */

// Wyscout cambia los encabezados al cambiar el idioma de descarga. Se
// normalizan tildes, espacios y signos para que una configuración guardada
// con una exportación en inglés pueda reutilizarse con su equivalente español.
function normalizeColumnName(value){
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Métricas que no intervienen en los presets, pero sí pueden formar parte de
// una categoría personalizada guardada por el scout.
const EXTRA_COLUMN_ALIAS_GROUPS = [
  ['player', 'jugador', 'name', 'nombre'],
  ['team', 'equipo', 'club'],
  ['team within selected timeframe', 'equipo durante el período seleccionado'],
  ['position', 'specific position', 'posición', 'posicion', 'posición específica', 'posicion especifica'],
  ['age', 'edad'], ['minutes played', 'minutos jugados'], ['matches played', 'partidos jugados'],
  ['birth country', 'país de nacimiento', 'pais de nacimiento'], ['passport country', 'passport', 'pasaporte'],
  ['preferred foot', 'foot', 'pie'], ['market value', 'valor de mercado transfermarkt'],
  ['contract expires', 'contract expiration', 'vencimiento contrato'], ['height', 'altura'], ['weight', 'peso'], ['on loan', 'en prestamo', 'en préstamo'],
  ['duels per 90', 'duelos/90'], ['duels won, %', 'duelos ganados, %'],
  ['yellow cards', 'tarjetas amarillas'], ['yellow cards per 90', 'tarjetas amarillas/90'],
  ['red cards', 'tarjetas rojas'], ['red cards per 90', 'tarjetas rojas/90'],
  ['successful attacking actions per 90', 'acciones de ataque exitosas/90'],
  ['non-penalty goals', 'non penalty goals', 'goles excepto los penaltis'],
  ['head goals', 'goles de cabeza'], ['shots', 'remates'],
  ['assists', 'asistencias'], ['assists per 90', 'asistencias/90'], ['crosses from left flank per 90', 'centros desde la banda izquierda/90'],
  ['accurate crosses from left flank, %', 'precisión centros desde la banda izquierda, %'],
  ['crosses from right flank per 90', 'centros desde la banda derecha/90'],
  ['accurate crosses from right flank, %', 'precisión centros desde la banda derecha, %'],
  ['back passes per 90', 'pases hacia atrás/90'], ['accurate back passes, %', 'precisión pases hacia atrás, %', 'precision pases hacia atrás, %'],
  ['accurate forward passes, %', 'precisión pases hacia adelante, %'],
  ['lateral passes per 90', 'pases laterales/90'], ['accurate lateral passes, %', 'precisión pases laterales, %'],
  ['short medium passes per 90', 'short / medium passes per 90', 'pases cortos / medios /90'],
  ['accurate short medium passes, %', 'accurate short / medium passes, %', 'precisión pases cortos / medios, %'],
  ['average pass length, m', 'longitud media pases, m'], ['average long pass length, m', 'longitud media pases largos, m'],
  ['second assists per 90', 'second assists/90'], ['third assists per 90', 'third assists/90'],
  ['accurate smart passes, %', 'precisión desmarques, %'],
  ['accurate passes to final third, %', 'precisión pases en el último tercio, %'],
  ['accurate passes to penalty area, %', 'pases hacía el área pequeña, %', 'pases hacia el área pequeña, %'],
  ['accurate through passes, %', 'precisión pases en profundidad, %'],
  ['deep completions per 90', 'ataque en profundidad/90'],
  ['goals conceded', 'goles recibidos'], ['goals conceded per 90', 'goles recibidos/90'],
  ['clean sheets per 90', 'porterías imbatidas en los 90'], ['xg against', 'xg en contra'], ['xg against per 90', 'xg en contra/90'],
  ['back passes received by goalkeeper per 90', 'pases hacía atrás recibidos del arquero/90'],
  ['free kicks per 90', 'tiros libres/90'], ['direct free kicks per 90', 'tiros libres directos/90'],
  ['direct free kick conversion, %', 'tiros libres directos, %'], ['corners per 90', 'córneres/90', 'corneres/90'],
  ['penalties taken', 'penaltis a favor'], ['penalty conversion, %', 'penaltis realizados, %'],
];

const COLUMN_ALIAS_GROUPS = [...Object.values(A), ...Object.values(PHYS), ...EXTRA_COLUMN_ALIAS_GROUPS];

function resolveColumnFromHeaders(headers, requested, numericOnly = false){
  if(!requested) return null;
  const available = (numericOnly ? state.numericCols : headers).map(h => ({ h, key:normalizeColumnName(h) }));
  const key = normalizeColumnName(requested);
  if(!key) return null;
  const direct = available.find(item => item.key === key);
  if(direct) return direct.h;

  const aliasGroup = COLUMN_ALIAS_GROUPS.find(group => group.some(alias => normalizeColumnName(alias) === key));
  if(!aliasGroup) return null;
  for(const alias of aliasGroup){
    const hit = available.find(item => item.key === normalizeColumnName(alias));
    if(hit) return hit.h;
  }
  return null;
}

function remapSavedColumns(){
  const remap = (value, numeric = false) => resolveColumnFromHeaders(state.headers, value, numeric) || value;
  ['playerCol', 'teamCol', 'posCol', 'minutesCol', 'footCol', 'ageCol', 'heightCol', 'birthCol', 'passportCol', 'nationCol'].forEach(key => {
    if(state[key]) state[key] = remap(state[key]);
  });
  state.filters.forEach(filter => { if(filter.col) filter.col = remap(filter.col); });
  state.categories.forEach(category => category.metrics.forEach(metric => {
    if(metric.col) metric.col = remap(metric.col, true);
  }));
}

function debounce(fn, wait = 120){
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

/* ---------------------------- Parsing de archivos ---------------------- */

// Usa Web Worker (xlsx-worker.js). Si no se puede, hace fallback al parse en hilo principal.
// NOTA: no transferimos el ArrayBuffer (evita que se "detache" y no esté disponible en el main en caso de fallback).
function parseWorkbookFile(file){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.onload = async (e) => {
      const arrayBuffer = e.target.result;
      // Prefer worker si disponible
      if(window.Worker){
        try{
          const worker = new Worker('xlsx-worker.js');
          worker.onerror = (ev) => {
            worker.terminate();
            // fallback al hilo principal
            try{
              const json = parseWorkbookArrayBuffer(arrayBuffer);
              resolve(json);
            }catch(err){
              reject(err);
            }
          };
          worker.onmessage = (ev) => {
            worker.terminate();
            if(ev.data && ev.data.error) reject(new Error(ev.data.error));
            else resolve(ev.data.json || []);
          };
          // PostMessage sin transfer para mayor compatibilidad/robustez
          worker.postMessage(arrayBuffer);
        }catch(err){
          // si crear el worker falla, fallback
          try{
            const json = parseWorkbookArrayBuffer(arrayBuffer);
            resolve(json);
          }catch(err2){ reject(err2); }
        }
      } else {
        // fallback: parseo en hilo principal
        try{
          const json = parseWorkbookArrayBuffer(arrayBuffer);
          resolve(json);
        }catch(err){ reject(err); }
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

function parseWorkbookArrayBuffer(arrayBuffer){
  // Usa la librería XLSX cargada desde index.html (cdn)
  const data = new Uint8Array(arrayBuffer);
  const wb = XLSX.read(data, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const json = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if(!json.length) throw new Error('La hoja está vacía');
  return json;
}

async function ingestRows(json){
  state.headers = Object.keys(json[0] || {});
  state.rows = json;

  // DETECCIÓN NUMÉRICA EN UNA PASADA: reduce parseos repetidos
  const counts = {};
  for(const h of state.headers) counts[h] = { nonEmpty:0, numeric:0 };

  for(const r of state.rows){
    for(const h of state.headers){
      const v = r[h];
      if(v === '' || v === null || v === undefined) continue;
      counts[h].nonEmpty++;
      const isNum = (typeof v === 'number') || (!isNaN(parseFloat(v)) && isFinite(v));
      if(isNum) counts[h].numeric++;
    }
  }
  state.numericCols = state.headers.filter(h => counts[h].nonEmpty > 0 && (counts[h].numeric / counts[h].nonEmpty) >= 0.7);

  // heurísticas de auto-detección
  // Se respeta el orden de preferencia de `candidates` (por ejemplo,
  // "Team within selected timeframe" antes que "Team"). Antes se recorrían
  // las columnas primero, de modo que una coincidencia temprana anulaba la
  // prioridad declarada de los candidatos.
  const findCol = (candidates) => {
    for(const candidate of candidates){
      const hit = resolveColumnFromHeaders(state.headers, candidate);
      if(hit) return hit;
    }
    for(const candidate of candidates){
      const candidateKey = normalizeColumnName(candidate);
      const hit = state.headers.find(h => normalizeColumnName(h).includes(candidateKey));
      if(hit) return hit;
    }
    return undefined;
  };
  state.playerCol = findCol(['player','jugador','name','nombre']) || state.playerCol;
  // En exportaciones Wyscout el campo "Team" puede quedar vacío para
  // jugadores de reserva, mientras que "Team within selected timeframe"
  // conserva el club observado. Priorizamos ese campo cuando está presente.
  state.teamCol = findCol(['team within selected timeframe', 'equipo durante el período seleccionado', 'team','equipo','club']) || state.teamCol;
  state.posCol = findCol(['specific position', 'posición específica', 'position','posición','posicion','pos']) || state.posCol;
  state.minutesCol = findCol(['minutes played','minutos jugados','minutos','minutes','mins']) || state.minutesCol;
  state.footCol = findCol(['foot', 'preferred foot', 'pie', 'pierna hábil', 'pierna habil']) || state.footCol;
  state.ageCol = findCol(['age','edad']) || state.ageCol;
  state.heightCol = findCol(['height', 'altura']) || state.heightCol;
  state.birthCol = findCol(['birth country', 'país de nacimiento']) || state.birthCol;
  state.passportCol = findCol(['passport country', 'nationality', 'nacionalidad']) || state.passportCol;
  state.nationCol = state.birthCol || state.passportCol; // alias legado, ya no se usa para resolver bandera
  remapSavedColumns();
}

function numVal(row, col){
  const v = row[col];
  const n = typeof v === 'number' ? v : parseFloat(v);
  return isFinite(n) ? n : null;
}

/* ---------------------------- Grupo de comparación ---------------------- */

const OPS = {
  '=': (a,b)=> String(a).toLowerCase().trim() === String(b).toLowerCase().trim(),
  '!=': (a,b)=> String(a).toLowerCase().trim() !== String(b).toLowerCase().trim(),
  'contiene': (a,b)=> String(a).toLowerCase().includes(String(b).toLowerCase()),
  '>': (a,b)=> parseFloat(a) > parseFloat(b),
  '>=': (a,b)=> parseFloat(a) >= parseFloat(b),
  '<': (a,b)=> parseFloat(a) < parseFloat(b),
  '<=': (a,b)=> parseFloat(a) <= parseFloat(b),
};

function groupRows(){
  return state.rows.filter(r => state.filters.every(f => {
    // Un filtro recién agregado aún no debe excluir a nadie hasta que tenga
    // columna y valor. Evita que un campo vacío convierta el grupo en cero.
    if(!f.col || String(f.val ?? '').trim() === '') return true;
    const fn = OPS[f.op] || OPS['='];
    try{ return fn(r[f.col], f.val); }catch(e){ return true; }
  }));
}

function clearSelectedPlayer(){
  state.selectedRow = null;
  state.meta.displayName = '';
  state.meta.age = '';
  state.meta.selectedNationality = '';
}

function selectedPlayerIsInGroup(){
  return !state.selectedRow || groupRows().includes(state.selectedRow);
}

function comparisonContextLabel(){
  const count = groupRows().length;
  const parts = [`${count} jugadores`];
  const positionFilter = state.filters.find(f => f.col && (f.col === state.posCol || /position|posici[oó]n|\bpos\b/i.test(f.col)) && f.val);
  if(positionFilter) parts.push(String(positionFilter.val));
  const competition = [state.meta.competition, state.meta.season].filter(Boolean).join(' ');
  if(competition) parts.push(competition);
  state.filters.filter(f => f.col && f.val && f !== positionFilter).forEach(f => {
    const short = f.col === state.minutesCol ? 'min' : f.col === state.ageCol ? 'edad' : f.col;
    parts.push(`${short} ${f.op || '='} ${f.val}`);
  });
  return parts.join(' · ');
}

function shortlistKey(row){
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
function loadShortlist(){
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
function activateShortlistForFile(file){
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
function currentShortlistInfo(){
  const list = activeShortlist();
  return list ? { id:list.id, name:list.name, sourceName:list.sourceName, createdAt:list.createdAt } : {id:'',name:'Seguimiento',sourceName:''};
}
function renameCurrentShortlist(name){
  const store = loadShortlistStore();
  const list = activeShortlist(store);
  if(!list) return null;
  list.name = safeListName(name);
  list.updatedAt = new Date().toISOString();
  saveShortlistStore(store);
  return list;
}
function isShortlisted(row){ return loadShortlist().some(item => item.key === shortlistKey(row)); }
function getShortlistItem(row){ return loadShortlist().find(item => item.key === shortlistKey(row)) || null; }
function upsertShortlist(row, snapshot={}){
  const key = shortlistKey(row);
  if(!key) return null;
  const items = loadShortlist();
  const idx = items.findIndex(item => item.key === key);
  const existing = idx >= 0 ? items[idx] : {};
  const next = {
    ...existing, ...snapshot, key,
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
function updateShortlistItem(key, changes){
  const items = loadShortlist();
  const idx = items.findIndex(item => item.key === key);
  if(idx < 0) return null;
  items[idx] = { ...items[idx], ...changes, updatedAt:new Date().toISOString() };
  saveShortlist(items);
  return items[idx];
}
function removeShortlistItem(key){ saveShortlist(loadShortlist().filter(item => item.key !== key)); }

function selectPlayerForWheel(row){
  state.selectedRow = row;
  state.meta.selectedNationality = '';
  state.meta.displayName = state.playerCol ? String(row[state.playerCol] || '') : '';
  if(state.teamCol) state.meta.club = String(row[state.teamCol] || '');
  state.meta.age = state.ageCol ? String(row[state.ageCol] ?? '').trim() : '';
  state.viewMode = 'single';
  state.activeRanking = null;
  refreshAll();
}

/* ---------------------------- Percentiles ------------------------------- */

// ordinal corregido y robusto
function ordinal(n){
  return (typeof n === 'number' && isFinite(n)) ? `P${Math.round(n)}` : '—';
}

/* Posición exacta del jugador dentro del grupo para una métrica (mismo
   criterio de orden que la lista del panel de ranking) — se usa tanto para
   el tooltip de la rueda como para el resumen del panel, así los números
   nunca se desincronizan entre uno y otro. */
function findGroupRank(group, playerRow, col, invert){
  if(!playerRow) return null;
  const items = group
    .map(r => ({ ref:r, val: numVal(r, col) }))
    .filter(x => x.val !== null)
    .sort((a,b) => invert ? a.val - b.val : b.val - a.val);
  const idx = items.findIndex(x => x.ref === playerRow);
  if(idx < 0) return null;
  return { rank: idx + 1, total: items.length };
}

function computePercentile(group, col, playerValue, invert){
  const vals = group.map(r => numVal(r, col)).filter(v => v !== null);
  const n = vals.length;
  if(n === 0 || playerValue === null) return { pct: null, n: 0 };
  let less = 0, equal = 0;
  for(const v of vals){
    if(v < playerValue) less++;
    else if(v === playerValue) equal++;
  }
  let raw = ((less + 0.5*equal) / n) * 100;
  if(invert) raw = 100 - raw;
  return { pct: Math.round(raw), n };
}

function bucketColor(pct){
  if(pct === null) return '#3A4256';
  if(pct >= 90) return BUCKET.elite;
  if(pct >= 65) return BUCKET.above;
  if(pct >= 34) return BUCKET.avg;
  return BUCKET.below;
}

function fmtVal(v){
  if(v === null || v === undefined) return '—';
  const n = typeof v === 'number' ? v : parseFloat(v);
  if(!isFinite(n)) return String(v);
  return (Math.round(n*100)/100).toString();
}

function formatPlayerTitle(){
  const name = String(state.meta.displayName || '').trim();
  if(!name) return '—';
  return name.toUpperCase();
}

/* Igual que formatPlayerTitle() pero para un jugador cualquiera del modo
   Comparación — lee directo de las columnas de la fila en vez de los
   campos editables del paso 4 (esos son solo para el jugador único del
   modo individual). */
function titleForRow(row){
  if(!row || !state.playerCol) return '—';
  const name = String(row[state.playerCol] || '').trim();
  const age = state.ageCol ? String(row[state.ageCol] ?? '').trim() : '';
  if(!name) return '—';
  return `${name.toUpperCase()}${age ? ` (${age})` : ''}`;
}

/* ========================================================================
   UI — construcción del sidebar (4 pasos) y del panel principal
   ======================================================================== */

function el(tag, attrs={}, children=[]){
  const e = document.createElement(tag);
  for(const k in attrs){
    if(attrs[k] === undefined || attrs[k] === null) continue;
    if(k === 'html') e.innerHTML = attrs[k];
    else if(k === 'text') e.textContent = attrs[k];
    else if(k.startsWith('on') && typeof attrs[k] === 'function') e.addEventListener(k.slice(2), attrs[k]);
    else if(k === 'disabled'){ if(attrs[k]) e.setAttribute('disabled','disabled'); }
    else if(k === 'selected'){ e.selected = !!attrs[k]; }
    else e.setAttribute(k, attrs[k]);
  }
  (Array.isArray(children)?children:[children]).forEach(c => { if(c) e.appendChild(c); });
  return e;
}
function opt(value, label, selected){
  const o = document.createElement('option');
  o.value = value; o.textContent = label;
  if(selected) o.selected = true;
  return o;
}

function renderSidebar(){
  const sb = document.getElementById('sidebar');
  // usar fragment para render más eficiente
  const frag = document.createDocumentFragment();
  frag.appendChild(
    el('div', {class:'brand'}, [
      el('div', {class:'mark'}),
      el('div', {}, [
        el('h1', {text:'Rueda de Percentiles'}),
        el('span', {text:'Constructor de gráficos scouting'})
      ])
    ])
  );
  frag.appendChild(buildStep1());
  frag.appendChild(buildStep2());
  frag.appendChild(buildStep3());
  frag.appendChild(buildStep4());
  sb.innerHTML = '';
  sb.appendChild(frag);
}

function stepShell(n, title, bodyChildren, opts={}){
  const body = el('div', {class:'step-body'}, bodyChildren);
  const card = el('div', {class:'step' + (opts.collapsed ? ' collapsed':'')});
  const badge = opts.badge || null;
  const head = el('div', {class:'step-head', onclick: () => {
    card.classList.toggle('collapsed');
  }}, [
    el('div', {class:'num', text:String(n)}),
    el('div', {class:'title', text:title}),
    badge,
    el('div', {class:'chev', html:'&#9662;'})
  ]);
  card.appendChild(head);
  card.appendChild(body);
  return card;
}

/* ---- Paso 1: cargar datos + mapear columnas ---- */
function buildStep1(){
  const dz = el('div', {class:'dropzone'});
  dz.innerHTML = state.rows.length
    ? `<strong>${state.rows.length} jugadores</strong> · ${state.headers.length} columnas cargadas<br><span style="text-decoration:underline;cursor:pointer;">cargar otro archivo</span>`
    : 'Arrastrá tu Excel/CSV de Wyscout acá<br>o <strong style="color:var(--gold);cursor:pointer;">elegí un archivo</strong>';

  const fileInput = el('input', {type:'file', accept:'.xlsx,.xls,.csv', style:'display:none;'});
  fileInput.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if(f) await handleFile(f);
  });

  dz.addEventListener('click', () => fileInput.click());
  ['dragover','dragenter'].forEach(evt => dz.addEventListener(evt, (e)=>{e.preventDefault(); dz.classList.add('drag');}));
  ['dragleave','drop'].forEach(evt => dz.addEventListener(evt, (e)=>{e.preventDefault(); dz.classList.remove('drag');}));
  dz.addEventListener('drop', async (e) => {
    const f = e.dataTransfer.files[0];
    if(f) await handleFile(f);
  });

  const children = [dz, fileInput];

  if(state.rows.length){
    const mapRow = (label, key) => {
      const sel = el('select', {onchange: (e)=>{ state[key] = e.target.value || null; refreshAll(); }});
      sel.appendChild(opt('', '— ninguna —'));
      state.headers.forEach(h => sel.appendChild(opt(h, h, state[key]===h)));
      return el('div', {}, [el('label', {class:'field-label', text:label}), sel]);
    };
    const playerSel = el('select', {onchange:(e)=>{state.playerCol=e.target.value||null; refreshAll();}});
    playerSel.appendChild(opt('', '— ninguna —'));
    state.headers.forEach(h => playerSel.appendChild(opt(h,h,state.playerCol===h)));

    children.push(
      el('div', {style:'margin-top:14px;'}, [
        el('label', {class:'field-label', text:'Columna de jugador (obligatoria)'}),
        playerSel
      ]),
      el('div', {class:'row3', style:'margin-top:8px;'}, [
        mapRow('Equipo', 'teamCol'),
        mapRow('Posición', 'posCol'),
        mapRow('Minutos', 'minutesCol'),
        mapRow('Pie', 'footCol'),
      ])
    );
  }

  return stepShell(1, 'Cargar datos', children);
}

async function handleFile(file){
  try{
    const json = await parseWorkbookFile(file);
    await ingestRows(json);
    activateShortlistForFile(file);
    state.filters = [];
    state.selectedRow = null;
    state.activeRanking = null;
    refreshAll();
  }catch(err){
    alert('No se pudo leer el archivo: ' + err.message);
  }
}

/* ---- Paso 2: grupo de comparación ---- */
function buildStep2(){
  const disabled = !state.rows.length;
  const children = [];
  const count = state.rows.length ? groupRows().length : 0;

  children.push(el('div', {style:'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;'}, [
    el('span', {class:'helptext', text:'El percentil de cada métrica se calcula contra este grupo.'}),
    el('span', {class:'pill-count', text: state.rows.length ? `${count} jugadores` : '—'})
  ]));

  state.filters.forEach((f, i) => {
    const colSel = el('select', {onchange:(e)=>{f.col=e.target.value; refreshAll();}});
    colSel.appendChild(opt('', 'columna...'));
    state.headers.forEach(h => colSel.appendChild(opt(h,h,f.col===h)));
    const opSel = el('select', {onchange:(e)=>{f.op=e.target.value; refreshAll();}});
    Object.keys(OPS).forEach(o => opSel.appendChild(opt(o,o,f.op===o)));
    // No aplicamos el filtro en cada tecla: al escribir "26", el valor
    // intermedio "2" podía vaciar el selector y dejarlo desactualizado al
    // completar la cifra. Se confirma al salir del campo o con Enter.
    const commitFilterValue = (value) => {
      if(f.val === value) return;
      f.val = value;
      refreshAll();
    };
    const valInput = el('input', {
      type:'text', placeholder:'valor',
      onchange:(e)=>commitFilterValue(e.target.value),
      onkeydown:(e)=>{
        if(e.key === 'Enter'){
          e.preventDefault();
          commitFilterValue(e.target.value);
        }
      }
    });
    valInput.value = f.val || '';
    const del = el('button', {class:'btn-icon', html:'&times;', onclick:()=>{ state.filters.splice(i,1); refreshAll(); }});
    children.push(el('div', {class:'rule'}, [colSel, opSel, valInput, del]));
  });

  children.push(el('button', {class:'btn-ghost', text:'+ Agregar filtro', disabled, onclick:()=>{
    state.filters.push({col:'', op:'=', val:''});
    refreshAll();
  }}));

  children.push(el('div', {class:'helptext', text:'El filtro se aplica al salir del campo o al presionar Enter. Ej: Posición contiene "CB", Minutos >= 500.'}));

  return stepShell(2, 'Grupo de comparación', children);
}

function refreshCount(){
  // Los filtros no sólo definen el percentil: también definen quién puede
  // elegirse para graficar. Si el usuario cambia el filtro y el jugador que
  // estaba abierto queda afuera, quitamos esa selección para no mezclar
  // "jugador fuera del universo" con percentiles del universo filtrado.
  if(!selectedPlayerIsInGroup()){
    clearSelectedPlayer();
    renderSidebar();
    renderMain();
    return;
  }
  const badge = document.querySelector('#sidebar .pill-count');
  if(badge) badge.textContent = state.rows.length ? `${groupRows().length} jugadores` : '—';
}

/* ---- Paso 3: categorías y métricas (el corazón de la herramienta) ---- */

function findColumnByAliases(aliases){
  const cols = state.numericCols.map(h => ({ h, l: normalizeColumnName(h) }));
  for(const alias of aliases){
    const a = normalizeColumnName(alias);
    const hit = cols.find(x => x.l === a);
    if(hit) return hit.h;
  }
  for(const alias of aliases){
    const a = normalizeColumnName(alias);
    const hit = cols.find(x => x.l.includes(a));
    if(hit) return hit.h;
  }
  return null;
}

function applyPreset(preset, includePhysical){
  if(state.categories.length){
    const ok = confirm('Esto reemplaza las categorías y métricas actuales por el preset. ¿Continuar?');
    if(!ok) return;
  }
  state.activeRanking = null;
  if(preset.custom){
    state.categories = preset.categories.map((catDef, idx) => ({
      id: uid('c'), name: catDef.name, color: PALETTE[idx % PALETTE.length], colorIdx: idx % PALETTE.length, metrics: []
    }));
    renderSidebar();
    renderMain();
    return;
  }
  const newCats = [];
  let missing = 0;
  preset.categories.forEach((catDef, idx) => {
    if(catDef.physical && !includePhysical) return;
    const metrics = [];
    catDef.metrics.forEach(mdef => {
      const col = findColumnByAliases(mdef.aliases);
      if(col) metrics.push({ id: uid('m'), col, label: mdef.label, invert: !!mdef.invert, wide: !!mdef.wide, labelTouched: true });
      else missing++;
    });
    if(metrics.length) newCats.push({ id: uid('c'), name: catDef.name, color: PALETTE[idx % PALETTE.length], colorIdx: idx % PALETTE.length, baseWeight:catDef.baseWeight, metrics });
  });
  if(!newCats.length){
    alert('Ninguna columna de tu tabla coincide con los nombres típicos de este preset. Probá armar las métricas manualmente en el paso 3.');
    return;
  }
  state.categories = newCats;
  state.profile.lastCategorySignature = null;
  renderSidebar();
  renderMain();
  if(missing){
    setTimeout(() => alert(`Preset aplicado. ${missing} métrica(s) del preset no se encontraron en tu tabla y quedaron afuera — podés agregarlas a mano si tu columna tiene otro nombre.`), 50);
  }
}

/* ---- ventana modal para elegir métricas (checklist clickeable) ---- */
/* Clasificador de columnas para las pestañas del selector de métricas
   (paso 3). No depende de un catálogo fijo — funciona por palabras clave
   sobre el nombre de columna tal cual viene en el Excel del usuario, así
   que agrupa igual de bien un export estándar de Wyscout que uno con
   columnas reordenadas o renombradas parcialmente. Reglas en orden de
   prioridad: la primera que matchea gana (por eso "offensive duels" va
   antes que el genérico "duels", etc.). */
const METRIC_CATEGORY_RULES = [
  { cat:'Portero', kws:['conceded goal','goles recibidos','shots against','remates en contra','clean sheet','porterias imbatidas','save rate','paradas','xg against','xg en contra','prevented goal','goles evitados','back passes received','recibidos del arquero','exit','salidas','goalkeeper','gk '] },
  { cat:'Balón parado', kws:['free kick','tiros libres','corner','corneres','penalties taken','penaltis a favor','penalty conversion','penaltis realizados'] },
  { cat:'Físico', kws:['distance','speed','acceleration','aceleracion','deceleration','desaceleracion','meter min','sprint','hsr','high intensity',' hi '] },
  { cat:'Pases clave', kws:['xa','shot assist','asistencias 90 1','second assist','third assist','smart pass','desmarques','key pass','jugadas claves','final third','ultimo tercio','penalty area','area de penalti','through pass','pases en profundidad','deep completion','deep completed','ataque en profundidad'] },
  { cat:'Pases', kws:['pass','pases','cross','centros','progressive pass','pases progresivos'] },
  { cat:'Defensivo', kws:['defensive','defensiv','aerial duel','duelos aereos','sliding tackle','entradas','block','tiros interceptados','intercept','fouls per','faltas 90','yellow card','tarjetas amarillas','red card','tarjetas rojas'] },
  { cat:'Ataque', kws:['goal','goles','xg','shot','remates','dribble','regates','offensive duel','duelos atacantes','touches in box','toques en el area','progressive run','carreras en progresion','assist','asistencias','fouls suffered','faltas recibidas','attacking','ataque exitosas'] },
];
function classifyMetricColumn(colName){
  const c = normalizeColumnName(colName);
  for(const rule of METRIC_CATEGORY_RULES){
    if(rule.kws.some(k => c.includes(k))) return rule.cat;
  }
  return 'General';
}
/* Orden fijo de pestañas (solo se muestran las que tengan al menos una
   columna presente en la tabla cargada). */
const METRIC_CATEGORY_ORDER = ['Defensivo', 'Ataque', 'Pases', 'Pases clave', 'Portero', 'Balón parado', 'Físico', 'General'];

function openMetricModal(cat){
  const existing = document.getElementById('metric-modal-backdrop');
  if(existing) existing.remove();

  const selected = new Set(cat.metrics.filter(m => m.col).map(m => m.col));

  const backdrop = el('div', {id:'metric-modal-backdrop', class:'modal-backdrop'});
  const panel = el('div', {class:'modal-panel'});

  const closeModal = () => backdrop.remove();
  backdrop.addEventListener('click', (e) => { if(e.target === backdrop) closeModal(); });

  const counter = el('span', {class:'helptext', text: `${selected.size} seleccionadas`});

  const header = el('div', {class:'modal-header'}, [
    el('div', {}, [
      el('h3', {text: `Elegir métricas — ${cat.name}`}),
      el('div', {class:'helptext', text:'Tocá una tarjeta para agregarla o quitarla del gráfico.'})
    ]),
    el('button', {class:'btn-icon', html:'&times;', onclick: closeModal})
  ]);

  const search = el('input', {type:'text', placeholder:'Buscar estadística (ej: pases, duelos, goles...)', class:'modal-search'});

  // pestañas de categoría — solo las que tengan al menos una columna presente
  const colsByCat = new Map();
  state.numericCols.forEach(h => {
    const c = classifyMetricColumn(h);
    if(!colsByCat.has(c)) colsByCat.set(c, []);
    colsByCat.get(c).push(h);
  });
  const availableCats = METRIC_CATEGORY_ORDER.filter(c => colsByCat.has(c));
  let activeCat = 'Todas';
  const tabsRow = el('div', {style:'display:flex;gap:6px;flex-wrap:wrap;margin:12px 20px 0;'});
  const grid = el('div', {class:'modal-grid'});

  function renderTabs(){
    tabsRow.innerHTML = '';
    const tabBtn = (key, label, count) => {
      const isActive = activeCat === key;
      const btn = el('button', {
        type:'button', class:'btn-sm',
        text: count !== undefined ? `${label} (${count})` : label,
        style:`border-radius:16px;padding:5px 12px;font-size:11px;font-weight:700;cursor:pointer;
               background:${isActive ? 'var(--gold-soft)' : 'transparent'};
               border:1px solid ${isActive ? 'var(--gold)' : 'var(--border)'};
               color:${isActive ? 'var(--gold)' : 'var(--ink-dim)'};`,
        onclick: () => { activeCat = key; renderTabs(); renderGrid(search.value); }
      });
      return btn;
    };
    tabsRow.appendChild(tabBtn('Todas', 'Todas', state.numericCols.length));
    availableCats.forEach(c => tabsRow.appendChild(tabBtn(c, c, colsByCat.get(c).length)));
  }
  renderTabs();

  function renderGrid(filter){
    grid.innerHTML = '';
    const f = (filter||'').toLowerCase();
    const base = activeCat === 'Todas' ? state.numericCols : (colsByCat.get(activeCat) || []);
    const cols = base.filter(h => h.toLowerCase().includes(f));
    if(!cols.length){ grid.appendChild(el('div', {class:'dd-empty', text:'Sin resultados para esa búsqueda.'})); return; }
    cols.forEach(h => {
      const card = el('div', {class:'modal-item' + (selected.has(h) ? ' sel' : '')}, [
        el('div', {class:'modal-item-check'}),
        el('span', {text:h}),
      ]);
      card.addEventListener('click', () => {
        if(selected.has(h)) selected.delete(h); else selected.add(h);
        card.classList.toggle('sel');
        counter.textContent = `${selected.size} seleccionadas`;
      });
      grid.appendChild(card);
    });
  }
  renderGrid('');
  search.addEventListener('input', debounce((e) => renderGrid(e.target.value), 100));

  const footer = el('div', {class:'modal-footer'}, [
    counter,
    el('div', {style:'display:flex;gap:8px;'}, [
      el('button', {class:'btn', text:'Cancelar', onclick: closeModal}),
      el('button', {class:'btn btn-gold', text:'Aplicar selección', onclick: () => {
        const kept = cat.metrics.filter(m => selected.has(m.col));
        const keptCols = new Set(kept.map(m => m.col));
        selected.forEach(h => { if(!keptCols.has(h)) kept.push({ id: uid('m'), col:h, label:h, invert:false, wide:false }); });
        cat.metrics = kept;
        closeModal();
        renderSidebar();
      }}),
    ])
  ]);

  panel.appendChild(header);
  panel.appendChild(tabsRow);
  panel.appendChild(search);
  panel.appendChild(grid);
  panel.appendChild(footer);
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);
  setTimeout(() => search.focus(), 0);
}

function buildStep3(){
  const disabled = !state.rows.length;
  const children = [];

  if(!state.numericCols.length && state.rows.length){
    children.push(el('div', {class:'helptext', text:'No se detectaron columnas numéricas en la tabla.'}));
  }

  if(state.rows.length){
    const positions = [...new Set(PRESETS.map(p => p.position))];
    if(!state.presetUI.position) state.presetUI.position = '';

    const posSel = el('select', {onchange:(e)=>{
      state.presetUI.position = e.target.value;
      state.presetUI.role = '';
      renderSidebar();
    }});
    posSel.appendChild(opt('', 'posición...'));
    positions.forEach(p => posSel.appendChild(opt(p, p, state.presetUI.position === p)));

    const rolesForPos = PRESETS.filter(p => p.position === state.presetUI.position);
    const roleSel = el('select', {disabled: !state.presetUI.position, onchange:(e)=>{
      state.presetUI.role = e.target.value;
    }});
    roleSel.appendChild(opt('', state.presetUI.position ? 'rol...' : '— elegí posición primero —'));
    rolesForPos.forEach(p => roleSel.appendChild(opt(p.role, p.role, state.presetUI.role === p.role)));

    const hasPhysicalCats = rolesForPos.some(p => p.categories && p.categories.some(c => c.physical));
    const physCheckbox = el('input', {type:'checkbox', id:'phys-check', onchange:(e)=>{ state.presetUI.includePhysical = e.target.checked; }});
    physCheckbox.checked = state.presetUI.includePhysical;
    const physRow = el('label', {style:'display:flex;align-items:center;gap:7px;margin-top:9px;font-size:11px;color:var(--ink-dim);cursor:pointer;'}, [
      physCheckbox,
      el('span', {text:'Incluir métricas físicas / GPS (necesitan datos de tracking, no vienen en un export estándar de Wyscout)'})
    ]);

    const applyBtn = el('button', {class:'btn btn-sm', text:'Aplicar preset', style:'white-space:nowrap;', onclick:()=>{
      const preset = PRESETS.find(p => p.position === state.presetUI.position && p.role === state.presetUI.role);
      if(!preset){ alert('Elegí posición y rol primero.'); return; }
      applyPreset(preset, state.presetUI.includePhysical);
    }});

    children.push(
      el('div', {class:'preset-box'}, [
        el('label', {class:'field-label', text:'Preset de posición y rol (estilo scouting)'}),
        el('div', {class:'row2'}, [posSel, roleSel]),
        el('div', {style:'display:flex;gap:6px;margin-top:8px;'}, [applyBtn]),
        hasPhysicalCats ? physRow : null,
        el('div', {class:'helptext', text:'Autocompleta categorías y métricas típicas del rol, buscando columnas similares en tu tabla. Podés editarlas después.'})
      ])
    );
  }

  state.categories.forEach((cat, ci) => {
    const swatch = el('div', {class:'cat-swatch', style:`background:${cat.color};cursor:pointer;`,
      title:'Click para cambiar color',
      onclick: () => { cat.colorIdx = ((cat.colorIdx||0)+1) % PALETTE.length; cat.color = PALETTE[cat.colorIdx]; renderSidebar(); }
    });
    const nameInput = el('input', {type:'text', value:cat.name});
    nameInput.value = cat.name;
    nameInput.addEventListener('input', (e)=>{ cat.name = e.target.value; });

    const moveUp = el('button', {class:'btn-icon', html:'&uarr;', title:'Subir categoría', onclick:()=>{
      if(ci>0){ [state.categories[ci-1], state.categories[ci]] = [state.categories[ci], state.categories[ci-1]]; renderSidebar(); }
    }});
    const moveDown = el('button', {class:'btn-icon', html:'&darr;', title:'Bajar categoría', onclick:()=>{
      if(ci<state.categories.length-1){ [state.categories[ci+1], state.categories[ci]] = [state.categories[ci], state.categories[ci+1]]; renderSidebar(); }
    }});
    const del = el('button', {class:'btn-icon', html:'&times;', title:'Eliminar categoría', onclick:()=>{
      state.categories.splice(ci,1); renderSidebar();
    }});

    const catHead = el('div', {class:'cat-head'}, [swatch, nameInput, moveUp, moveDown, del]);

    const metricRows = cat.metrics.map((m, mi) => {
      const labelWrap = el('div', {class:'metric-label-wrap'});
      const labelInput = el('input', {type:'text', class:'metric-label-input'});
      labelInput.value = m.label || m.col;
      labelInput.addEventListener('input', (e)=>{ m.label = e.target.value; m.labelTouched = true; });
      labelWrap.appendChild(labelInput);
      if(m.col) labelWrap.appendChild(el('span', {class:'metric-src', text:m.col, title:'Columna de origen: ' + m.col}));

      const invertBtn = el('div', {class:'toggle' + (m.invert?' on':''), text:'menor=mejor', title:'Invertir: valores bajos son mejores (ej. faltas, tarjetas)', onclick:()=>{
        m.invert = !m.invert; invertBtn.classList.toggle('on');
      }});
      const delM = el('button', {class:'btn-icon', html:'&times;', onclick:()=>{
        cat.metrics.splice(mi,1); renderSidebar();
      }});
      return el('div', {class:'metric-row'}, [labelWrap, invertBtn, delM]);
    });

    const addMetric = el('button', {class:'btn-ghost', text:'+ Elegir métricas', disabled, onclick:()=>{
      openMetricModal(cat);
    }});

    const catBody = el('div', {class:'cat-body'}, [...metricRows, addMetric]);
    children.push(el('div', {class:'cat-card'}, [catHead, catBody]));
  });

  children.push(el('button', {class:'btn-ghost', text:'+ Categoría', disabled, onclick:()=>{
    const idx = state.categories.length % PALETTE.length;
    state.categories.push({id:uid('c'), name:'Nueva categoría', color:PALETTE[idx], colorIdx:idx, metrics:[]});
    renderSidebar();
  }}));

  children.push(el('div', {class:'helptext', text:'Cada categoría se muestra como un arco exterior. Todas las métricas ocupan el mismo ancho angular; "menor=mejor" invierte el percentil para faltas o tarjetas.'}));

  return stepShell(3, 'Categorías y métricas', children);
}

/* ---- Nombre de jugador: parseo "Apellido, Inicial." y orden para el listado ---- */
function parsePlayerName(full){
  const parts = String(full||'').trim().split(/\s+/).filter(Boolean);
  if(!parts.length) return { apellido:'', inicial:'' };
  const apellido = parts[parts.length-1];
  const inicial = parts[0].charAt(0).toUpperCase();
  return { apellido, inicial };
}
function playerLabel(row){
  const { apellido, inicial } = parsePlayerName(row[state.playerCol]);
  const club = state.teamCol ? String(row[state.teamCol]||'').trim() : '';
  return `${apellido}, ${inicial}.${club ? ' - ' + club : ''}`;
}
function sortedRowsForPicker(){
  // El selector de jugador usa el mismo universo que el cálculo del
  // percentil. Antes se alimentaba de toda la tabla y permitía elegir, por
  // ejemplo, un jugador de 29 años con el filtro "Edad <= 25" activo.
  return groupRows().slice().sort((a,b) => {
    const A = parsePlayerName(a[state.playerCol]), B = parsePlayerName(b[state.playerCol]);
    const apCmp = A.apellido.localeCompare(B.apellido, 'es', {sensitivity:'base'});
    if(apCmp !== 0) return apCmp;
    const inCmp = A.inicial.localeCompare(B.inicial, 'es', {sensitivity:'base'});
    if(inCmp !== 0) return inCmp;
    const clubA = state.teamCol ? String(a[state.teamCol]||'') : '';
    const clubB = state.teamCol ? String(b[state.teamCol]||'') : '';
    return clubA.localeCompare(clubB, 'es', {sensitivity:'base'});
  });
}

/* ---- Paso 4: jugador + textos del gráfico ---- */
function buildStep4(){
  const disabled = !state.rows.length || !state.playerCol;
  const children = [];

  if(state.rows.length && state.playerCol){
    const sorted = sortedRowsForPicker();
    const playerSel = el('select', {onchange:(e)=>{
      const idx = e.target.value === '' ? -1 : parseInt(e.target.value,10);
      state.selectedRow = idx >= 0 ? sorted[idx] : null;
      state.meta.selectedNationality = ''; // el jugador cambió: no arrastramos la elección del anterior
      if(state.selectedRow){
        state.meta.displayName = String(state.selectedRow[state.playerCol] || '');
        if(state.teamCol) state.meta.club = String(state.selectedRow[state.teamCol] || state.meta.club);
        state.meta.age = state.ageCol ? String(state.selectedRow[state.ageCol] ?? '').trim() : '';
      }
      // Actualiza el encabezado de la rueda en pantalla junto con los datos
      // del jugador, incluida la edad tomada desde la columna AGE.
      refreshAll();
    }});
    playerSel.appendChild(opt('', 'elegí un jugador...'));
    sorted.forEach((r, i) => {
      playerSel.appendChild(opt(i, playerLabel(r), state.selectedRow === r));
    });
    children.push(el('div', {}, [
      el('label', {class:'field-label', text:'Jugador'}),
      playerSel,
      el('div', {class:'helptext', text:'Sólo jugadores del grupo filtrado · ordenados por Apellido, Inicial. - Club'})
    ]));

    // Si el jugador tiene más de un país candidato (nace en uno, pasaporte
    // de otro/s), no adivinamos: mostramos las banderas y elegís vos cuál
    // representa. Ej: Stuani nace en Uruguay con pasaporte uruguayo+italiano
    // -> hay que poder elegir Uruguay explícitamente en vez de que la app
    // tire una moneda.
    const candidates = getNationalityCandidates();
    if(candidates.length > 1){
      const activePick = state.meta.selectedNationality || candidates[0];
      const chips = el('div', {style:'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;'});
      candidates.forEach(country => {
        const isActive = normalizeCountryName(country) === normalizeCountryName(activePick);
        const fifa = countryToFifaCode(country);
        const chip = el('button', {
          type:'button',
          style:`display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:7px;font-size:11.5px;cursor:pointer;
                 background:${isActive ? 'var(--gold-soft)' : '#0D1220'};
                 border:1px solid ${isActive ? 'var(--gold)' : 'var(--border)'};
                 color:${isActive ? 'var(--gold)' : 'var(--ink-dim)'};font-weight:${isActive ? '700' : '500'};`,
          onclick: () => { state.meta.selectedNationality = country; refreshAll(); }
        }, [
          fifa ? el('img', {src: flagCdnUrl(fifa), alt:'', style:'height:14px;width:auto;border-radius:2px;flex-shrink:0;',
              onerror:(e)=>{ e.target.style.display='none'; }}) : null,
          el('span', {text: country}),
        ]);
        chips.appendChild(chip);
      });
      children.push(el('div', {style:'margin-top:8px;'}, [
        el('label', {class:'field-label', text:'Selección que representa'}),
        chips,
        el('div', {class:'helptext', text:'Tiene más de una nacionalidad cargada — elegí cuál mostrar.'})
      ]));
    }
  } else {
    children.push(el('div', {class:'helptext', text:'Cargá datos y mapeá la columna de jugador primero.'}));
  }

  const textField = (label, key, placeholder) => {
    const inp = el('input', {type:'text', placeholder: placeholder||''});
    inp.value = state.meta[key] || '';
    inp.addEventListener('input', (e)=>{ state.meta[key] = e.target.value; });
    return el('div', {}, [el('label', {class:'field-label', text:label}), inp]);
  };

  children.push(
    textField('Nombre a mostrar', 'displayName'),
    el('div', {class:'row2'}, [
      textField('Etiqueta del grupo', 'groupLabel', 'vs. Defensas'),
      textField('Bandera/país', 'flag', '🇦🇷 o Argentina'),
    ]),
    el('div', {class:'row3'}, [
      textField('Competición', 'competition', 'Liga Profesional'),
      textField('Club', 'club'),
      textField('Temporada', 'season', '2026'),
    ]),
    textField('Fecha de extracción', 'extractionDate', 'dd/mm/aaaa'),
  );

  const crestInput = el('input', {type:'file', accept:'image/png,image/svg+xml,image/webp,image/jpeg', style:'display:none;'});
  crestInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = () => { state.meta.crestDataUri = reader.result; renderMain(); };
    reader.readAsDataURL(file);
  });
  const crestRow = el('div', {style:'display:flex;align-items:center;gap:8px;margin-top:12px;'}, [
    el('button', {class:'btn btn-sm', type:'button', text:state.meta.crestDataUri ? 'Cambiar escudo' : 'Cargar escudo', onclick:()=>crestInput.click()}),
    state.meta.crestDataUri
      ? el('button', {class:'btn-icon', type:'button', html:'&times;', title:'Quitar escudo', onclick:()=>{ delete state.meta.crestDataUri; renderMain(); }} )
      : null,
    el('span', {text:state.meta.crestDataUri ? 'Escudo listo para el radar y PNG.' : 'Opcional · PNG, SVG, WebP o JPG con fondo transparente.', style:'font-size:10.5px;color:var(--ink-faint);'}),
    crestInput,
  ]);
  children.push(el('div', {}, [el('label', {class:'field-label', text:'Escudo del club'}), crestRow]));

  const genBtn = el('button', {class:'btn-gold', text:'Generar gráfico', style:'width:100%;margin-top:14px;padding:11px;font-size:13px;border-radius:8px;', disabled: (!state.rows.length || !state.playerCol || !state.categories.some(c=>c.metrics.some(m=>m.col))), onclick: generateWheel});
  children.push(genBtn);

  return stepShell(4, 'Jugador y datos', children, {collapsed:false});
}

/* ========================================================================
   Geometría de la rueda (SVG)
   ======================================================================== */

const CX = 350, CY = 350;
const R_HOLE = 68;
const R_MAX = 262;       // radio máximo que puede alcanzar un sector (100%)
const R_RING_IN = 272;   // anillo fino de categoría (inicio)
const R_RING_OUT = 282;  // anillo fino de categoría (fin)
const R_BADGE = 302;
const R_VALUE = 322;
const R_LABEL = 347;
const R_CATLABEL = 378;
// Todos los sectores ocupan el mismo ángulo y todos los cortes la misma
// separación. Las categorías se distinguen exclusivamente por su arco.
const GAP_METRIC = 2;
const GAP_CAT = 2;

function deg2rad(d){ return (d * Math.PI) / 180; }
function polar(r, angleDeg){
  const rad = deg2rad(angleDeg);
  return { x: CX + r * Math.cos(rad), y: CY + r * Math.sin(rad) };
}
function normAngle(a){ let x = a % 360; if(x<0) x+=360; return x; }

function sectorPath(r1, r2, a1, a2){
  const p1 = polar(r1, a1), p2 = polar(r2, a1), p3 = polar(r2, a2), p4 = polar(r1, a2);
  const large = Math.abs(a2 - a1) > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} `
       + `A ${r2.toFixed(2)} ${r2.toFixed(2)} 0 ${large} 1 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} `
       + `L ${p4.x.toFixed(2)} ${p4.y.toFixed(2)} `
       + `A ${r1.toFixed(2)} ${r1.toFixed(2)} 0 ${large} 0 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} Z`;
}

function arcPathDir(r, aFrom, aTo, sweepFlag){
  const p1 = polar(r, aFrom), p2 = polar(r, aTo);
  const large = Math.abs(aTo - aFrom) > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} ${sweepFlag} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

function escapeXmlText(s){
  if(s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Posiciona el tooltip de la rueda pegado al cursor, pero sin salirse del
// contenedor (evita que se corte contra el borde de la tarjeta).
function positionTooltip(tooltipEl, evt){
  const container = tooltipEl.parentElement;
  if(!container) return;
  const rect = container.getBoundingClientRect();
  const OFFSET = 14;
  let x = evt.clientX - rect.left + OFFSET;
  let y = evt.clientY - rect.top + OFFSET;
  const ttW = tooltipEl.offsetWidth || 170;
  const ttH = tooltipEl.offsetHeight || 90;
  if(x + ttW > rect.width) x = evt.clientX - rect.left - ttW - OFFSET;
  if(y + ttH > rect.height) y = evt.clientY - rect.top - ttH - OFFSET;
  tooltipEl.style.left = Math.max(4, x) + 'px';
  tooltipEl.style.top = Math.max(4, y) + 'px';
}

/* Trae una bandera como data URI en base64 (mismo patrón ya probado en
   exportPNG): evita el SecurityError de canvas.toBlob() por CORS al
   rasterizar, porque no queda ningún pedido de red pendiente en ese
   momento. Se exporta para que compare.js la reuse en el PDF en vez de
   duplicar esta lógica. */
export async function fetchFlagDataUri(fifaCode){
  if(!fifaCode) return null;
  try{
    const resp = await fetch(flagCdnUrl(fifaCode));
    const blob = await resp.blob();
    const dataUri = await new Promise((res, rej) => {
      const reader = new FileReader();
      reader.onload = () => res(reader.result);
      reader.onerror = rej;
      reader.readAsDataURL(blob);
    });
    const dims = await new Promise((res) => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => res(null);
      img.src = dataUri;
    });
    return { dataUri, aspect: (dims && dims.h) ? dims.w / dims.h : 4/3 };
  }catch(e){ return null; } // sin conexión / bandera no encontrada
}

/* Rasteriza un string SVG a PNG (data URL) vía canvas @2x, mismo patrón
   probado en exportPNG. Se exporta para que compare.js arme las imágenes
   de cada rueda para el PDF sin reimplementar esto. */
export function svgStringToPngDataUrl(svgString, w, h, bg){
  return new Promise((resolve, reject) => {
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      if(bg){ ctx.fillStyle = bg; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

function svgEl(tag, attrs={}){
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for(const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

function radialText(radius, angleDeg, text, opts={}){
  const a = normAngle(angleDeg);
  const p = polar(radius, a);
  let rot = a + 90;
  let anchor = 'middle';
  const rotN = normAngle(rot);
  if(rotN > 90 && rotN < 270){ rot += 180; }
  const attrs = {
    x: p.x.toFixed(2), y: p.y.toFixed(2),
    'text-anchor': anchor,
    'dominant-baseline': 'middle',
    transform: `rotate(${rot.toFixed(2)} ${p.x.toFixed(2)} ${p.y.toFixed(2)})`,
    fill: opts.fill || '#8B93A7',
    'font-size': opts.size || 11,
    'font-family': opts.mono ? "'JetBrains Mono', monospace" : "'Inter', sans-serif",
    'font-weight': opts.weight || 500,
    'letter-spacing': opts.spacing || '0'
  };
  if(opts.cssClass) attrs.class = opts.cssClass;
  if(opts.maxWidth) attrs['data-maxw'] = opts.maxWidth.toFixed(2);
  const t = svgEl('text', attrs);
  t.textContent = text;
  return t;
}

// Ajusta etiquetas que exceden ancho disponible (se ejecuta después de insertarse el SVG en DOM)
function fitLabelsToArcs(svg){
  svg.querySelectorAll('[data-maxw]').forEach(t => {
    const maxW = parseFloat(t.getAttribute('data-maxw'));
    if(!maxW || maxW <= 4) return;
    let actual;
    try{ actual = t.getComputedTextLength(); }catch(e){ return; }
    if(actual > maxW){
      t.setAttribute('textLength', maxW.toFixed(2));
      t.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  });
}

// BUILD METRIC LAYOUT optimizado O(n)
function buildMetricLayout(){
  const flat = [];
  const catsWithMetrics = state.categories.filter(c => c.metrics.some(m=>m.col));
  if(catsWithMetrics.length === 0) return { flat: [], catSpans: [] };

  let metricCount = 0;
  catsWithMetrics.forEach(c => {
    const metrics = c.metrics.filter(m => m.col);
    metricCount += metrics.length;
  });

  const totalGapDeg = metricCount * GAP_METRIC;
  const remaining = Math.max(360 - totalGapDeg, 10);
  const spanPerMetric = remaining / metricCount;

  let angle = -90; // empieza arriba
  const catSpans = [];

  catsWithMetrics.forEach(cat => {
    const metrics = cat.metrics.filter(m => m.col);
    if(!metrics.length) return;
    const catStart = angle;
    metrics.forEach((m, i) => {
      const span = spanPerMetric;
      const a1 = angle;
      const a2 = angle + span;
      flat.push({ cat, m, angles: { a1, a2 } });
      angle = a2 + GAP_METRIC;
    });
    const catEnd = angle - GAP_METRIC;
    catSpans.push({ cat, a1: catStart, a2: catEnd });
  });

  return { flat, catSpans };
}

function generateWheel(){
  if(!state.selectedRow){ alert('Elegí un jugador primero.'); return; }
  if(!selectedPlayerIsInGroup()){
    clearSelectedPlayer();
    refreshAll();
    alert('El jugador seleccionado no cumple los filtros actuales. Elegí uno del grupo de comparación.');
    return;
  }
  const hasMetrics = state.categories.some(c => c.metrics.some(m=>m.col));
  if(!hasMetrics){ alert('Agregá al menos una métrica en el paso 3.'); return; }
  renderMain();
}

function curvedArcText(svg, radius, angle, text, opts={}){
  const originalChars = [...String(text || '')];
  if(!originalChars.length) return;
  // Debe usar EXACTAMENTE la misma condición que radialText() para decidir
  // si cada glifo se rota 180°. Antes este umbral estaba desfasado 90°
  // respecto al de radialText (comparaba el ángulo crudo contra 90/270 en
  // vez de angle+90), lo que hacía que el orden de letras se invirtiera en
  // cuadrantes donde la rotación del glifo NO se invertía (y viceversa),
  // produciendo texto "espejado" tipo "ARUTREBOC" o "sleud laireA".
  const rotCheck = normAngle(angle + 90);
  const lowerHalf = rotCheck > 90 && rotCheck < 270;
  // En la mitad inferior el arco cambia de dirección: invertir las letras
  // evita que palabras como "Salida de balón" aparezcan espejadas.
  const chars = lowerHalf ? originalChars.reverse() : originalChars;
  const maxSpan = Math.max(5, opts.maxSpan || 42);
  const naturalSpan = Math.max(opts.minSpan || 0, chars.length * (opts.degPerChar || 1.5));
  const span = Math.min(maxSpan, naturalSpan);
  const start = angle - span / 2;
  chars.forEach((char, charIndex) => {
    const charAngle = chars.length === 1 ? angle : start + (span * charIndex / (chars.length - 1));
    svg.appendChild(radialText(radius, charAngle, char, {
      fill:opts.fill, size:opts.size, weight:opts.weight, mono:opts.mono, spacing:'0'
    }));
  });
}

function curvedCategoryLabel(svg, defs, cat, a1, a2, idx){
  const spanRad = Math.abs(a2-a1) * Math.PI / 180;
  svg.appendChild(radialText(R_CATLABEL, (a1+a2)/2, cat.name.toUpperCase(), {
    fill:'#929BAA', size:10.5, weight:700,
    maxWidth:R_CATLABEL * spanRad * .78, spacing:'0.15px'
  }));
}

function renderWheelSVG(tooltipEl, playerRow, interactive){
  interactive = interactive === undefined ? true : interactive;
  const group = groupRows();
  const player = playerRow !== undefined ? playerRow : state.selectedRow;
  const { flat, catSpans } = buildMetricLayout();

  const svg = svgEl('svg', { viewBox: '-45 -45 790 790', width: '100%', height: '100%' });
  const defs = svgEl('defs', {});
  svg.appendChild(defs);

  // Referencia visual explícita: P25, P50, P75 y P100.
  [25, 50, 75, 100].forEach(pct => {
    const r = R_HOLE + (pct / 100) * (R_MAX - R_HOLE);
    svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r, fill:'none', stroke:'#303949', 'stroke-width':pct===100 ? 1.2 : 1, 'stroke-dasharray':pct===100 ? '0' : '2,5', opacity:'0.78' }));
  });

  // sectores de métricas
  flat.forEach(({cat, m, angles}) => {
    if(!angles) return;
    const val = numVal(player, m.col);
    const { pct } = computePercentile(group, m.col, val, m.invert);
    const rankInfo = findGroupRank(group, player, m.col, m.invert);
    const color = bucketColor(pct);
    const outerR = pct === null ? R_HOLE : R_HOLE + (pct/100) * (R_MAX - R_HOLE);

    const wedgeGroup = svgEl('g', { class:'metric-wedge', style: interactive ? '' : 'cursor:default;' });
    if(interactive) wedgeGroup.addEventListener('click', () => openRankingPanel(cat, m));

    if(tooltipEl){
      const label = m.label || m.col;
      const showTooltip = (evt) => {
        tooltipEl.innerHTML = `
          <div class="wtt-title">${escapeXmlText(label)}</div>
          <div class="wtt-row"><span>Valor</span><b>${escapeXmlText(fmtVal(val))}</b></div>
          <div class="wtt-row"><span>Percentil</span><b style="color:${color}">${pct===null?'—':pct}</b></div>
          <div class="wtt-row"><span>Ranking</span><b>${rankInfo ? `#${rankInfo.rank} / ${rankInfo.total}` : '—'}</b></div>
          <div class="wtt-cat">${escapeXmlText(cat.name)}</div>
        `;
        positionTooltip(tooltipEl, evt);
        tooltipEl.classList.add('show');
      };
      wedgeGroup.addEventListener('mouseenter', showTooltip);
      wedgeGroup.addEventListener('mousemove', (evt) => positionTooltip(tooltipEl, evt));
      wedgeGroup.addEventListener('mouseleave', () => tooltipEl.classList.remove('show'));
    }

    wedgeGroup.appendChild(svgEl('path', { class:'wedge-track', d: sectorPath(R_HOLE, R_MAX, angles.a1, angles.a2), fill:'#151C2C' }));
    wedgeGroup.appendChild(svgEl('path', { class:'wedge-fill', d: sectorPath(R_HOLE, outerR, angles.a1, angles.a2), fill:color, opacity:0.88 }));

    const mid = (angles.a1 + angles.a2) / 2;
    const spanRad = (angles.a2 - angles.a1) * Math.PI / 180;
    const badgeMaxW = R_BADGE * spanRad * 0.90;
    const valueMaxW = R_VALUE * spanRad * 0.90;
    const labelMaxW = R_LABEL * spanRad * 0.82;

    wedgeGroup.appendChild(radialText(R_BADGE, mid, pct===null ? '—' : ordinal(pct), {
      fill:color, size:14, weight:700, mono:true, maxWidth:badgeMaxW, spacing:'0'
    }));
    wedgeGroup.appendChild(radialText(R_VALUE, mid, fmtVal(val), {
      fill:'#B5BECD', size:10.5, mono:true, maxWidth:valueMaxW, spacing:'0'
    }));
    const label = m.label || m.col;
    wedgeGroup.appendChild(radialText(R_LABEL, mid, label, {
      fill:'#E0E4EC', size:11.5, weight:600, maxWidth:labelMaxW, spacing:'0'
    }));
    svg.appendChild(wedgeGroup);
  });

  // Arcos de categoría neutros: no compiten con el rendimiento.
  catSpans.forEach(({cat, a1, a2}, idx) => {
    svg.appendChild(svgEl('path', { d: sectorPath(R_RING_IN, R_RING_OUT, a1+0.6, a2-0.6), fill:'#596273', opacity:'0.9' }));
    curvedCategoryLabel(svg, defs, cat, a1, a2, idx);
  });

  // Círculo central: sólo el escudo cargado por el usuario. Si no hay uno,
  // permanece deliberadamente limpio.
  svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r:R_HOLE, fill:'#171D2B', stroke:'#CDA653', 'stroke-width':1.5 }));
  const crest = state.meta.crestDataUri;
  if(crest){
    const size = Math.round((R_HOLE * 2) * .66);
    svg.appendChild(svgEl('image', { href:crest, x:CX-size/2, y:CY-size/2, width:size, height:size, preserveAspectRatio:'xMidYMid meet', opacity:'0.88' }));
  }
  svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r:R_HOLE-7, fill:'none', stroke:'#303949', 'stroke-width':1 }));

  return svg;
}

/* ========================================================================
   Panel principal: header, wheel, footer, export
   ======================================================================== */

function legendItem(color, label){
  return el('div', {style:'display:flex;align-items:center;gap:6px;'}, [
    el('div', {style:`width:10px;height:10px;border-radius:3px;background:${color};flex-shrink:0;`}),
    el('span', {text:label, style:'font-size:10.5px;color:var(--ink-faint);'})
  ]);
}

function renderMain(){
  const main = document.getElementById('main');
  const _scrollTop = main.scrollTop; // se restaura al final para que abrir/cerrar un informe no te tire arriba de la página
  // fragment rendering
  const frag = document.createDocumentFragment();

  if(!state.rows.length){
    const empty = el('div', {id:'empty-state'}, []);
    empty.innerHTML = '<b>Empezá por el paso 1</b><br>Cargá una tabla exportada de Wyscout (.xlsx o .csv) para empezar a armar tu gráfico.';
    frag.appendChild(empty);
    main.innerHTML = '';
    main.appendChild(frag);
    main.scrollTop = _scrollTop;
    return;
  }

  const hasMetrics = state.categories.some(c=>c.metrics.some(m=>m.col));

  // La pestaña de seguimiento también es útil aunque el archivo actual no
  // tenga métricas configuradas todavía, así que las pestañas aparecen con
  // cualquier tabla cargada.
  if(state.rows.length){
    frag.appendChild(renderModeTabs());
  }

  if(state.viewMode === 'compare' && hasMetrics){
    frag.appendChild(renderCompareView());
    main.innerHTML = '';
    main.appendChild(frag);
    main.scrollTop = _scrollTop;
    try{
      fitLabelsToArcs(document.getElementById('wheel-svg-a'));
      fitLabelsToArcs(document.getElementById('wheel-svg-b'));
    }catch(e){}
    return;
  }

  if(state.viewMode === 'profile' && hasMetrics){
    frag.appendChild(renderProfileView());
    main.innerHTML = '';
    main.appendChild(frag);
    main.scrollTop = _scrollTop;
    return;
  }

  if(state.viewMode === 'shortlist'){
    frag.appendChild(renderShortlistView());
    main.innerHTML = '';
    main.appendChild(frag);
    main.scrollTop = _scrollTop;
    return;
  }

  if(!state.selectedRow || !hasMetrics){
    const empty = el('div', {id:'empty-state'}, []);
    empty.innerHTML = '<b>Casi listo</b><br>Elegí un jugador (paso 4) y al menos una métrica (paso 3), después tocá <b>Generar gráfico</b>.';
    frag.appendChild(empty);
    main.innerHTML = '';
    main.appendChild(frag);
    main.scrollTop = _scrollTop;
    return;
  }

  const card = el('div', {id:'wheel-wrap'});

  // header — misma estructura que el PNG exportado: nombre + bandera arriba,
  // club · posición (rol) debajo, y la competencia/temporada como tercera
  // línea secundaria más chica.
  const headerRow = el('div', {style:'display:flex;justify-content:space-between;align-items:flex-start;gap:14px;padding:2px 4px 12px;'});
  const club = state.meta.club || '';
  const pos = state.presetUI.position || '';
  const role = state.presetUI.role || '';
  const clubRoleLine = [club, (pos && role ? `${pos} (${role})` : (pos || role))].filter(Boolean).join(' · ');
  const compSeason = [state.meta.competition || '', state.meta.season || ''].filter(Boolean).join(' ');
  const groupSuffix = (state.meta.groupLabel || '').trim();
  const percentileLine = ['Percentiles' + (groupSuffix ? ` ${groupSuffix}` : ''), compSeason].filter(Boolean).join(' | ');
  const height = state.heightCol ? String(state.selectedRow[state.heightCol] ?? '').trim() : '';
  const foot = state.footCol ? String(state.selectedRow[state.footCol] ?? '').trim() : '';
  const minutes = state.minutesCol ? numVal(state.selectedRow, state.minutesCol) : null;
  const playerFacts = [
    state.meta.age ? `Edad ${state.meta.age}` : '',
    height ? `Altura ${height}` : '',
    foot ? `Pie ${foot}` : '',
    minutes !== null ? `${Math.round(minutes).toLocaleString('es-AR')} min` : '',
  ].filter(Boolean).join(' · ');
  const titleBlock = el('div', {style:'min-width:0;'}, [
    el('h2', {text: formatPlayerTitle(), style:'margin:0;font-family:var(--font-display);font-size:25px;font-weight:700;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--gold);letter-spacing:0;'}),
    clubRoleLine ? el('div', {text: clubRoleLine, style:'color:var(--ink);font-size:14.5px;margin-top:6px;font-weight:700;letter-spacing:.1px;'}) : null,
    percentileLine ? el('div', {text: percentileLine, style:'color:var(--ink-faint);font-size:11px;margin-top:3px;font-weight:500;'}) : null,
    playerFacts ? el('div', {text:playerFacts, style:'color:var(--ink-dim);font-size:10.5px;margin-top:8px;font-family:var(--font-mono);'}):null,
  ]);
  const countryName = resolveCountryName();
  const fifaCode = countryToFifaCode(countryName);
  const flagBlock = fifaCode
    ? el('img', { src: flagCdnUrl(fifaCode), alt: countryName, title: countryName, loading:'eager', referrerpolicy:'no-referrer',
        style:'height:30px;width:auto;border-radius:4px;box-shadow:0 0 0 1px rgba(255,255,255,.1);flex-shrink:0;margin-top:3px;',
        onerror:(e)=>{ e.target.replaceWith(el('div', {text: countryName || '', style:'font-size:12px;color:var(--ink-faint);'})); } })
    : (countryName ? el('div', {text: countryName, style:'font-size:12px;color:var(--ink-faint);margin-top:4px;flex-shrink:0;'}) : el('div', {}));
  headerRow.appendChild(titleBlock);
  headerRow.appendChild(flagBlock);
  card.appendChild(headerRow);
  const shortlistAction = el('div', {class:'no-print', style:'display:flex;justify-content:flex-end;margin:-4px 4px 8px;'}, [
    el('button', {class:'btn btn-sm', text: isShortlisted(state.selectedRow) ? '★ En seguimiento · Quitar' : '☆ Añadir a seguimiento', title:isShortlisted(state.selectedRow) ? 'Quitar de seguimiento' : 'Añadir a seguimiento', onclick:()=>{
      const existing = getShortlistItem(state.selectedRow);
      if(existing) removeShortlistItem(existing.key);
      else upsertShortlist(state.selectedRow, { profile: [state.presetUI.position, state.presetUI.role].filter(Boolean).join(' · ') });
      renderMain();
    }}),
  ]);
  card.appendChild(shortlistAction);
  card.appendChild(el('div', {style:'height:1px;background:var(--gold);opacity:.65;margin:0 4px 10px;'}));


  // svg — sin contenido en el círculo central (igual que el PNG), tamaño
  // reducido para que toda la tarjeta entre en una pantalla sin scroll.
  const svgWrap = el('div', {style:'width:100%;aspect-ratio:1/1;max-width:720px;margin:0 auto;position:relative;'});
  const tooltipEl = el('div', {id:'wheel-tooltip'});
  const svg = renderWheelSVG(tooltipEl);
  svg.setAttribute('id','wheel-svg');
  svgWrap.appendChild(svg);
  svgWrap.appendChild(tooltipEl);
  card.appendChild(svgWrap);

  // footer — mismas dos líneas a la izquierda y leyenda en grilla 2x2 a la
  // derecha que en el PNG, sin textos de interacción ("tocá...") para que
  // web y export se vean idénticos.
  const minimumMinutes = state.filters
    .filter(f => f.col === state.minutesCol && ['>=','>'].includes(f.op) && String(f.val || '').trim())
    .map(f => `${f.op} ${f.val} min`).join(' · ');
  const groupInfo = [
    `Fuente: Wyscout`,
    compSeason || '',
    `${groupRows().length} jugadores`,
    minimumMinutes ? `Mínimo ${minimumMinutes}` : '',
    `Extracción: ${state.meta.extractionDate || 'no indicada'}`,
  ].filter(Boolean).join(' · ');
  const footer = el('div', {style:'padding:10px 4px 2px;border-top:1px solid var(--border);margin-top:4px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;'});
  const footerLeft = el('div', {}, [
    el('div', {text: groupInfo, style:'color:var(--ink-dim);font-size:10.5px;font-weight:500;'}),
    el('div', {text: 'Rueda de Percentiles · Scouting', style:'color:var(--ink-faint);font-size:10px;margin-top:4px;letter-spacing:.15px;'}),
  ]);
  const legend = el('div', {style:'display:grid;grid-template-columns:repeat(2, auto);gap:5px 16px;'}, [
    legendItem(BUCKET.elite, 'Top 10% · P90–P100'),
    legendItem(BUCKET.above, 'P65–P89'),
    legendItem(BUCKET.avg, 'P34–P64'),
    legendItem(BUCKET.below, 'P0–P33'),
  ]);
  footer.appendChild(footerLeft);
  footer.appendChild(legend);
  card.appendChild(footer);

  const resultRow = el('div', {id:'result-row'}, [card]);
  if(state.activeRanking) resultRow.appendChild(renderRankingPanel());

  frag.appendChild(resultRow);
  main.innerHTML = '';
  main.appendChild(frag);
  main.scrollTop = _scrollTop;

  // fit labels now the SVG is in DOM (puede ser algo costoso, pero necesario)
  try{ fitLabelsToArcs(document.getElementById('wheel-svg')); }catch(e){}
  // export bar
  const bar = el('div', {id:'export-bar'}, [
    el('button', {class:'btn', text:'Guardar configuración', onclick:exportConfig}),
    el('button', {class:'btn', text:'Cargar configuración', onclick:()=>document.getElementById('cfg-input').click()}),
    (() => {
      const select = el('select', {style:'width:auto;', onchange:e=>{ state.exportFormat=e.target.value; }});
      [['4:5','PNG 4:5 · 1080×1350'],['1:1','PNG 1:1 · 1080×1080'],['9:16','PNG 9:16 · 1080×1920']].forEach(([value,label]) => select.appendChild(opt(value,label,state.exportFormat===value)));
      return select;
    })(),
    el('button', {class:'btn btn-gold', text:'Descargar PNG', onclick:()=>exportPNG(state.exportFormat)}),
  ]);
  const cfgInput = el('input', {type:'file', accept:'.json', id:'cfg-input', style:'display:none;', onchange:(e)=>{
    const f = e.target.files[0]; if(f) importConfig(f);
  }});
  main.appendChild(bar);
  main.appendChild(cfgInput);
}

/* ---- Ranking: click en una métrica de la rueda muestra dónde queda el jugador en el grupo ---- */

function openRankingPanel(cat, m){
  state.activeRanking = { catName: cat.name, label: m.label || m.col, col: m.col, invert: !!m.invert };
  renderMain();
}

function computeRanking(){
  const info = state.activeRanking;
  if(!info) return { rows: [], info, myPct: null, myVal: null, myRank: null };
  const group = groupRows();
  const rows = group
    .map(r => ({ ref:r, name: state.playerCol ? String(r[state.playerCol] ?? '') : '?', team: state.teamCol ? String(r[state.teamCol] ?? '') : '', val: numVal(r, info.col) }))
    .filter(r => r.val !== null)
    .sort((a,b) => info.invert ? a.val - b.val : b.val - a.val);
  const myVal = state.selectedRow ? numVal(state.selectedRow, info.col) : null;
  const { pct: myPct } = computePercentile(group, info.col, myVal, info.invert);
  const myRank = findGroupRank(group, state.selectedRow, info.col, info.invert);
  return { rows, info, myPct, myVal, myRank };
}

/* Agrupa los valores del grupo en bins para el histograma de "Distribución",
   y calcula media/mediana para dar contexto sin sobrecargar la vista.
   Cantidad de bins escalada según el tamaño del grupo (entre 5 y 12). */
function computeDistribution(rows){
  const vals = rows.map(r => r.val).filter(v => v !== null && isFinite(v));
  if(vals.length < 2) return null;
  const min = Math.min(...vals), max = Math.max(...vals);
  const mean = vals.reduce((a,b) => a+b, 0) / vals.length;
  const sortedVals = vals.slice().sort((a,b) => a-b);
  const mid = Math.floor(sortedVals.length / 2);
  const median = sortedVals.length % 2 ? sortedVals[mid] : (sortedVals[mid-1] + sortedVals[mid]) / 2;
  if(min === max) return { bins: null, min, max, mean, median };
  const binCount = Math.min(12, Math.max(5, Math.round(Math.sqrt(vals.length))));
  const binSize = (max - min) / binCount;
  const bins = Array.from({length: binCount}, (_, i) => ({ from: min + i*binSize, to: min + (i+1)*binSize, count: 0 }));
  vals.forEach(v => {
    let idx = Math.floor((v - min) / binSize);
    if(idx >= binCount) idx = binCount - 1;
    if(idx < 0) idx = 0;
    bins[idx].count++;
  });
  return { bins, min, max, mean, median };
}

function renderRankingPanel(){
  const { rows, info, myPct, myVal, myRank } = computeRanking();
  const panel = el('div', {id:'ranking-panel'});
  panel.appendChild(el('div', {class:'rank-head'}, [
    el('div', {}, [
      el('h3', {text: info.label}),
    ]),
    el('button', {class:'btn-icon', html:'&times;', onclick:()=>{ state.activeRanking = null; renderMain(); }})
  ]));
  panel.appendChild(el('div', {class:'rank-sub', text: `${info.catName} · ranking dentro del grupo (${rows.length} jugadores)${info.invert ? ' · menor es mejor' : ''}`}));

  // Resumen grande: percentil + valor absoluto + posición en el grupo,
  // todo junto y de un vistazo, sin tener que bajar a buscarlo en la lista.
  if(myPct !== null){
    const color = bucketColor(myPct);
    const summary = el('div', {class:'fade-in', style:'padding:10px 4px 14px;border-bottom:1px solid var(--border);margin-bottom:10px;'}, [
      el('div', {style:'display:flex;align-items:baseline;gap:6px;'}, [
        el('span', {text: ordinal(myPct), style:`font-family:var(--font-display);font-size:40px;font-weight:700;line-height:1;color:${color};`}),
        el('span', {text:'percentil', style:'color:var(--ink-faint);font-size:12px;font-weight:600;margin-left:2px;'}),
      ]),
      el('div', {style:'display:flex;flex-direction:column;gap:3px;margin-top:8px;font-size:12px;'}, [
        el('div', {style:'display:flex;justify-content:space-between;max-width:220px;'}, [
          el('span', {text:'Valor', style:'color:var(--ink-faint);'}),
          el('span', {text: fmtVal(myVal), style:'color:var(--ink);font-family:var(--font-mono);font-weight:700;'}),
        ]),
        el('div', {style:'display:flex;justify-content:space-between;max-width:220px;'}, [
          el('span', {text:'Ranking', style:'color:var(--ink-faint);'}),
          el('span', {text: myRank ? `#${myRank.rank} de ${myRank.total}` : '—', style:'color:var(--ink);font-family:var(--font-mono);font-weight:700;'}),
        ]),
      ]),
    ]);
    panel.appendChild(summary);
  }

  // Toggle Ranking (lista) / Distribución (histograma) — la lista sirve
  // para ver nombres puntuales, el histograma para entender rápido si el
  // valor del jugador es un outlier o está pegado al promedio del grupo.
  state.rankingView = state.rankingView || 'list';
  const tabBtn = (key, label) => el('button', {
    type:'button', text: label,
    style:`flex:1;padding:6px 8px;font-size:11.5px;font-weight:700;border-radius:6px;cursor:pointer;
           transition:background .2s ease, border-color .2s ease, color .2s ease;
           background:${state.rankingView===key ? 'var(--gold-soft)' : 'transparent'};
           border:1px solid ${state.rankingView===key ? 'var(--gold)' : 'var(--border)'};
           color:${state.rankingView===key ? 'var(--gold)' : 'var(--ink-dim)'};`,
    onclick: () => { state.rankingView = key; renderMain(); }
  });
  panel.appendChild(el('div', {style:'display:flex;gap:6px;margin-bottom:10px;'}, [
    tabBtn('list', 'Ranking'),
    tabBtn('dist', 'Distribución'),
  ]));

  if(state.rankingView === 'dist'){
    panel.appendChild(el('div', {class:'fade-in'}, [renderDistributionView(rows, myVal)]));
  } else {
    const list = el('div', {class:'rank-list fade-in'});
    const playerRowRef = state.selectedRow;
    rows.forEach((r, i) => {
      const isMe = r.ref === playerRowRef;
      const row = el('div', {class:'rank-row' + (isMe ? ' me' : '')}, [
        el('span', {class:'rk-num', text: '#' + (i+1)}),
        el('span', {class:'rk-name', text: r.team ? `${r.name} — ${r.team}` : r.name}),
        el('span', {class:'rk-val', text: fmtVal(r.val)}),
      ]);
      list.appendChild(row);
    });
    panel.appendChild(list);

    // Centra la fila del jugador DENTRO de la lista interna nada más —
    // seteando scrollTop directo en vez de scrollIntoView(), que hacía
    // scroll de contenedores ancestros (¡hasta la página entera!) cuando
    // el jugador estaba abajo del todo. Se hace siempre que se muestra la
    // lista, sin animación, así nunca se "salta" la ventana.
    setTimeout(() => {
      const meRow = list.querySelector('.rank-row.me');
      if(meRow){
        list.scrollTop = meRow.offsetTop - (list.clientHeight / 2) + (meRow.clientHeight / 2);
      }
    }, 0);
  }

  return panel;
}

/* Histograma: cuántos jugadores del grupo caen en cada rango de valores,
   con la barra del jugador resaltada en dorado, más una línea vertical
   exacta (no solo la barra completa) marcando su valor puntual, y media
   /mediana del grupo debajo para dar contexto sin sobrecargar la vista. */
function renderDistributionView(rows, myVal){
  const dist = computeDistribution(rows);
  if(!dist || !dist.bins){
    return el('div', {class:'helptext', text:'No hay suficiente variación de datos para mostrar una distribución.'});
  }
  const { bins, min, max, mean, median } = dist;
  const maxCount = Math.max(...bins.map(b => b.count), 1);
  const wrap = el('div', {style:'display:flex;flex-direction:column;gap:10px;'});

  // wrapper relativo para poder superponer la línea+etiqueta de "Tu valor"
  const chartWrap = el('div', {style:'position:relative;padding-top:22px;'});
  const chart = el('div', {style:'display:flex;align-items:flex-end;gap:3px;height:150px;padding:0 2px;'});
  bins.forEach(b => {
    const isMyBin = myVal !== null && myVal >= b.from && (myVal < b.to || (b === bins[bins.length-1] && myVal <= b.to));
    const h = Math.max(3, Math.round((b.count / maxCount) * 130));
    const bar = el('div', {
      title: `${fmtVal(b.from)} – ${fmtVal(b.to)}: ${b.count} jugador${b.count===1?'':'es'}`,
      style:`flex:1;height:${h}px;border-radius:3px 3px 0 0;transition:height .25s ease;
             background:${isMyBin ? 'var(--gold)' : 'var(--blue)'};
             opacity:${isMyBin ? '1' : '.55'};`
    });
    chart.appendChild(bar);
  });
  chartWrap.appendChild(chart);

  // marcador exacto del valor del jugador dentro del rango, con etiqueta arriba
  if(myVal !== null && max > min){
    const posPct = Math.min(100, Math.max(0, ((myVal - min) / (max - min)) * 100));
    chartWrap.appendChild(el('div', {style:`position:absolute;left:${posPct}%;top:22px;bottom:0;width:2px;
      background:var(--gold);opacity:.9;pointer-events:none;transform:translateX(-1px);`}));
    chartWrap.appendChild(el('div', {style:`position:absolute;left:${posPct}%;top:0;transform:translateX(-50%);
      font-size:10px;font-weight:700;color:var(--gold);white-space:nowrap;pointer-events:none;`}, [
      el('span', {text:'Tu valor'}),
    ]));
  }
  wrap.appendChild(chartWrap);

  wrap.appendChild(el('div', {style:'display:flex;justify-content:space-between;font-size:10.5px;color:var(--ink-faint);font-family:var(--font-mono);'}, [
    el('span', {text: fmtVal(min)}),
    el('span', {text: fmtVal(max)}),
  ]));

  // media/mediana: línea discreta, poco protagonismo, solo contexto
  wrap.appendChild(el('div', {style:'display:flex;gap:16px;font-size:10.5px;color:var(--ink-faint);padding-top:2px;border-top:1px solid var(--border);margin-top:2px;'}, [
    el('span', {}, [el('span', {text:'Media: '}), el('span', {text: fmtVal(mean), style:'color:var(--ink-dim);font-family:var(--font-mono);'})]),
    el('span', {}, [el('span', {text:'Mediana: '}), el('span', {text: fmtVal(median), style:'color:var(--ink-dim);font-family:var(--font-mono);'})]),
  ]));

  return wrap;
}

/* ---- Export PNG con identidad "informe editorial" (Wyscout/Hudl/Opta) ---- */
async function exportPNG(format = state.exportFormat || '4:5'){
  const svg = document.getElementById('wheel-svg');
  if(!svg){ alert('Nada para exportar'); return; }

  try{ if(document.fonts && document.fonts.ready) await document.fonts.ready; }catch(e){}

  const serializer = new XMLSerializer();
  const svgClone = svg.cloneNode(true);
  const wheelOuter = serializer.serializeToString(svgClone);

  const titleText = formatPlayerTitle();
  const club = state.meta.club || '';
  const pos = state.presetUI.position || '';
  const role = state.presetUI.role || '';
  const clubRoleLine = [club, (pos && role ? `${pos} (${role})` : (pos || role))].filter(Boolean).join(' · ');
  const compSeason = [state.meta.competition || '', state.meta.season || ''].filter(Boolean).join(' ');
  const groupSuffix = (state.meta.groupLabel || '').trim();
  const percentileLine = ['Percentiles' + (groupSuffix ? ` ${groupSuffix}` : ''), compSeason].filter(Boolean).join(' | ');
  const extractionDate = state.meta.extractionDate || 'no indicada';

  // Bandera: la traemos como data URI en base64 ANTES de armar el SVG.
  // Si la embebiéramos como <image href="https://flagcdn.com/..."> el
  // navegador la pide en el momento de rasterizar para canvas.toBlob(),
  // y como es un recurso cross-origin eso "tinta" el canvas y explota el
  // export con SecurityError. Con la imagen ya en base64 no hace falta
  // ningún pedido de red adicional al rasterizar, así que no hay problema.
  const countryName = resolveCountryName();
  const fifaCode = countryToFifaCode(countryName);
  let flagDataUri = null, flagAspect = 4 / 3;
  if(fifaCode){
    try{
      const resp = await fetch(flagCdnUrl(fifaCode));
      const blob = await resp.blob();
      flagDataUri = await new Promise((res, rej) => {
        const reader = new FileReader();
        reader.onload = () => res(reader.result);
        reader.onerror = rej;
        reader.readAsDataURL(blob);
      });
      const dims = await new Promise((res) => {
        const img = new Image();
        img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => res(null);
        img.src = flagDataUri;
      });
      if(dims && dims.h) flagAspect = dims.w / dims.h;
    }catch(e){ flagDataUri = null; } // sin conexión / bandera no encontrada: seguimos sin ella
  }

  function escapeXml(s){
    if(!s) return '';
    return String(s)
      .replace(/&/g,'&amp;')
      .replace(/</g,'&lt;')
      .replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;')
      .replace(/'/g,'&#39;');
  }
  // Mide texto real con canvas 2D (usa el mismo font-family/weight que se
  // va a dibujar) para poder achicar automáticamente lo que no entre, en
  // vez de recortarlo o dejar que se superponga a la bandera.
  const measureCtx = document.createElement('canvas').getContext('2d');
  function textWidth(text, font){
    measureCtx.font = font;
    return measureCtx.measureText(text || '').width;
  }
  function fitFontSize(text, maxWidth, family, weight, basePx, minPx){
    let size = basePx;
    while(size > minPx && textWidth(text, `${weight} ${size}px ${family}`) > maxWidth) size -= 0.5;
    return size;
  }

  const layouts = {
    '4:5': { w:1080, h:1350, header:178, footer:176 },
    '1:1': { w:1080, h:1080, header:150, footer:150 },
    '9:16': { w:1080, h:1920, header:190, footer:180 },
  };
  const layout = layouts[format] || layouts['4:5'];
  const W = layout.w, H = layout.h, MARGIN = 60;
  const HEADER_H = layout.header, FOOTER_H = layout.footer;
  const WHEEL_H = Math.min(W - MARGIN * 2, H - HEADER_H - FOOTER_H);
  const contentOffset = Math.max(0, (H - HEADER_H - WHEEL_H - FOOTER_H) / 2);
  const wheelScale = WHEEL_H / 790;
  const wheelX = (W - WHEEL_H) / 2 + 45 * wheelScale;
  const wheelY = contentOffset + HEADER_H + 45 * wheelScale;
  const wheelGroup = wheelOuter.replace(/^<svg[^>]*>/i, `<g transform="translate(${wheelX.toFixed(2)}, ${wheelY.toFixed(2)}) scale(${wheelScale.toFixed(5)})">`).replace(/<\/svg>$/i, '</g>');

  /* ---- Encabezado compacto: nombre (izq) + bandera (der) arriba;
     club/rol debajo; competición/temporada en una tercera línea más chica
     y en color secundario. Todo responsive vía medición real de texto. ---- */
  const flagH = 38, flagW = flagDataUri ? flagH * flagAspect : 0;
  const flagGap = flagDataUri ? 14 : 0;
  const nameMaxW = W - MARGIN * 2 - flagW - flagGap;
  const nameFamily = "'Space Grotesk', sans-serif";
  const nameSize = titleText ? fitFontSize(titleText, nameMaxW, nameFamily, 700, 36, 20) : 36;

  const clubMaxW = W - MARGIN * 2;
  const clubFamily = "'Inter', sans-serif";
  const clubSize = clubRoleLine ? fitFontSize(clubRoleLine, clubMaxW, clubFamily, 700, 20, 12) : 20;
  const compSize = percentileLine ? fitFontSize(percentileLine, clubMaxW, clubFamily, 500, 15, 10) : 15;

  let headerMarkup = '';
  if(titleText){
    headerMarkup += `<text x="${MARGIN}" y="52" text-anchor="start" font-family="${nameFamily}" font-weight="700" font-size="${nameSize}" fill="#CDA653">${escapeXml(titleText)}</text>`;
  }
  if(flagDataUri){
    const flagY = 52 - flagH * 0.78;
    headerMarkup += `<image href="${flagDataUri}" x="${W - MARGIN - flagW}" y="${flagY}" width="${flagW}" height="${flagH}" preserveAspectRatio="xMidYMid slice" rx="3"/>`;
  }
  if(clubRoleLine){
    headerMarkup += `<text x="${MARGIN}" y="91" text-anchor="start" font-family="${clubFamily}" font-weight="700" font-size="${clubSize}" fill="#E0E4EC">${escapeXml(clubRoleLine)}</text>`;
  }
  if(percentileLine){
    headerMarkup += `<text x="${MARGIN}" y="119" text-anchor="start" font-family="${clubFamily}" font-weight="500" font-size="${compSize}" fill="#929BAA">${escapeXml(percentileLine)}</text>`;
  }
  headerMarkup += `<path d="M ${MARGIN} 143 H ${W - MARGIN}" stroke="#CDA653" stroke-opacity="0.6" stroke-width="1"/>`;

  /* ---- Pie editorial: fuente, universo, fecha de extracción, firma y
     leyenda compacta. Sin textos de interacción en el PNG. ---- */
  const footerY0 = contentOffset + HEADER_H + WHEEL_H;
  const minimumMinutes = state.filters
    .filter(f => f.col === state.minutesCol && ['>=','>'].includes(f.op) && String(f.val || '').trim())
    .map(f => `${f.op} ${f.val} min`).join(' · ');
  const sourceLine = ['Fuente: Wyscout', compSeason, `${groupRows().length} jugadores`, minimumMinutes ? `Mínimo ${minimumMinutes}` : ''].filter(Boolean).join(' · ');
  let footerMarkup = `
    <text x="${MARGIN}" y="${footerY0 + 38}" text-anchor="start" fill="#929BAA" font-family="Inter, sans-serif" font-weight="500" font-size="13">${escapeXml(sourceLine)}</text>
    <text x="${MARGIN}" y="${footerY0 + 63}" text-anchor="start" fill="#929BAA" font-family="Inter, sans-serif" font-weight="500" font-size="13">Fecha de extracción: ${escapeXml(extractionDate)}</text>
    <text x="${MARGIN}" y="${footerY0 + 99}" text-anchor="start" fill="#717B8D" font-family="Inter, sans-serif" font-weight="600" font-size="12" letter-spacing=".6">RUEDA DE PERCENTILES · SCOUTING</text>
  `;
  const legendItems = [
    { color: BUCKET.elite, label:'Top 10% · P90–P100' },
    { color: BUCKET.above, label:'P65–P89' },
    { color: BUCKET.avg, label:'P34–P64' },
    { color: BUCKET.below, label:'P0–P33' },
  ];
  const legendFont = "600 12px 'Inter', sans-serif";
  const swatch = 9, swatchGap = 7, itemGap = 24;
  // Fila única no entra (el texto más largo hace que el bloque supere los
  // ~690px disponibles y pise el texto de la izquierda), así que va en
  // grilla 2x2 — más compacta y más legible, como en un informe real.
  const legendRows = [[legendItems[0], legendItems[1]], [legendItems[2], legendItems[3]]];
  const rowWidths = legendRows.map(row =>
    row.reduce((sum, it) => sum + swatch + swatchGap + textWidth(it.label, legendFont), 0) + itemGap * (row.length - 1)
  );
  const legendBlockW = Math.max(...rowWidths);
  const legendStartX = (W - MARGIN) - legendBlockW;
  const legendRowYs = [footerY0 + 38, footerY0 + 62];
  legendRows.forEach((row, ri) => {
    let x = legendStartX;
    const y = legendRowYs[ri];
    row.forEach(it => {
      footerMarkup += `<rect x="${x}" y="${y - swatch + 2}" width="${swatch}" height="${swatch}" rx="2" fill="${it.color}"/>`;
      footerMarkup += `<text x="${x + swatch + swatchGap}" y="${y + 3}" text-anchor="start" font-family="Inter, sans-serif" font-weight="600" font-size="12" fill="#929BAA">${escapeXml(it.label)}</text>`;
      x += swatch + swatchGap + textWidth(it.label, legendFont) + itemGap;
    });
  });

  const wrapper = `
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
      <rect x="0" y="0" width="${W}" height="${H}" fill="#0D101A"/>
      <g transform="translate(0, ${contentOffset.toFixed(2)})">${headerMarkup}</g>

      ${wheelGroup}

      ${footerMarkup}
    </svg>
  `;

  const svgBlob = new Blob([wrapper], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const scale = 1;
    const canvas = document.createElement('canvas');
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0D101A';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, W, H);
    URL.revokeObjectURL(url);
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(state.meta.displayName||'rueda').replace(/\s+/g,'_')}_percentiles.png`;
      a.click();
    });
  };
  img.onerror = () => alert('No se pudo exportar el PNG. Probá con "Guardar configuración" y generá el gráfico de nuevo.');
  img.src = url;
}
/* ---- Guardar / cargar configuración (categorías, métricas, filtros, meta) ---- */
function exportConfig(){
  const cfg = {
    playerCol: state.playerCol, teamCol: state.teamCol, posCol: state.posCol, minutesCol: state.minutesCol, ageCol: state.ageCol, heightCol:state.heightCol, footCol: state.footCol,
    filters: state.filters, categories: state.categories, meta: state.meta, presetUI:state.presetUI, profile:state.profile
  };
  const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'config_rueda.json';
  a.click();
}
function importConfig(file){
  const reader = new FileReader();
  reader.onload = (e) => {
    try{
      const cfg = JSON.parse(e.target.result);
      // validación mínima
      if(cfg && typeof cfg === 'object'){
        Object.assign(state, {
          playerCol: cfg.playerCol, teamCol: cfg.teamCol, posCol: cfg.posCol, minutesCol: cfg.minutesCol, ageCol: cfg.ageCol || state.ageCol, heightCol:cfg.heightCol || state.heightCol, footCol:cfg.footCol || state.footCol,
          filters: cfg.filters || [], categories: cfg.categories || [], meta: cfg.meta || state.meta,
          presetUI: cfg.presetUI || state.presetUI, profile: cfg.profile || state.profile
        });
        // Si la configuración se creó con el Excel en inglés, se sustituyen
        // sus encabezados por los equivalentes disponibles en el archivo
        // actual antes de redibujar filtros, categorías y el perfil.
        remapSavedColumns();
        refreshAll();
        alert('Configuración cargada. Elegí el jugador y generá el gráfico.');
        return;
      }
      throw new Error('Formato inválido');
    }catch(err){ alert('El archivo de configuración no es válido.'); }
  };
  reader.readAsText(file);
}

/* ---- boot ---- */
function refreshAll(){
  renderSidebar();
  refreshCount();
  renderMain();
}

document.addEventListener('DOMContentLoaded', refreshAll);

// Se exporta para que compare.js (pestaña de comparación) pueda reusar
// estas piezas en vez de reimplementarlas.
export {
  state, el, opt, sortedRowsForPicker, playerLabel, titleForRow, resolveCountryName,
  groupRows, comparisonContextLabel, numVal, computePercentile, fmtVal, renderWheelSVG, renderMain, ordinal, bucketColor,
  applyPreset, shortlistKey, loadShortlist, currentShortlistInfo, renameCurrentShortlist, isShortlisted, getShortlistItem, upsertShortlist, updateShortlistItem, removeShortlistItem,
  selectPlayerForWheel,
};
