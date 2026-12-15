import { metricNumber } from './numbers.js';
import { state } from './state.js';
import { A, PHYS } from '../presets.js';

// Wyscout cambia los encabezados al cambiar el idioma de descarga. Se
// normalizan tildes, espacios y signos para que una configuración guardada
// con una exportación en inglés pueda reutilizarse con su equivalente español.
export function normalizeColumnName(value){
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

export function remapSavedColumns(){
  const remap = (value, numeric = false) => resolveColumnFromHeaders(state.headers, value, numeric) || value;
  ['playerCol', 'teamCol', 'posCol', 'minutesCol', 'footCol', 'ageCol', 'heightCol', 'birthCol', 'passportCol', 'nationCol'].forEach(key => {
    if(state[key]) state[key] = remap(state[key]);
  });
  state.filters.forEach(filter => { if(filter.col) filter.col = remap(filter.col); });
  state.categories.forEach(category => category.metrics.forEach(metric => {
    if(metric.col) metric.col = remap(metric.col, true);
  }));
}

/* ---------------------------- Parsing de archivos ---------------------- */

// Usa Web Worker (xlsx-worker.js). Si no se puede, hace fallback al parse en hilo principal.
// NOTA: no transferimos el ArrayBuffer (evita que se "detache" y no esté disponible en el main en caso de fallback).
export function parseWorkbookFile(file){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.onload = async (e) => {
      const arrayBuffer = e.target.result;
      // Prefer worker si disponible
      if(window.Worker){
        try{
          const worker = new Worker(new URL('../xlsx-worker.js', import.meta.url));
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

export async function ingestRows(json){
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
      const isNum = Number.isFinite(metricNumber(v));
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

export function findColumnByAliases(aliases){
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
