import { CATEGORY_SWATCHES, PALETTE } from './colors.js';
import { customPreset, customPresetName, exportPreset, importConfig, isCustomPreset } from './configuration.js';
import { debounce, el, opt, stepShell } from './dom.js';
import { state, uid } from './state.js';
import { renderMain, renderSidebar } from './views.js';
import { findColumnByAliases, normalizeColumnName } from './workbook.js';
import { PRESETS } from '../presets.js';

/* ---- Paso 3: categorías y métricas (el corazón de la herramienta) ---- */

export function applyPreset(preset, includePhysical){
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

export function categoryColorPicker(cat, ci){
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

export function buildStep3(){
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
