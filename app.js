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

// Los matices de rendimiento pertenecen exclusivamente a BUCKET.
const CATEGORY_SWATCHES = [
  ['Violeta', '#A78BFA'], ['Plata', '#D4D7DD'], ['Orquídea', '#D77AC8'],
  ['Marfil', '#E7E3DA'], ['Ciruela', '#986D96'], ['Grafito', '#85838B'],
  ['Lavanda', '#CDC1EA'], ['Topo', '#AA9C95'],
  ['Cian', '#48DCE8'], ['Rosa', '#FF90C6'], ['Amatista', '#9354DC'], ['Hielo', '#CEFAFF'],
  ['Fucsia', '#EE50BC'], ['Petróleo', '#3797A4'], ['Malva', '#B985AB'], ['Perla', '#FFF8FF'],
  ['Berenjena', '#A05291'], ['Aguamarina', '#81F3E8'], ['Lila', '#E2A1FF'], ['Pizarra', '#8199A5'],
  ['Peonía', '#D95194'], ['Niebla', '#ABC5C6'], ['Púrpura', '#C862FF'], ['Rosa pastel', '#FFD1EA']
];
const PALETTE = CATEGORY_SWATCHES.map(([,color]) => color);
const LEGACY_CATEGORY_COLORS = ['#6089D8','#4B9973','#C9A052','#C15C5C','#8A72C2','#3F9AA8','#B96E8C','#7C9C4A'];

function restoreCategoryColors(items){
  return items.map((cat,i) => {
    const color = String(cat.color || '').toUpperCase();
    const current = PALETTE.indexOf(({'#AD84DF':'#A78BFA','#BDC1C8':'#D4D7DD','#DA86CE':'#D77AC8'})[color] || color);
    const legacy = LEGACY_CATEGORY_COLORS.indexOf(color);
    const fallback = Number.isInteger(cat.colorIdx) && cat.colorIdx >= 0 ? cat.colorIdx : i;
    const index = current >= 0 ? current : legacy >= 0 ? legacy : fallback % PALETTE.length;
    return {...cat, color:PALETTE[index], colorIdx:index};
  });
}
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

let activeCategories = [];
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
  get categories(){ return activeCategories; },
  set categories(items){ activeCategories = restoreCategoryColors(items); },
  selectedRow: null,
  meta: {
    displayName: '', groupLabel: 'vs. jugadores del grupo', competition: '',
    club: '', season: '', flag: '', centerLabel: '', bio1: '', bio2: '', age: '',
    selectedNationality: ''
  },
  presetUI: { position: '', role: '', customName: '', includePhysical: false },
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

