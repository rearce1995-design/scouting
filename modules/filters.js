import { metricNumber } from './numbers.js';
import { state } from './state.js';

/* ---------------------------- Grupo de comparación ---------------------- */

export const OPS = {
  '=': (a,b)=> String(a).toLowerCase().trim() === String(b).toLowerCase().trim(),
  '!=': (a,b)=> String(a).toLowerCase().trim() !== String(b).toLowerCase().trim(),
  'contiene': (a,b)=> String(a).toLowerCase().includes(String(b).toLowerCase()),
  '>': (a,b)=> metricNumber(a) > metricNumber(b),
  '>=': (a,b)=> metricNumber(a) >= metricNumber(b),
  '<': (a,b)=> metricNumber(a) < metricNumber(b),
  '<=': (a,b)=> metricNumber(a) <= metricNumber(b),
};

export function groupRows(){
  return state.rows.filter(r => state.filters.every(f => {
    // Un filtro recién agregado aún no debe excluir a nadie hasta que tenga
    // columna y valor. Evita que un campo vacío convierta el grupo en cero.
    if(!f.col || String(f.val ?? '').trim() === '') return true;
    const fn = OPS[f.op] || OPS['='];
    try{ return fn(r[f.col], f.val); }catch(e){ return true; }
  }));
}

export function clearSelectedPlayer(){
  state.selectedRow = null;
  state.meta.displayName = '';
  state.meta.age = '';
  state.meta.selectedNationality = '';
}

export function selectedPlayerIsInGroup(){
  return !state.selectedRow || groupRows().includes(state.selectedRow);
}

export function comparisonContextLabel(group = groupRows()){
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

export function syncFilteredSelection(){
  const group = groupRows();
  for(const side of ['rowA','rowB']){
    if(state.compare[side] && !group.includes(state.compare[side])) state.compare[side] = null;
  }
  if(state.profileExpanded && !group.includes(state.profileExpanded)) state.profileExpanded = null;
  // Los filtros no sólo definen el percentil: también definen quién puede
  // elegirse para graficar. Si el usuario cambia el filtro y el jugador que
  // estaba abierto queda afuera, quitamos esa selección para no mezclar
  // "jugador fuera del universo" con percentiles del universo filtrado.
  if(state.selectedRow && !group.includes(state.selectedRow)){
    state.activeRanking = null;
    clearSelectedPlayer();
  }
}
