import { bucketColor } from './colors.js';
import { el } from './dom.js';
import { state } from './state.js';
import { computeDistribution, computeRanking, fmtVal, ordinal } from './statistics.js';
import { renderMain } from './views.js';

/* ---- Ranking: click en una métrica de la rueda muestra dónde queda el jugador en el grupo ---- */

export function openRankingPanel(cat, m){
  state.activeRanking = { catName: cat.name, label: m.label || m.col, col: m.col, invert: !!m.invert };
  renderMain();
}

export function renderRankingPanel(){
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
