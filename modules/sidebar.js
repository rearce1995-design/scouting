import { countryToFifaCode, flagCdnUrl, normalizeCountryName } from '../flags.js';
import { buildStep3 } from './categories.js';
import { el, opt, stepShell } from './dom.js';
import { OPS, clearSelectedPlayer, groupRows, selectedPlayerIsInGroup } from './filters.js';
import { playerPhotoControl } from './media.js';
import { getNationalityCandidates, playerLabel, sortedRowsForPicker } from './players.js';
import { activateShortlistForFile } from './shortlist-store.js';
import { state } from './state.js';
import { refreshAll, renderMain, renderSidebar } from './views.js';
import { ingestRows, parseWorkbookFile } from './workbook.js';

export function drawSidebar(){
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

export function generateWheel(){
  if(!state.selectedRow){ alert('Elegí un jugador primero.'); return; }
  if(!selectedPlayerIsInGroup()){
    state.activeRanking = null;
    clearSelectedPlayer();
    refreshAll();
    alert('El jugador seleccionado no cumple los filtros actuales. Elegí uno del grupo de comparación.');
    return;
  }
  const hasMetrics = state.categories.some(c => c.metrics.some(m=>m.col));
  if(!hasMetrics){ alert('Agregá al menos una métrica en el paso 3.'); return; }
  renderMain();
}
