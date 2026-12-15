import { groupRows } from './filters.js';
import { metricNumber, numVal } from './numbers.js';
import { state } from './state.js';

/* ---------------------------- Percentiles ------------------------------- */

// ordinal corregido y robusto
export function ordinal(n){
  return (typeof n === 'number' && isFinite(n)) ? `P${Math.round(n)}` : '—';
}

/* Posición exacta del jugador dentro del grupo para una métrica (mismo
   criterio de orden que la lista del panel de ranking) — se usa tanto para
   el tooltip de la rueda como para el resumen del panel, así los números
   nunca se desincronizan entre uno y otro. */
export function findGroupRank(group, playerRow, col, invert){
  if(!playerRow) return null;
  const items = group
    .map(r => ({ ref:r, val: numVal(r, col) }))
    .filter(x => x.val !== null)
    .sort((a,b) => invert ? a.val - b.val : b.val - a.val);
  const idx = items.findIndex(x => x.ref === playerRow);
  if(idx < 0) return null;
  return { rank: idx + 1, total: items.length };
}

export function computePercentile(group, col, playerValue, invert){
  const vals = group.map(r => numVal(r, col)).filter(v => v !== null);
  const n = vals.length;
  if(n === 0 || playerValue === null) return { pct: null, n: 0 };
  let less = 0, equal = 0;
  for(const v of vals){
    if(v < playerValue) less++;
    else if(v === playerValue) equal++;
  }
  return percentileFromCounts(less, equal, n, invert);
}

function percentileFromCounts(less, equal, n, invert){
  let raw = ((less + 0.5*equal) / n) * 100;
  if(invert) raw = 100 - raw;
  return { pct: Math.round(raw), n };
}

// Índice local de una sola clasificación. Se descarta al cambiar filtros o datos.
// La frecuencia de cada valor mantiene el criterio de empate de computePercentile.
export function createPercentileLookup(group){
  const columns = new Map();
  return (col, value, invert) => {
    if(value === null) return null;
    if(!columns.has(col)){
      const counts = new Map();
      let total = 0;
      for(const row of group){
        const v = numVal(row,col);
        if(v === null) continue;
        counts.set(v,(counts.get(v) || 0) + 1);
        total++;
      }
      let less = 0;
      const ranks = new Map();
      for(const v of [...counts.keys()].sort((a,b)=>a-b)){
        const equal = counts.get(v);
        ranks.set(v,{less,equal});
        less += equal;
      }
      columns.set(col,{ranks,total});
    }
    const {ranks,total} = columns.get(col);
    const match = ranks.get(value);
    return match ? percentileFromCounts(match.less,match.equal,total,invert).pct
                 : computePercentile(group,col,value,invert).pct;
  };
}

export function fmtVal(v){
  if(v === null || v === undefined) return '—';
  const n = metricNumber(v);
  if(!isFinite(n)) return String(v);
  return (Math.round(n*100)/100).toString();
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

export function computeRanking(){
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
export function computeDistribution(rows){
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
