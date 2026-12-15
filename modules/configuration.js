import { currentPhoto } from './media.js';
import { shortlistKey } from './shortlist-store.js';
import { state } from './state.js';
import { refreshAll } from './views.js';
import { remapSavedColumns } from './workbook.js';
import { PRESETS } from '../presets.js';

export const customPreset = PRESETS.find(p => p.custom);
export function isCustomPreset(){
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

/* ---- Guardar / cargar configuración (categorías, métricas, filtros, meta) ---- */
export function exportConfig(){
  const src = currentPhoto();
  const meta = {...state.meta, portrait:src ? {key:shortlistKey(state.selectedRow),src} : undefined};
  const cfg = {
    playerCol: state.playerCol, teamCol: state.teamCol, posCol: state.posCol, minutesCol: state.minutesCol, ageCol: state.ageCol, heightCol:state.heightCol, footCol: state.footCol,
    filters: state.filters, categories: state.categories, meta, presetUI:state.presetUI, profile:state.profile
  };
  downloadJSON(cfg, 'config_rueda.json');
}
export function exportPreset(){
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
export function importConfig(file, presetOnly=false){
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
