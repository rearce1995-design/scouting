import { normalizeCountryName } from '../flags.js';
import { groupRows } from './filters.js';
import { state } from './state.js';
import { refreshAll } from './views.js';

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
export function getNationalityCandidates(row){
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
export function resolveCountryName(row){
  const isSingleMode = row === undefined;
  row = isSingleMode ? state.selectedRow : row;
  if(row){
    if(isSingleMode && state.meta.selectedNationality) return state.meta.selectedNationality;
    const candidates = getNationalityCandidates(row);
    if(candidates.length) return candidates[0];
  }
  return isSingleMode ? String(state.meta.flag || '').trim() : '';
}

export function selectPlayerForWheel(row){
  state.selectedRow = row;
  state.meta.selectedNationality = '';
  state.meta.displayName = state.playerCol ? String(row[state.playerCol] || '') : '';
  if(state.teamCol) state.meta.club = String(row[state.teamCol] || '');
  state.meta.age = state.ageCol ? String(row[state.ageCol] ?? '').trim() : '';
  state.viewMode = 'single';
  state.activeRanking = null;
  refreshAll();
}

export function formatPlayerTitle(){
  const name = String(state.meta.displayName || '').trim();
  if(!name) return '—';
  return name.toUpperCase();
}

/* Igual que formatPlayerTitle() pero para un jugador cualquiera del modo
   Comparación — lee directo de las columnas de la fila en vez de los
   campos editables del paso 4 (esos son solo para el jugador único del
   modo individual). */
export function titleForRow(row){
  if(!row || !state.playerCol) return '—';
  const name = String(row[state.playerCol] || '').trim();
  const age = state.ageCol ? String(row[state.ageCol] ?? '').trim() : '';
  if(!name) return '—';
  return `${name.toUpperCase()}${age ? ` (${age})` : ''}`;
}

/* ---- Nombre de jugador: parseo "Apellido, Inicial." y orden para el listado ---- */
function parsePlayerName(full){
  const parts = String(full||'').trim().split(/\s+/).filter(Boolean);
  if(!parts.length) return { apellido:'', inicial:'' };
  const apellido = parts[parts.length-1];
  const inicial = parts[0].charAt(0).toUpperCase();
  return { apellido, inicial };
}
export function playerLabel(row){
  const { apellido, inicial } = parsePlayerName(row[state.playerCol]);
  const club = state.teamCol ? String(row[state.teamCol]||'').trim() : '';
  return `${apellido}, ${inicial}.${club ? ' - ' + club : ''}`;
}
export function sortedRowsForPicker(){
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
