import { BUCKET, PALETTE } from './colors.js';
import { customPresetName, isCustomPreset } from './configuration.js';
import { el } from './dom.js';
import { comparisonContextLabel, groupRows } from './filters.js';
import { state } from './state.js';
import { minutesSummary } from './statistics.js';

export function radarCredit(now = new Date()){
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

export function radarMetric(m, value){
  const original = m.label || m.col;
  const name = Object.hasOwn(RADAR_LABELS, original) ? RADAR_LABELS[original] : original;
  const percent = /%/.test(m.col + original);
  const per90 = /(?:\/\s*90\b|\bper 90\b|\ben los 90\b)/i;
  const label = !percent && per90.test(m.col) && !per90.test(name) ? name + ' /90' : name;
  const formatted = value === null ? '—' : value.toLocaleString('es-AR', {maximumFractionDigits:2});
  return { label, valueText: value !== null && percent ? formatted + ' %' : formatted };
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

export const MEDIAN_NOTE = 'P50 · Mediana de los jugadores con dato en cada métrica';

export const RADAR_LEGEND = [
  [BUCKET.below, 'P0–P33'], [BUCKET.avg, 'P34–P64'],
  [BUCKET.above, 'P65–P89'], [BUCKET.elite, 'P90–P100'],
];

export function radarCategories(){
  return state.categories.filter(cat => cat.metrics.some(m => m.col)).map((cat,i) => ({
    name:cat.name, color:cat.color || PALETTE[i % PALETTE.length]
  }));
}

export function categoryKey(centered=false){
  return el('div', {style:`display:flex;flex-wrap:wrap;gap:6px 16px;padding:4px 4px 12px;${centered ? 'justify-content:center;margin-inline:17%;' : ''}`},
    radarCategories().map(cat => legendItem(cat.color,cat.name)));
}

export function legendItem(color, label){
  return el('div', {style:'display:flex;align-items:center;gap:6px;'}, [
    el('div', {style:`width:10px;height:10px;border-radius:3px;background:${color};flex-shrink:0;`}),
    el('span', {text:label, style:'font-size:12px;color:var(--ink-dim);'})
  ]);
}
