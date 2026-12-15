import { renderCompareView, renderModeTabs } from '../compare.js';
import { countryToFifaCode, flagCdnUrl } from '../flags.js';
import { exportConfig, importConfig, shortlistPresetLabel } from './configuration.js';
import { el, fitLabelsToArcs, opt } from './dom.js';
import { exportPNG } from './export.js';
import { RADAR_BODY, RADAR_NAME } from './fonts.js';
import { MEDIAN_NOTE, RADAR_LEGEND, categoryKey, legendItem, minutesLabel, radarCredit, radarHeader } from './header.js';
import { currentPhoto } from './media.js';
import { formatPlayerTitle, resolveCountryName } from './players.js';
import { renderWheelSVG } from './radar.js';
import { renderRankingPanel } from './ranking.js';
import { getShortlistItem, isShortlisted, removeShortlistItem, upsertShortlist } from './shortlist-store.js';
import { state } from './state.js';
import { renderMain } from './views.js';
import { renderProfileView } from '../profile.js';
import { renderShortlistView } from '../shortlist.js';

/* ========================================================================
   Panel principal: header, wheel, footer, export
   ======================================================================== */

export function drawMain(){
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