function comparisonContextLabel(group = groupRows()){
  const count = group.length;
  const allCentral = count > 0 && state.posCol && group.every(row =>
    String(row[state.posCol] || '').split(/[,;/]/).some(pos => /^(CB|RCB|LCB)$/i.test(pos.trim())));
  const noun = allCentral ? (count===1 ? 'central' : 'centrales') : (count===1 ? 'jugador' : 'jugadores');
  const parts = [`${count} ${noun}`];
  const competition = [state.meta.competition, state.meta.season].filter(Boolean).join(' ');
  if(competition) parts.push(competition);
  const signs = {'>=':'≥', '<=':'≤', '!=':'≠'};
  for(const f of state.filters){
    if(!f.col || !String(f.val ?? '').trim()) continue;
    if(f.col === state.minutesCol && f.op === '>='){
      parts.push(`${Number(f.val).toLocaleString('es-AR')} minutos o más`);
      continue;
    }
    const col = f.col === state.posCol ? 'Posición' : f.col;
    parts.push(`${col} ${signs[f.op] || f.op || '='} ${f.val}`);
  }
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
    state.presetUI.role = preset.role;
    state.profile.lastCategorySignature = null;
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
  Object.assign(state.presetUI, {position:preset.position, role:preset.role});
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

const customPreset = PRESETS.find(p => p.custom);
function isCustomPreset(){
  return state.presetUI.position === customPreset.position;
}
export function customPresetName(){
  const name = state.presetUI.customName;
  return isCustomPreset() && typeof name === 'string' ? name.trim() : '';
}
export function shortlistPresetLabel(){
  const {position,role} = state.presetUI;
  return isCustomPreset() ? customPresetName() || position : [position,role].filter(Boolean).join(' · ');
}

function categoryColorPicker(cat, ci){
  const current = CATEGORY_SWATCHES[cat.colorIdx][0];
  const label = 'Cambiar color de ' + cat.name + ' · ' + current;
  const picker = el('div', {id:'category-colors-'+ci, role:'group', 'aria-label':'Colores de categoría',
    style:'display:none;padding:10px;background:#111726;border-bottom:1px solid var(--border);'});
  const swatch = el('button', {type:'button', class:'cat-swatch', title:label, 'aria-label':label,
    'aria-controls':picker.id, 'aria-expanded':'false',
    style:'width:22px;height:22px;padding:0;cursor:pointer;background:'+cat.color});
  function toggle(open){
    picker.style.display = open ? 'block' : 'none';
    swatch.setAttribute('aria-expanded', String(open));
  }
  swatch.addEventListener('click', ()=>toggle(picker.style.display === 'none'));
  picker.addEventListener('keydown', e=>{
    if(e.key==='Escape'){ toggle(false); swatch.focus(); }
  });
  const caption = el('div', {text:current, style:'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px;font-weight:600;color:var(--ink);margin-bottom:8px;'});
  const grid = el('div', {style:'display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;'});
  CATEGORY_SWATCHES.forEach(([name,color],idx)=>{
    const selected = idx === cat.colorIdx;
    const used = state.categories.filter(c=>c!==cat && c.color===color).map(c=>c.name);
    const title = used.length ? name + ' · En uso en ' + used.join(', ') : name;
    grid.appendChild(el('button', {type:'button', title, 'aria-label':title, 'aria-pressed':String(selected),
      text:selected ? '✓' : used.length ? '•' : '',
      style:'background:'+color+';border:1px solid #FFFFFF30;border-radius:5px;height:30px;padding:0;cursor:pointer;color:#090D18;font-size:17px;font-weight:800;',
      onmouseenter:()=>caption.textContent = title, onfocus:()=>caption.textContent = title,
      onclick:()=>{
        cat.colorIdx = idx;
        cat.color = color;
        renderSidebar();
        renderMain();
        document.querySelectorAll('.cat-swatch')[ci]?.focus();
      }
    }));
  });
  grid.addEventListener('mouseleave', ()=>caption.textContent = current);
  picker.appendChild(caption);
  picker.appendChild(grid);
  picker.appendChild(el('div', {class:'helptext', text:'✓ Seleccionado   ·   • En otra categoría'}));
  return {swatch, picker};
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
      state.presetUI.role = isCustomPreset() ? customPreset.role : '';
      renderSidebar();
      renderMain();
    }});
    posSel.appendChild(opt('', 'posición...'));
    positions.forEach(p => posSel.appendChild(opt(p, p, state.presetUI.position === p)));

    const rolesForPos = PRESETS.filter(p => p.position === state.presetUI.position);
    const roleSel = el('select', {disabled: !state.presetUI.position, onchange:(e)=>{
      state.presetUI.role = e.target.value;
      renderMain();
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

    const custom = isCustomPreset();
    const nameField = custom ? el('div', {style:'margin-top:10px;'}, [
      el('label', {class:'field-label', for:'preset-name', text:'Nombre del preset en el PNG'}),
      el('input', {id:'preset-name', type:'text', maxlength:60, placeholder:'Ej. Central dominante',
        value:customPresetName(), style:'width:100%;', oninput:e=>{
          state.presetUI.customName = e.target.value.trim();
          if(state.viewMode === 'single' || state.viewMode === 'compare') renderMain();
        }}),
      el('div', {class:'helptext', text:'Aparece junto al club. Podés cambiarlo sin reiniciar las métricas.'})
    ]) : null;
    const picker = el('input', {type:'file', accept:'.json', style:'display:none;', onchange:e=>{
      const file = e.target.files[0];
      if(file) importConfig(file, true);
      e.target.value = '';
    }});
    const applyBtn = el('button', {class:'btn btn-sm', text:custom ? 'Empezar de cero' : 'Aplicar preset', style:'white-space:nowrap;', onclick:()=>{
      const preset = PRESETS.find(p => p.position === state.presetUI.position && p.role === state.presetUI.role);
      if(!preset){ alert('Elegí posición y rol primero.'); return; }
      applyPreset(preset, state.presetUI.includePhysical);
    }});

    children.push(
      el('div', {class:'preset-box'}, [
        el('label', {class:'field-label', text:'Preset de posición y rol (estilo scouting)'}),
        custom ? posSel : el('div', {class:'row2'}, [posSel, roleSel]),
        nameField, picker,
        el('div', {style:'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;'}, [
          applyBtn,
          custom ? el('button', {class:'btn btn-sm btn-gold', text:'Exportar preset', onclick:exportPreset}) : null,
          el('button', {class:'btn btn-sm', text:'Cargar preset', onclick:()=>picker.click()})
        ]),
        hasPhysicalCats ? physRow : null,
        el('div', {class:'helptext', text:custom ? 'El JSON guarda el nombre, las categorías, los colores, las métricas y los pesos.' : 'Autocompleta categorías y métricas típicas del rol, buscando columnas similares en tu tabla. Podés editarlas después.'})
      ])
    );
  }

  state.categories.forEach((cat, ci) => {
    const {swatch, picker} = categoryColorPicker(cat, ci);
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
    children.push(el('div', {class:'cat-card'}, [catHead, picker, catBody]));
  });

  children.push(el('button', {class:'btn-ghost', text:'+ Categoría', disabled, onclick:()=>{
    const free = PALETTE.findIndex(color=>!state.categories.some(c=>c.color===color));
    const idx = free >= 0 ? free : state.categories.length % PALETTE.length;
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
// Las fotos locales pertenecen a la fila elegida, nunca al preset.
const playerPhotos = new WeakMap();
function currentPhoto(){
  const row = state.selectedRow;
  if(!row) return '';
  const saved = state.meta.portrait;
  if(saved && saved.key === shortlistKey(row) && typeof saved.src === 'string' &&
     /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(saved.src)){
    playerPhotos.set(row, saved.src);
    delete state.meta.portrait;
  }
  return playerPhotos.get(row) || '';
}

function playerPhotoControl(){
  const row = state.selectedRow;
  const photo = currentPhoto();
  const input = el('input', {type:'file', accept:'image/png,image/webp,image/jpeg', style:'display:none;'});
  const button = el('button', {type:'button', class:'btn btn-sm', disabled:!row,
    text:photo ? 'Cambiar foto' : 'Cargar foto', onclick:()=>input.click()});
  input.addEventListener('change', async ()=>{
    const file = input.files[0];
    if(!file || !row) return;
    input.value = '';
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)){
      alert('Elegí una foto PNG, JPG o WebP.'); return;
    }
    const url = URL.createObjectURL(file);
    button.disabled = true;
    try{
      const img = new Image();
      img.src = url;
      await img.decode();
      // Conservar proporciones y transparencia sin guardar el original a tamaño completo.
      const ratio = Math.min(1, 768/Math.max(img.naturalWidth,img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth*ratio));
      canvas.height = Math.max(1, Math.round(img.naturalHeight*ratio));
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      playerPhotos.set(row,canvas.toDataURL('image/png'));
    }catch(err){
      alert('No se pudo leer la foto. Probá con otro PNG, JPG o WebP.'); return;
    }finally{
      URL.revokeObjectURL(url);
      button.disabled = false;
    }
    if(row === state.selectedRow){ renderSidebar(); renderMain(); }
  });
  return el('div', {style:'margin-top:14px;'}, [
    el('label', {class:'field-label', text:'Foto del jugador'}),
    el('div', {style:'display:flex;align-items:center;gap:8px;'}, [
      photo ? el('img', {src:photo,alt:'Foto seleccionada',style:'width:42px;height:52px;object-fit:contain;'}) : null,
      input,button,
      photo ? el('button', {type:'button',class:'btn btn-sm',text:'Quitar foto',onclick:()=>{
        playerPhotos.delete(row); renderSidebar(); renderMain();
      }}) : null
    ]),
    el('div', {class:'helptext',text:row ? 'Encabezado del radar individual · PNG, WebP o JPG. Para un rostro recortado, usá fondo transparente.' : 'Elegí un jugador para cargar su foto.'})
  ]);
}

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

  children.push(playerPhotoControl());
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
const R_RING_IN = 267;   // anillo fino de categoría (inicio)
const R_RING_OUT = 289;  // anillo fino de categoría (fin)
const R_CATLABEL = (R_RING_IN + R_RING_OUT) / 2;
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
    const withFonts = svgString.replace(/<svg\b[^>]*>/i, tag => tag + '<style>' + RADAR_FONT_CSS + '</style>');
    const svgBlob = new Blob([withFonts], { type: 'image/svg+xml;charset=utf-8' });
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

// Ajusta etiquetas que exceden ancho disponible (se ejecuta después de insertarse el SVG en DOM)
function fitLabelsToArcs(svg){
  svg.querySelectorAll('[data-maxw]').forEach(t => {
    const maxW = parseFloat(t.getAttribute('data-maxw'));
    if(!maxW || maxW <= 4) return;
    t.removeAttribute('textLength');
    t.removeAttribute('lengthAdjust');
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

function appendArcLabel(parent, defs, label, radius, a1, a2, attrs){
  const lowerHalf = normAngle((a1 + a2) / 2) < 180;
  const baselineOffset = Number(attrs['font-size']) * .33;
  const r = radius + (lowerHalf ? baselineOffset : -baselineOffset);
  const id = uid('arc');
  const d = lowerHalf ? arcPathDir(r, a2, a1, 0) : arcPathDir(r, a1, a2, 1);
  defs.appendChild(svgEl('path', {id, d}));
  const text = svgEl('text', {'font-family':RADAR_BODY, 'text-anchor':'middle',
    'data-maxw':r * deg2rad(a2-a1) * .88, ...attrs});
  const path = svgEl('textPath', {href:'#'+id, startOffset:'50%'});
  path.textContent = label;
  text.appendChild(path);
  parent.appendChild(text);
}

function radarCredit(now = new Date()){
  const timeZone = 'America/Argentina/Buenos_Aires';
  const date = now.toLocaleDateString('es-AR', {timeZone, day:'2-digit', month:'2-digit', year:'numeric'});
  const time = now.toLocaleTimeString('es-AR', {timeZone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  return `Generado usando Radar de Scouting por Ramon Arce el ${date} a las ${time}.`;
}

const RADAR_LABELS = {
  'Successful defensive actions': 'Acc. defensivas exitosas',
  'Defensive duels': 'Duelos defensivos',
  'Defensive duels won %': 'Duelos defensivos ganados',
  'Aerial duels': 'Duelos aéreos',
  'Aerial duels won %': 'Duelos aéreos ganados',
  'Blocks': 'Tiros bloqueados',
  'PAdj Interceptions': 'Interceptaciones ajust.',
  'PAdj Sliding tackles': 'Entradas ajust.',
  'Interceptions': 'Interceptaciones',
  'Accurate passes %': 'Precisión de pase',
  'Passes': 'Pases',
  'Passes per 90': 'Pases',
  'Accurate crosses %': 'Precisión de centros',
  'Accurate long passes %': 'Precisión en largo',
  'Accurate progressive passes %': 'Precisión de pases progresivos',
  'Accelerations per 90': 'Aceleraciones',
  'Accelerations': 'Aceleraciones',
  'Count High Accelerations': 'Aceleraciones intensas',
  'High Accelerations': 'Aceleraciones intensas',
  'HI Distance': 'Distancia a alta intensidad',
  'Max Speed': 'Velocidad máxima',
  'Sprint Distance': 'Distancia al esprint',
  'Clean sheets': 'Vallas invictas',
  'Crosses': 'Centros',
  'Crosses to goalie box': 'Centros al área chica',
  'Deep completed crosses': 'Centros profundos completados',
  'Deep completions': 'Envíos profundos completados',
  'Dribbles': 'Regates',
  'Exits per 90': 'Salidas',
  'Forward passes': 'Pases hacia adelante',
  'Fouls': 'Faltas',
  'Fouls suffered': 'Faltas recibidas',
  'Goal conversion %': 'Conversión de remates',
  'Goals': 'Goles',
  'Head goals': 'Goles de cabeza',
  'Key passes': 'Pases clave',
  'Long passes per 90': 'Pases largos',
  'Long passes': 'Pases largos',
  'Non penalty goals': 'Goles sin penal',
  'Offensive duels': 'Duelos ofensivos',
  'Offensive duels won %': 'Duelos ofensivos ganados',
  'Passes to final third': 'Pases al último tercio',
  'Passes to penalty area': 'Pases al área',
  'Goals prevented': 'Goles evitados',
  'Progressive passes': 'Pases progresivos',
  'Progressive runs': 'Carreras progresivas',
  'Received long passes': 'Pases largos recibidos',
  'Passes received': 'Pases recibidos',
  'Received passes': 'Pases recibidos',
  'Save %': 'Atajadas',
  'Shot assists': 'Asistencias de remate',
  'Shots': 'Remates',
  'Shots against': 'Remates recibidos',
  'Shots on target %': 'Remates al arco',
  'Sliding tackles': 'Entradas',
  'Smart passes': 'Pases inteligentes',
  'Successful dribbles %': 'Regates exitosos',
  'Through passes': 'Pases en profundidad',
  'Touches in box': 'Toques en el área',
};

function radarMetric(m, value){
  const original = m.label || m.col;
  const name = Object.hasOwn(RADAR_LABELS, original) ? RADAR_LABELS[original] : original;
  const percent = /%/.test(m.col + original);
  const per90 = /(?:\/\s*90\b|\bper 90\b|\ben los 90\b)/i;
  const label = !percent && per90.test(m.col) && !per90.test(name) ? name + ' /90' : name;
  const formatted = value === null ? '—' : value.toLocaleString('es-AR', {maximumFractionDigits:2});
  return { label, valueText: value !== null && percent ? formatted + ' %' : formatted };
}

export function minutesSummary(player, group=groupRows()){
  const minutes = state.minutesCol ? numVal(player,state.minutesCol) : null;
  const minutesText = minutes === null ? '' : Math.round(minutes).toLocaleString('es-AR')+' min';
  const stats = computePercentile(group,state.minutesCol,minutes,false);
  const ranked = minutes !== null && stats.n && group.includes(player);
  const minutesBadge = ranked ? ordinal(stats.pct) : '';
  // Los empates en minutos comparten puesto; el denominador omite filas sin dato.
  const rank = ranked ? 1+group.filter(row => {
    const value = numVal(row,state.minutesCol);
    return value !== null && value > minutes;
  }).length : 0;
  const minutesRank = ranked ? `(${rank}.º/${stats.n})` : '';
  return {minutesText, minutesBadge, minutesRank};
}

export function minutesLabel({minutesText,minutesBadge,minutesRank}){
  return el('span', {style:'display:inline-flex;align-items:baseline;gap:4px;flex-wrap:wrap;',
    title:minutesBadge ? 'Percentil y puesto por minutos jugados en el grupo de comparación' : ''}, [
    el('strong',{text:minutesText || '—'}),
    minutesBadge ? el('span',{text:minutesBadge,style:'padding:0 4px;border:1px solid #707885;border-radius:4px;background:#101724;color:white;font-weight:700;'}) : null,
    minutesRank ? el('span',{text:minutesRank,style:'font-size:.9em;color:#AFB9C9;'}) : null,
  ]);
}

export function radarHeader(player=state.selectedRow, individual=true){
  const group=groupRows();
  const {groupLabel} = state.meta;
  const club = individual ? state.meta.club : player[state.teamCol];
  const age = individual ? state.meta.age : player[state.ageCol];
  const {position, role} = state.presetUI;
  const height = state.heightCol ? String(player[state.heightCol] ?? '').trim() : '';
  const heightMatch = height.match(/^(\d+(?:[.,]\d+)?)\s*(cm|m)?$/i);
  let heightText = height;
  if(heightMatch){
    const value = Number(heightMatch[1].replace(',', '.'));
    const cm = heightMatch[2]?.toLowerCase() === 'cm' || (!heightMatch[2] && value > 3);
    heightText = (cm ? value / 100 : value).toLocaleString('es-AR', {
      minimumFractionDigits:2, maximumFractionDigits:2
    }) + ' m';
  }
  const playerFacts = [
    age ? `Edad: ${age} años` : '',
    heightText ? `Altura: ${heightText}` : '',

  ].filter(Boolean).join(' · ');
  const repeatsPosition = position && role && (role.toLowerCase()+' ').startsWith(position.toLowerCase()+' ');
  const positionRole = isCustomPreset() ? customPresetName() || position : position && role && !repeatsPosition ? `${position} (${role})` : role || position;
  const customGroup = groupLabel && groupLabel !== 'vs. jugadores del grupo' ? groupLabel : '';
  return {
    clubRoleLine: [club, positionRole].filter(Boolean).join(' · '),
    percentileLine: [customGroup, comparisonContextLabel(group)].filter(Boolean).join(' · '),
    playerFacts, ...minutesSummary(player,group),
  };
}

const MEDIAN_NOTE = 'P50 · Mediana de los jugadores con dato en cada métrica';

const RADAR_LEGEND = [
  [BUCKET.below, 'P0–P33'], [BUCKET.avg, 'P34–P64'],
  [BUCKET.above, 'P65–P89'], [BUCKET.elite, 'P90–P100'],
];

function radarCategories(){
  return state.categories.filter(cat => cat.metrics.some(m => m.col)).map((cat,i) => ({
    name:cat.name, color:cat.color || PALETTE[i % PALETTE.length]
  }));
}

function categoryKey(centered=false){
  return el('div', {style:`display:flex;flex-wrap:wrap;gap:6px 16px;padding:4px 4px 12px;${centered ? 'justify-content:center;margin-inline:17%;' : ''}`},
    radarCategories().map(cat => legendItem(cat.color,cat.name)));
}

// Cada rótulo se ubica a partir de su texto medido y del borde circular.
function statLabelBoxes(flat, player, ctx, typeScale){
  const rim = R_RING_OUT;
  const boxes = flat.map(({angles,m}) => {
    const mid = (angles.a1 + angles.a2) / 2;
    const point = polar(rim, mid);
    const dx = point.x-CX, dy = point.y-CY;
    const lateral = Math.abs(dx) > rim * .43;
    const {label,valueText} = radarMetric(m, numVal(player,m.col));
    const available = lateral ? Math.max(85, Math.min(144, 382-Math.abs(dx))) : 154;
    ctx.font = `400 ${13.5*typeScale}px ${RADAR_BODY}`;
    const widthOf = text => ctx.measureText(text).width;
    // Conserva las proporciones de las letras. Una unidad corta puede ocupar
    // la línea siguiente cuando va con una palabra larga (p. ej. /90).
    const lines = [];
    for(const word of label.trim().split(/\s+/)){
      const last = lines.length-1;
      if(last >= 0 && widthOf(lines[last]+' '+word) <= available) lines[last] += ' '+word;
      else lines.push(word);
    }
    const nameWidth = Math.max(...lines.map(widthOf));
    ctx.font = `700 ${13*typeScale}px ${RADAR_BODY}`;
    const peer = state.viewMode === 'compare' && (player === state.compare.rowA ? state.compare.rowB : state.compare.rowA);
    const peerWidth = peer ? widthOf(radarMetric(m,numVal(peer,m.col)).valueText) : 0;
    const width = Math.min(available, Math.max(nameWidth,widthOf(valueText),peerWidth)) + 1;
    const height = (lines.length+1)*15*typeScale;
    const hw = width/2, hh = height/2;
    let x = point.x, y = point.y;
    if(lateral){
      const nearestY = Math.max(0, Math.abs(dy)-hh);
      x = CX + Math.sign(dx)*(Math.sqrt(rim*rim-nearestY*nearestY)+5+hw);
    }else{
      const nearestX = Math.max(0, Math.abs(dx)-hw);
      y = CY + Math.sign(dy)*(Math.sqrt(rim*rim-nearestX*nearestX)+5+hh);
    }
    return {typeScale,nameFontMax:13.5*typeScale*Math.min(1,available/Math.max(nameWidth,1)),mid,point,x,y,hw,hh,lines,valueText,lateral,side:Math.sign(dx)};
  });
  let scale = 1;
  boxes.forEach((a,i) => {
    scale = Math.min(scale,(392-Math.abs(a.x-CX))/a.hw,(392-Math.abs(a.y-CY))/a.hh);
    boxes.slice(i+1).forEach(b => {
      scale = Math.min(scale,Math.max(Math.abs(a.x-b.x)/(a.hw+b.hw+4),
        Math.abs(a.y-b.y)/(a.hh+b.hh+4)));
    });
  });
  return boxes.map(box => ({...box,scale}));
}

function drawStatLabel(parent, box, origin){
  const {x,y,hw,hh,scale,lines,lateral,side,point,mid,valueText} = box;
  const anchor = lateral ? (side>0 ? 'start' : 'end') : 'middle';
  const nearX = lateral ? x-side*hw*scale : x;
  const nearY = lateral ? y : y-Math.sign(y-CY)*hh*scale;
  // El primer tramo sigue el eje del sector. El segundo llega al texto horizontal.
  const start = origin || point;
  parent.appendChild(svgEl('path',{class:'stat-leader','pointer-events':'none',
    d:`M ${start.x} ${start.y} L ${point.x} ${point.y} L ${nearX} ${nearY}`,
    fill:'none',stroke:'#A1ABB9','stroke-width':1,'stroke-linejoin':'round',opacity:.74
  }));
  const group = svgEl('g',{transform:`translate(${x} ${y}) scale(${scale})`});
  [...lines,valueText].forEach((text,i) => {
    const isValue = i===lines.length;
    const node = svgEl('text',{x:lateral ? -side*hw : 0,y:-hh+(12+i*15)*box.typeScale,
      'text-anchor':anchor,'font-family':RADAR_BODY,'font-size':Math.min((isValue ? 13 : 13.5)*box.typeScale, isValue ? Infinity : box.nameFontMax),
      'font-weight':isValue ? 700 : 400,fill:isValue ? '#C1CAD8' : '#CFD6E2','data-maxw':2*hw});
    node.textContent=text;
    group.appendChild(node);
  });
  parent.appendChild(group);
}

function percentileBadge(layer, mid, radius, pct, span){
  if(pct === null) return;
  const label = ordinal(pct);
  const size = Math.min(14.7, Math.max(1, radius*deg2rad(span)*.76/(.64*label.length+1)));
  const width = size*(.64*label.length+.7), height=size*1.25;
  const rad = deg2rad(mid);
  const extent = (Math.abs(Math.cos(rad))*width + Math.abs(Math.sin(rad))*height)/2;
  const point = polar(Math.max(R_HOLE+extent+1, Math.min(radius,R_RING_IN-extent-1)),mid);
  layer.appendChild(svgEl('rect',{x:point.x-width/2,y:point.y-height/2,width,height,rx:height*.32,fill:'#090E17'}));
  const mark=svgEl('text',{x:point.x,y:point.y,'text-anchor':'middle','dominant-baseline':'central',
    'font-family':RADAR_BODY,'font-size':size,'font-weight':700,fill:'#FFFFFF'});
  mark.textContent=label;
  layer.appendChild(mark);
  return {...point, width, height};
}

// El P50 siempre conserva su radio. Sólo cambia el tramo que lleva el texto.
function medianLabelPlacement(radius, boxes, ctx){
  // Muestreo cada grado. El margen incluye letra, contorno y medio paso.
  const padding = 12;
  const blocked = Array.from({length:360}, (_,angle)=>{
    const {x,y} = polar(radius, angle);
    return boxes.some(b=>Math.abs(x-b.x) <= b.width/2 + padding &&
                         Math.abs(y-b.y) <= b.height/2 + padding);
  });
  ctx.font = '700 10px ' + RADAR_BODY;
  for(const label of ['P50 · MEDIANA DEL GRUPO', 'P50 · MEDIANA', 'P50']){
    const width = Math.max(ctx.measureText(label).width, label.length*6);
    const half = Math.ceil((width+6)*90/(Math.PI*(radius-3.3)*.88));
    // Priorizar arriba y abajo para evitar texto casi vertical.
    for(let offset=0; offset+half<=85; offset++){
      for(const mid of [270-offset,270+offset,90-offset,90+offset]){
        const a1 = mid-half, a2 = mid+half;
        if(!blocked.slice(a1,a2+1).some(Boolean)) return {label,a1,a2};
      }
    }
  }
  // Si el círculo está ocupado, la explicación sigue al pie del gráfico.
  return null;
}

function renderWheelSVG(tooltipEl, playerRow, interactive, typeScale=1){
  interactive = interactive === undefined ? true : interactive;
  const group = groupRows();
  const player = playerRow !== undefined ? playerRow : state.selectedRow;
  const { flat, catSpans } = buildMetricLayout();

  const svg = svgEl('svg', { viewBox: '-45 -45 790 790', width: '100%', height: '100%' });
  const defs = svgEl('defs', {});
  svg.appendChild(defs);

  // sectores de métricas
  const labelContext = document.createElement('canvas').getContext('2d');
  const categoryLabels = svgEl('g', {'pointer-events':'none'});
  const badges = svgEl('g', {class:'percentile-badges', 'pointer-events':'none'});
  const badgeBoxes = [];
  const labelBoxes = statLabelBoxes(flat, player, labelContext, typeScale);
  const extent = (axis, half) => Math.max(R_RING_OUT+2,
    ...labelBoxes.map(b => Math.abs(b[axis]-(axis==='x' ? CX : CY))+b[half]*b.scale+4));
  svg.dataset.halfWidth = extent('x','hw');
  svg.dataset.halfHeight = extent('y','hh');
  flat.forEach(({cat, m, angles}, index) => {
    if(!angles) return;
    const val = numVal(player, m.col);
    const { pct } = computePercentile(group, m.col, val, m.invert);
    const {label, valueText} = radarMetric(m, val);
    const rankInfo = findGroupRank(group, player, m.col, m.invert);
    const color = bucketColor(pct);
    const outerR = pct === null ? R_HOLE : R_HOLE + (pct/100) * (R_MAX - R_HOLE);

    const wedgeGroup = svgEl('g', { class:'metric-wedge', style: interactive ? '' : 'cursor:default;' });
    if(interactive) wedgeGroup.addEventListener('click', () => openRankingPanel(cat, m));

    if(tooltipEl){
      const showTooltip = (evt) => {
        tooltipEl.innerHTML = `
          <div class="wtt-title">${escapeXmlText(label)}</div>
          <div class="wtt-row"><span>Valor</span><b>${escapeXmlText(valueText)}</b></div>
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

    wedgeGroup.appendChild(svgEl('path', { class:'wedge-track', d: sectorPath(R_HOLE, R_MAX, angles.a1, angles.a2), fill:'#141A28' }));
    wedgeGroup.appendChild(svgEl('path', { class:'wedge-fill', d: sectorPath(R_HOLE, outerR, angles.a1, angles.a2), fill:color, opacity:0.88 }));

    const origin = percentileBadge(badges, labelBoxes[index].mid, outerR, pct, angles.a2-angles.a1);
    if(origin) badgeBoxes.push(origin);
    drawStatLabel(wedgeGroup, labelBoxes[index], origin);
    svg.appendChild(wedgeGroup);
  });

  const medianR = (R_HOLE + R_MAX) / 2;
  const reference = svgEl('g', {'pointer-events':'none'});
  reference.appendChild(svgEl('circle', {cx:CX, cy:CY, r:medianR, fill:'none',
    stroke:'#E0E4EC', opacity:.8, 'stroke-width':1.3, 'stroke-dasharray':'3 5'}));
  const placement = medianLabelPlacement(medianR, badgeBoxes, labelContext);
  if(placement) appendArcLabel(reference, defs, placement.label, medianR, placement.a1, placement.a2, {
    fill:'#EDF1F8', 'font-size':10, 'font-weight':700,
    stroke:'#151C2C', 'stroke-width':3, 'stroke-linejoin':'round', 'paint-order':'stroke fill'
  });

  catSpans.forEach(({cat, a1, a2}, idx) => {
    const color = cat.color || PALETTE[idx % PALETTE.length];
    const d = sectorPath(R_RING_IN, R_RING_OUT, a1, a2);
    svg.appendChild(svgEl('path', {d, fill:'#111726'}));
    svg.appendChild(svgEl('path', {d, fill:color, opacity:.22}));
    svg.appendChild(svgEl('path', {d:sectorPath(R_RING_OUT-2.2, R_RING_OUT, a1, a2), fill:color}));
    appendArcLabel(categoryLabels, defs, cat.name.toUpperCase(), R_CATLABEL, a1, a2, {
      fill:'#FFFFFF', 'font-size':11.5, 'font-weight':700
    });
  });

  svg.appendChild(reference);
  svg.appendChild(badges);
  svg.appendChild(categoryLabels);

  // Círculo central: sólo el escudo cargado por el usuario. Si no hay uno,
  // permanece deliberadamente limpio.
  svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r:R_HOLE, fill:'#171D2B', stroke:'#CDA653', 'stroke-width':1.5 }));
  const sameClub = state.teamCol && player[state.teamCol] && player[state.teamCol] === state.selectedRow?.[state.teamCol];
  const crest = (!playerRow || sameClub) && state.meta.crestDataUri;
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
    el('span', {text:label, style:'font-size:12px;color:var(--ink-dim);'})
  ]);
}

function renderMain(){
  const main = document.getElementById('main');
  main.style.setProperty('--font-display', RADAR_NAME);
  main.style.setProperty('--font-body', RADAR_BODY);
  main.style.fontFamily = RADAR_BODY;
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
    frag.appendChild(categoryKey());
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

  const card = el('div', {id:'wheel-wrap', style:`font-family:${RADAR_BODY};font-variant-numeric:tabular-nums;--font-display:${RADAR_NAME};--font-mono:${RADAR_BODY};`});

  // header — misma estructura que el PNG exportado: nombre + bandera arriba,
  // club · posición (rol) debajo, y la competencia/temporada como tercera
  // línea secundaria más chica.
  const headerRow = el('div', {style:'display:grid;grid-template-columns:minmax(0,1fr);padding:2px 4px 12px;'});
  const {clubRoleLine, percentileLine, playerFacts, minutesText, minutesBadge, minutesRank} = radarHeader();
  const titleBlock = el('div', {style:'grid-area:1/1;min-width:0;text-align:center;margin-inline:17%;overflow-wrap:anywhere;'}, [
    el('h2', {text: formatPlayerTitle(), style:'margin:0;text-align:center;font-family:var(--font-display);font-size:32px;font-weight:700;line-height:1.08;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--gold);letter-spacing:0;'}),
    clubRoleLine ? el('div', {text: clubRoleLine, style:'color:var(--ink);font-size:16px;margin-top:6px;font-weight:700;letter-spacing:.1px;'}) : null,
    percentileLine ? el('div', {text: percentileLine, style:'color:var(--ink-faint);font-size:12px;margin-top:3px;font-weight:500;'}) : null,
    (playerFacts || minutesText) ? el('div', {style:'color:var(--ink-dim);font-size:12px;margin-top:7px;'}, [
      el('span',{text:playerFacts+(playerFacts && minutesText ? ' · ' : '')}),
      minutesText ? minutesLabel({minutesText, minutesBadge, minutesRank}) : null,
    ]) : null,
  ]);
  const countryName = resolveCountryName();
  const fifaCode = countryToFifaCode(countryName);
  const flagBlock = fifaCode
    ? el('img', { src: flagCdnUrl(fifaCode), alt: countryName, title: countryName, loading:'eager', referrerpolicy:'no-referrer',
        style:'height:30px;width:auto;border-radius:4px;box-shadow:0 0 0 1px rgba(255,255,255,.1);flex-shrink:0;margin-top:3px;',
        onerror:(e)=>{ e.target.replaceWith(el('div', {text: countryName || '', style:'font-size:12px;color:var(--ink-faint);'})); } })
    : (countryName ? el('div', {text: countryName, style:'font-size:12px;color:var(--ink-faint);margin-top:4px;flex-shrink:0;'}) : el('div', {}));
  headerRow.appendChild(titleBlock);
  const portrait = currentPhoto();
  if(portrait) headerRow.appendChild(el('div', {
    style:'grid-area:1/1;position:relative;justify-self:start;width:16%;min-height:0;'
  }, [el('img',{src:portrait,alt:formatPlayerTitle(),
    style:'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:center bottom;'})]));
  headerRow.appendChild(el('div', {style:'grid-area:1/1;justify-self:end;align-self:start;max-width:min(18%,66px);overflow:hidden;text-overflow:ellipsis;'}, [flagBlock]));
  card.appendChild(headerRow);
  card.appendChild(categoryKey(true));
  const shortlistAction = el('div', {class:'no-print', style:'display:flex;justify-content:flex-end;margin:-4px 4px 8px;'}, [
    el('button', {class:'btn btn-sm', text: isShortlisted(state.selectedRow) ? '★ En seguimiento · Quitar' : '☆ Añadir a seguimiento', title:isShortlisted(state.selectedRow) ? 'Quitar de seguimiento' : 'Añadir a seguimiento', onclick:()=>{
      const existing = getShortlistItem(state.selectedRow);
      if(existing) removeShortlistItem(existing.key);
      else upsertShortlist(state.selectedRow, { profile: shortlistPresetLabel() });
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
  const groupInfo = ['Fuente: Wyscout', state.meta.extractionDate, MEDIAN_NOTE].filter(Boolean).join(' · ');
  const footer = el('div', {style:'padding:10px 4px 2px;border-top:1px solid var(--border);margin-top:4px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;'});
  const footerLeft = el('div', {}, [
    el('div', {text: groupInfo, style:'color:var(--ink-dim);font-size:10.5px;font-weight:500;'}),
  ]);
  const legend = el('div', {style:'display:grid;grid-template-columns:repeat(2, auto);gap:5px 16px;'}, [
    ...RADAR_LEGEND.map(([color,label]) => legendItem(color,label)),
  ]);
  footer.appendChild(footerLeft);
  footer.appendChild(legend);
  footer.appendChild(el('div', {text:radarCredit(), style:'flex-basis:100%;color:var(--ink-dim);font-size:12px;line-height:1.5;'}));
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
  const story = format === '9:16', square = format === '1:1';
  const svgClone = renderWheelSVG(null,state.selectedRow,false,story ? 1.27 : square ? 1.12 : 1.16);
  // Medir las etiquetas con las fuentes del documento antes de rasterizar.
  if(document.body){
    svgClone.style.cssText='position:fixed;left:-10000px;top:0;width:790px;height:790px;visibility:hidden';
    document.body.appendChild(svgClone);
    try { fitLabelsToArcs(svgClone); } finally { svgClone.remove(); }
    svgClone.removeAttribute('style');
  }
  const fontStyle = svgEl('style');
  fontStyle.textContent = RADAR_FONT_CSS;
  svgClone.appendChild(fontStyle);
  const wheelOuter = serializer.serializeToString(svgClone);

  const titleText = formatPlayerTitle();
  const portrait = currentPhoto();
  const {clubRoleLine, percentileLine, playerFacts, minutesText, minutesBadge, minutesRank} = radarHeader();
  const extractionDate = (state.meta.extractionDate || '').trim();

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

  const W = 1080, H = story ? 1920 : square ? 1080 : 1350;
  const margin = story ? 44 : square ? 23 : 30;
  const usable = W - 2*margin;
  const text = (label,x,y,font,weight,size,maxWidth,color,anchor='start') => {
    const fitted = fitFontSize(label,maxWidth,font,weight,size,Math.min(size,14));
    const squeeze = textWidth(label,`${weight} ${fitted}px ${font}`) > maxWidth
      ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"` : '';
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${font}" font-size="${fitted}" font-weight="${weight}" fill="${color}"${squeeze}>${escapeXml(label)}</text>`;
  };
  const flagH = story ? 58 : square ? 30 : 40;
  const flagW = flagDataUri ? flagH*flagAspect : 0;
  const nameY = story ? 115 : square ? 46 : 61;
  const headerWidth = W-2*Math.max(W*.18,margin+flagW+16);
  let headerMarkup = text(titleText,W/2,nameY,RADAR_NAME,700,story ? 88 : square ? 48 : 60,
    headerWidth,'#CDA653','middle');
  if(flagDataUri) headerMarkup += `<image href="${flagDataUri}" x="${W-margin-flagW}" y="${nameY-flagH*.9}" width="${flagW}" height="${flagH}" preserveAspectRatio="xMidYMid meet"/>`;
  let y = nameY;
  const headerLines = [
    [clubRoleLine,story ? 37 : square ? 24 : 30,700,'#E0E4EC'],
    [percentileLine,story ? 28 : square ? 18 : 22,400,'#A6B0C1'],

  ];
  for(const [label,size,weight,color] of headerLines){
    if(!label) continue;
    y += size + (story ? 12 : square ? 3 : 5);
    headerMarkup += text(label,W/2,y,RADAR_BODY,weight,size,headerWidth,color,'middle');
  }
  if(playerFacts || minutesText){
    const size = story ? 28 : square ? 19 : 22;
    const prefix = playerFacts+(playerFacts && minutesText ? ' · ' : '');
    const pieces = [[prefix,400,size],[minutesText,700,size],[minutesBadge,700,size*.88],[minutesRank,400,size*.9]];
    const widths = pieces.map(([label,weight,fs]) => textWidth(label,`${weight} ${fs}px ${RADAR_BODY}`));
    const pad = minutesBadge ? size*.25 : 0;
    const width = widths.reduce((sum,w)=>sum+w,0)+pad*4;
    y += size + (story ? 12 : square ? 3 : 5);
    const scale = Math.min(1,headerWidth/Math.max(1,width));
    headerMarkup += `<g transform="translate(${W/2} ${y}) scale(${scale})">`;
    let x = -width/2;
    pieces.forEach(([label,weight,fs],i)=>{
      if(!label) return;
      if(i===2){
        x+=pad;
        headerMarkup += `<rect x="${x}" y="${-fs*.95}" width="${widths[i]+2*pad}" height="${fs*1.23}" rx="4" fill="#101724" stroke="#707885"/>`;
        x+=pad;
      }
      headerMarkup += text(label,x,0,RADAR_BODY,weight,fs,widths[i]+1,['#C0CAD8','#E0E4EC','#FFFFFF','#AFB9C9'][i]);
      x+=widths[i]+(i===2 ? 2*pad : 0);
    });
    headerMarkup+='</g>';
  }
  const keySize = story ? 26 : square ? 17 : 20;
  y += keySize + (story ? 30 : 8);
  const categories = radarCategories();
  const keyGap = story ? 32 : 22;
  let row = [], rowWidth = 0;
  function drawCategoryRow(){
    let x = (W-rowWidth)/2;
    for(const {cat,width} of row){
      headerMarkup += `<circle cx="${x+6}" cy="${y-keySize*.32}" r="5" fill="${escapeXml(cat.color)}"/>`;
      headerMarkup += text(cat.name,x+20,y,RADAR_BODY,700,keySize,width-18,'#D4DBE6');
      x += width+keyGap;
    }
  }
  for(const cat of categories){
    const width = Math.min(headerWidth,22+textWidth(cat.name,`700 ${keySize}px ${RADAR_BODY}`));
    if(row.length && ((story && categories.length<=4) || rowWidth+keyGap+width>headerWidth)){
      drawCategoryRow();
      row=[]; rowWidth=0;
      y+=keySize+(story ? 13 : 9);
    }
    rowWidth += (row.length ? keyGap : 0)+width;
    row.push({cat,width});
  }
  drawCategoryRow();
  const headerEnd = y+(story ? 28 : 12);
  if(portrait){
    const top = story ? 32 : 6;
    const width = Math.floor((W-headerWidth)/2-margin-8);
    const height = Math.min(headerEnd-top-2,story ? 265 : square ? 150 : 190);
    headerMarkup += `<image href="${escapeXml(portrait)}" x="${margin}" y="${story ? top : headerEnd-height-2}" width="${width}" height="${height}" preserveAspectRatio="${story ? "xMidYMin" : "xMidYMax"} meet"/>`;
  }
  headerMarkup += `<path d="M ${margin} ${headerEnd} H ${W-margin}" stroke="#CDA653" stroke-opacity=".55"/>`;

  const creditY = H-(story ? 72 : 19);
  const creditSize = story ? 24 : square ? 16 : 19;
  const footSize = story ? 28 : square ? 17 : 20;
  const step = story ? 44 : square ? 23 : 28;
  const details = ['Fuente: Wyscout',MEDIAN_NOTE];
  if(extractionDate) details.push('Extracción: '+extractionDate);
  const footBottom = creditY-creditSize-(story ? 34 : 12);
  const detailsTop = footBottom-(details.length-1)*step-footSize;
  const footerTop = detailsTop-(story ? 155 : 0);
  let footerMarkup = text(radarCredit(),margin,creditY,RADAR_BODY,400,creditSize,usable,'#BCC5D3');
  const legendWidth = story ? 360 : 252;
  details.forEach((line,i) => {
    footerMarkup += text(line,margin,detailsTop+footSize+i*step,RADAR_BODY,i===0 ? 700 : 400,
      footSize,story ? usable : usable-legendWidth-24,i===0 ? '#DBE1EB' : '#B6C0D0');
  });
  if(story){
    footerMarkup += text('Percentiles dentro del grupo',margin,footerTop+30,RADAR_BODY,700,30,usable,'#E0E4EC');
    RADAR_LEGEND.forEach(([color,label],i) => {
      const cell = usable/4, x=margin+i*cell;
      footerMarkup += `<rect x="${x}" y="${footerTop+56}" width="${cell-16}" height="6" rx="3" fill="${color}"/>`;
      footerMarkup += text(label,x,footerTop+102,RADAR_BODY,700,30,cell-16,'#D4DBE6');
    });
  }else RADAR_LEGEND.forEach(([color,label],i) => {
    const x=W-margin-legendWidth+(i%2)*legendWidth/2, cy=footerTop+footSize+Math.floor(i/2)*step;
    const side=story ? 18 : 13;
    footerMarkup += `<rect x="${x}" y="${cy-side}" width="${side}" height="${side}" rx="3" fill="${color}"/>`;
    footerMarkup += text(label,x+side+8,cy,RADAR_BODY,700,footSize,legendWidth/2-side-12,'#D4DBE6');
  });

  // La caja se calcula sobre los rótulos y el anillo, sin el margen del SVG interactivo.
  const halfW=Number(svgClone.dataset.halfWidth), halfH=Number(svgClone.dataset.halfHeight);
  const gap = story ? 24 : 7;
  const chartTop = headerEnd+gap, chartBottom = footerTop-gap;
  const scale = Math.min((W-2*(story ? 16 : 12))/(2*halfW),(chartBottom-chartTop)/(2*halfH));
  const cx = W/2, cy = (chartTop+chartBottom)/2;
  const wheelGroup = wheelOuter.replace(/^<svg[^>]*>/i,
    `<g transform="translate(${cx} ${cy}) scale(${scale}) translate(${-CX} ${-CY})">`).replace(/<\/svg>$/i,'</g>');

  const wrapper = `
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
      <rect x="0" y="0" width="${W}" height="${H}" fill="#0D101A"/>
      ${headerMarkup}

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
  const src = currentPhoto();
  const meta = {...state.meta, portrait:src ? {key:shortlistKey(state.selectedRow),src} : undefined};
  const cfg = {
    playerCol: state.playerCol, teamCol: state.teamCol, posCol: state.posCol, minutesCol: state.minutesCol, ageCol: state.ageCol, heightCol:state.heightCol, footCol: state.footCol,
    filters: state.filters, categories: state.categories, meta, presetUI:state.presetUI, profile:state.profile
  };
  downloadJSON(cfg, 'config_rueda.json');
}
function exportPreset(){
  const name = customPresetName();
  if(!name){ alert('Escribí el nombre del preset antes de exportarlo.'); return; }
  if(!state.categories.some(c=>c.metrics.some(m=>m.col))){
    alert('Agregá al menos una métrica al preset.'); return;
  }
  const slug = name.replace(/[^\p{L}\p{N}_-]+/gu, '_');
  downloadJSON({type:'radar-preset', version:1, name,
    categories:state.categories, profile:state.profile}, 'preset_' + slug + '.json');
}
function downloadJSON(cfg, filename){
  const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
function loadPresetFile(cfg){
  if(cfg.version !== 1 || typeof cfg.name !== 'string' || !cfg.name.trim() ||
    !Array.isArray(cfg.categories) || !cfg.categories.every(c=>c && typeof c.name==='string' &&
    Array.isArray(c.metrics) && c.metrics.every(m=>m && typeof m.col==='string' &&
    (m.label == null || typeof m.label==='string'))) ||
    !cfg.categories.some(c=>c.metrics.some(m=>m.col))) throw new Error('Preset inválido');
  if(state.categories.some(c=>c.metrics.length) && !confirm('¿Reemplazar las categorías y métricas actuales por las del archivo?')) return;
  state.presetUI = {position:customPreset.position, role:customPreset.role,
    includePhysical:false, customName:cfg.name.trim().slice(0,60)};
  state.categories = cfg.categories;
  state.profile = {weights:cfg.profile?.weights || {}, lastCategorySignature:cfg.profile?.lastCategorySignature ?? null};
  state.activeRanking = state.profileExpanded = null;
  remapSavedColumns();
  refreshAll();
  const missing = state.categories.flatMap(c=>c.metrics).filter(m=>m.col && !state.headers.includes(m.col));
  if(missing.length) alert('Revisá las métricas que faltan en esta tabla: ' + missing.map(m=>m.col).join(', '));
}
function importConfig(file, presetOnly=false){
  const reader = new FileReader();
  reader.onload = (e) => {
    try{
      const cfg = JSON.parse(e.target.result);
      if(cfg?.type === 'radar-preset'){ loadPresetFile(cfg); return; }
      if(presetOnly){ alert('Elegí un JSON creado con Exportar preset.'); return; }
      // validación mínima
      if(cfg && typeof cfg === 'object'){
        Object.assign(state, {
          playerCol: cfg.playerCol, teamCol: cfg.teamCol, posCol: cfg.posCol, minutesCol: cfg.minutesCol, ageCol: cfg.ageCol || state.ageCol, heightCol:cfg.heightCol || state.heightCol, footCol:cfg.footCol || state.footCol,
          filters: cfg.filters || [], categories: cfg.categories || [], meta: cfg.meta || state.meta,
          presetUI: cfg.presetUI || {position:'',role:'',includePhysical:false}, profile: cfg.profile || state.profile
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

const RADAR_NAME = "'Barlow Condensed', sans-serif";
const RADAR_BODY = "'IBM Plex Sans', sans-serif";

/* ---- boot ---- */
export function refreshAll(){
  renderSidebar();
  refreshCount();
  renderMain();
}

document.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = RADAR_FONT_CSS;
  document.head.appendChild(style);
  refreshAll();
  Promise.all([
    document.fonts.load('700 32px "Barlow Condensed"'),
    document.fonts.load('400 14px "IBM Plex Sans"'),
    document.fonts.load('700 14px "IBM Plex Sans"'),
  ]).then(() => document.querySelectorAll('svg[id^="wheel-svg"]').forEach(fitLabelsToArcs));
});

// Se exporta para que compare.js (pestaña de comparación) pueda reusar
// estas piezas en vez de reimplementarlas.
export {
  state, el, opt, sortedRowsForPicker, playerLabel, titleForRow, resolveCountryName,
  groupRows, comparisonContextLabel, numVal, computePercentile, fmtVal, renderWheelSVG, renderMain, ordinal, bucketColor,
  applyPreset, shortlistKey, loadShortlist, currentShortlistInfo, renameCurrentShortlist, isShortlisted, getShortlistItem, upsertShortlist, updateShortlistItem, removeShortlistItem,
  selectPlayerForWheel,
};

/* Fuentes distribuidas con el radar. Licencias y atribuciones.
Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.

Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"

This Font Software is licensed under the SIL Open Font License, Version 1.1.

This license is copied below, and is also available with a FAQ at: http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
*/
const RADAR_FONT_CSS = `@font-face{font-family:'Barlow Condensed';font-style:normal;font-weight:700;src:url(data:font/woff;base64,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) format('woff');}
@font-face{font-family:'IBM Plex Sans';font-style:normal;font-weight:400;src:url(data:font/woff;base64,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) format('woff');}
@font-face{font-family:'IBM Plex Sans';font-style:normal;font-weight:700;src:url(data:font/woff;base64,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) format('woff');}`;
