import { PALETTE, bucketColor } from './colors.js';
import { escapeXmlText, positionTooltip, svgEl } from './dom.js';
import { groupRows } from './filters.js';
import { RADAR_BODY } from './fonts.js';
import { CX, CY, R_CATLABEL, R_HOLE, R_MAX, R_RING_IN, R_RING_OUT, arcPathDir, buildMetricLayout, deg2rad, normAngle, polar, sectorPath } from './geometry.js';
import { radarMetric } from './header.js';
import { numVal } from './numbers.js';
import { openRankingPanel } from './ranking.js';
import { state, uid } from './state.js';
import { computePercentile, findGroupRank, ordinal } from './statistics.js';

function appendArcLabel(parent, defs, label, radius, a1, a2, attrs){
  const lowerHalf = normAngle((a1 + a2) / 2) < 180;
  const baselineOffset = Number(attrs['font-size']) * .33;
  const r = radius + (lowerHalf ? baselineOffset : -baselineOffset);
  const id = uid('arc');
  const d = lowerHalf ? arcPathDir(r, a2, a1, 0) : arcPathDir(r, a1, a2, 1);
  defs.appendChild(svgEl('path', {id, d}));
  const text = svgEl('text', {'font-family':RADAR_BODY, 'text-anchor':'middle',
    'data-maxw':r * deg2rad(a2-a1) * .88, ...attrs});
  const path = svgEl('textPath', {href:'#'+id, startOffset:'50%'});
  path.textContent = label;
  text.appendChild(path);
  parent.appendChild(text);
}

// Cada rótulo se ubica a partir de su texto medido y del borde circular.
function statLabelBoxes(flat, player, ctx, typeScale){
  const rim = R_RING_OUT;
  const boxes = flat.map(({angles,m}) => {
    const mid = (angles.a1 + angles.a2) / 2;
    const point = polar(rim, mid);
    const dx = point.x-CX, dy = point.y-CY;
    const lateral = Math.abs(dx) > rim * .43;
    const {label,valueText} = radarMetric(m, numVal(player,m.col));
    const available = lateral ? Math.max(85, Math.min(144, 382-Math.abs(dx))) : 154;
    ctx.font = `400 ${13.5*typeScale}px ${RADAR_BODY}`;
    const widthOf = text => ctx.measureText(text).width;
    // Conserva las proporciones de las letras. Una unidad corta puede ocupar
    // la línea siguiente cuando va con una palabra larga (p. ej. /90).
    const lines = [];
    for(const word of label.trim().split(/\s+/)){
      const last = lines.length-1;
      if(last >= 0 && widthOf(lines[last]+' '+word) <= available) lines[last] += ' '+word;
      else lines.push(word);
    }
    const nameWidth = Math.max(...lines.map(widthOf));
    ctx.font = `700 ${13*typeScale}px ${RADAR_BODY}`;
    const peer = state.viewMode === 'compare' && (player === state.compare.rowA ? state.compare.rowB : state.compare.rowA);
    const peerWidth = peer ? widthOf(radarMetric(m,numVal(peer,m.col)).valueText) : 0;
    const width = Math.min(available, Math.max(nameWidth,widthOf(valueText),peerWidth)) + 1;
    const height = (lines.length+1)*15*typeScale;
    const hw = width/2, hh = height/2;
    let x = point.x, y = point.y;
    if(lateral){
      const nearestY = Math.max(0, Math.abs(dy)-hh);
      x = CX + Math.sign(dx)*(Math.sqrt(rim*rim-nearestY*nearestY)+5+hw);
    }else{
      const nearestX = Math.max(0, Math.abs(dx)-hw);
      y = CY + Math.sign(dy)*(Math.sqrt(rim*rim-nearestX*nearestX)+5+hh);
    }
    return {typeScale,nameFontMax:13.5*typeScale*Math.min(1,available/Math.max(nameWidth,1)),mid,point,x,y,hw,hh,lines,valueText,lateral,side:Math.sign(dx)};
  });
  let scale = 1;
  boxes.forEach((a,i) => {
    scale = Math.min(scale,(392-Math.abs(a.x-CX))/a.hw,(392-Math.abs(a.y-CY))/a.hh);
    boxes.slice(i+1).forEach(b => {
      scale = Math.min(scale,Math.max(Math.abs(a.x-b.x)/(a.hw+b.hw+4),
        Math.abs(a.y-b.y)/(a.hh+b.hh+4)));
    });
  });
  return boxes.map(box => ({...box,scale}));
}

function drawStatLabel(parent, box, origin){
  const {x,y,hw,hh,scale,lines,lateral,side,point,mid,valueText} = box;
  const anchor = lateral ? (side>0 ? 'start' : 'end') : 'middle';
  const nearX = lateral ? x-side*hw*scale : x;
  const nearY = lateral ? y : y-Math.sign(y-CY)*hh*scale;
  // El primer tramo sigue el eje del sector. El segundo llega al texto horizontal.
  const start = origin || point;
  parent.appendChild(svgEl('path',{class:'stat-leader','pointer-events':'none',
    d:`M ${start.x} ${start.y} L ${point.x} ${point.y} L ${nearX} ${nearY}`,
    fill:'none',stroke:'#A1ABB9','stroke-width':1,'stroke-linejoin':'round',opacity:.74
  }));
  const group = svgEl('g',{transform:`translate(${x} ${y}) scale(${scale})`});
  [...lines,valueText].forEach((text,i) => {
    const isValue = i===lines.length;
    const node = svgEl('text',{x:lateral ? -side*hw : 0,y:-hh+(12+i*15)*box.typeScale,
      'text-anchor':anchor,'font-family':RADAR_BODY,'font-size':Math.min((isValue ? 13 : 13.5)*box.typeScale, isValue ? Infinity : box.nameFontMax),
      'font-weight':isValue ? 700 : 400,fill:isValue ? '#C1CAD8' : '#CFD6E2','data-maxw':2*hw});
    node.textContent=text;
    group.appendChild(node);
  });
  parent.appendChild(group);
}

function percentileBadge(layer, mid, radius, pct, span){
  if(pct === null) return;
  const label = ordinal(pct);
  const size = Math.min(14.7, Math.max(1, radius*deg2rad(span)*.76/(.64*label.length+1)));
  const width = size*(.64*label.length+.7), height=size*1.25;
  const rad = deg2rad(mid);
  const extent = (Math.abs(Math.cos(rad))*width + Math.abs(Math.sin(rad))*height)/2;
  const point = polar(Math.max(R_HOLE+extent+1, Math.min(radius,R_RING_IN-extent-1)),mid);
  layer.appendChild(svgEl('rect',{x:point.x-width/2,y:point.y-height/2,width,height,rx:height*.32,fill:'#090E17'}));
  const mark=svgEl('text',{x:point.x,y:point.y,'text-anchor':'middle','dominant-baseline':'central',
    'font-family':RADAR_BODY,'font-size':size,'font-weight':700,fill:'#FFFFFF'});
  mark.textContent=label;
  layer.appendChild(mark);
  return {...point, width, height};
}

// El P50 siempre conserva su radio. Sólo cambia el tramo que lleva el texto.
function medianLabelPlacement(radius, boxes, ctx){
  // Muestreo cada grado. El margen incluye letra, contorno y medio paso.
  const padding = 12;
  const blocked = Array.from({length:360}, (_,angle)=>{
    const {x,y} = polar(radius, angle);
    return boxes.some(b=>Math.abs(x-b.x) <= b.width/2 + padding &&
                         Math.abs(y-b.y) <= b.height/2 + padding);
  });
  ctx.font = '700 10px ' + RADAR_BODY;
  for(const label of ['P50 · MEDIANA DEL GRUPO', 'P50 · MEDIANA', 'P50']){
    const width = Math.max(ctx.measureText(label).width, label.length*6);
    const half = Math.ceil((width+6)*90/(Math.PI*(radius-3.3)*.88));
    // Priorizar arriba y abajo para evitar texto casi vertical.
    for(let offset=0; offset+half<=85; offset++){
      for(const mid of [270-offset,270+offset,90-offset,90+offset]){
        const a1 = mid-half, a2 = mid+half;
        if(!blocked.slice(a1,a2+1).some(Boolean)) return {label,a1,a2};
      }
    }
  }
  // Si el círculo está ocupado, la explicación sigue al pie del gráfico.
  return null;
}

export function renderWheelSVG(tooltipEl, playerRow, interactive, typeScale=1){
  interactive = interactive === undefined ? true : interactive;
  const group = groupRows();
  const player = playerRow !== undefined ? playerRow : state.selectedRow;
  const { flat, catSpans } = buildMetricLayout();

  const svg = svgEl('svg', { viewBox: '-45 -45 790 790', width: '100%', height: '100%' });
  const defs = svgEl('defs', {});
  svg.appendChild(defs);

  // sectores de métricas
  const labelContext = document.createElement('canvas').getContext('2d');
  const categoryLabels = svgEl('g', {'pointer-events':'none'});
  const badges = svgEl('g', {class:'percentile-badges', 'pointer-events':'none'});
  const badgeBoxes = [];
  const labelBoxes = statLabelBoxes(flat, player, labelContext, typeScale);
  const extent = (axis, half) => Math.max(R_RING_OUT+2,
    ...labelBoxes.map(b => Math.abs(b[axis]-(axis==='x' ? CX : CY))+b[half]*b.scale+4));
  svg.dataset.halfWidth = extent('x','hw');
  svg.dataset.halfHeight = extent('y','hh');
  flat.forEach(({cat, m, angles}, index) => {
    if(!angles) return;
    const val = numVal(player, m.col);
    const { pct } = computePercentile(group, m.col, val, m.invert);
    const {label, valueText} = radarMetric(m, val);
    const rankInfo = findGroupRank(group, player, m.col, m.invert);
    const color = bucketColor(pct);
    const outerR = pct === null ? R_HOLE : R_HOLE + (pct/100) * (R_MAX - R_HOLE);

    const wedgeGroup = svgEl('g', { class:'metric-wedge', style: interactive ? '' : 'cursor:default;' });
    if(interactive) wedgeGroup.addEventListener('click', () => openRankingPanel(cat, m));

    if(tooltipEl){
      const showTooltip = (evt) => {
        tooltipEl.innerHTML = `
          <div class="wtt-title">${escapeXmlText(label)}</div>
          <div class="wtt-row"><span>Valor</span><b>${escapeXmlText(valueText)}</b></div>
          <div class="wtt-row"><span>Percentil</span><b style="color:${color}">${pct===null?'—':pct}</b></div>
          <div class="wtt-row"><span>Ranking</span><b>${rankInfo ? `#${rankInfo.rank} / ${rankInfo.total}` : '—'}</b></div>
          <div class="wtt-cat">${escapeXmlText(cat.name)}</div>
        `;
        positionTooltip(tooltipEl, evt);
        tooltipEl.classList.add('show');
      };
      wedgeGroup.addEventListener('mouseenter', showTooltip);
      wedgeGroup.addEventListener('mousemove', (evt) => positionTooltip(tooltipEl, evt));
      wedgeGroup.addEventListener('mouseleave', () => tooltipEl.classList.remove('show'));
    }

    wedgeGroup.appendChild(svgEl('path', { class:'wedge-track', d: sectorPath(R_HOLE, R_MAX, angles.a1, angles.a2), fill:'#141A28' }));
    wedgeGroup.appendChild(svgEl('path', { class:'wedge-fill', d: sectorPath(R_HOLE, outerR, angles.a1, angles.a2), fill:color, opacity:0.88 }));

    const origin = percentileBadge(badges, labelBoxes[index].mid, outerR, pct, angles.a2-angles.a1);
    if(origin) badgeBoxes.push(origin);
    drawStatLabel(wedgeGroup, labelBoxes[index], origin);
    svg.appendChild(wedgeGroup);
  });

  const medianR = (R_HOLE + R_MAX) / 2;
  const reference = svgEl('g', {'pointer-events':'none'});
  reference.appendChild(svgEl('circle', {cx:CX, cy:CY, r:medianR, fill:'none',
    stroke:'#E0E4EC', opacity:.8, 'stroke-width':1.3, 'stroke-dasharray':'3 5'}));
  const placement = medianLabelPlacement(medianR, badgeBoxes, labelContext);
  if(placement) appendArcLabel(reference, defs, placement.label, medianR, placement.a1, placement.a2, {
    fill:'#EDF1F8', 'font-size':10, 'font-weight':700,
    stroke:'#151C2C', 'stroke-width':3, 'stroke-linejoin':'round', 'paint-order':'stroke fill'
  });

  catSpans.forEach(({cat, a1, a2}, idx) => {
    const color = cat.color || PALETTE[idx % PALETTE.length];
    const d = sectorPath(R_RING_IN, R_RING_OUT, a1, a2);
    svg.appendChild(svgEl('path', {d, fill:'#111726'}));
    svg.appendChild(svgEl('path', {d, fill:color, opacity:.22}));
    svg.appendChild(svgEl('path', {d:sectorPath(R_RING_OUT-2.2, R_RING_OUT, a1, a2), fill:color}));
    appendArcLabel(categoryLabels, defs, cat.name.toUpperCase(), R_CATLABEL, a1, a2, {
      fill:'#FFFFFF', 'font-size':11.5, 'font-weight':700
    });
  });

  svg.appendChild(reference);
  svg.appendChild(badges);
  svg.appendChild(categoryLabels);

  // Círculo central: sólo el escudo cargado por el usuario. Si no hay uno,
  // permanece deliberadamente limpio.
  svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r:R_HOLE, fill:'#171D2B', stroke:'#CDA653', 'stroke-width':1.5 }));
  const sameClub = state.teamCol && player[state.teamCol] && player[state.teamCol] === state.selectedRow?.[state.teamCol];
  const crest = (!playerRow || sameClub) && state.meta.crestDataUri;
  if(crest){
    const size = Math.round((R_HOLE * 2) * .66);
    svg.appendChild(svgEl('image', { href:crest, x:CX-size/2, y:CY-size/2, width:size, height:size, preserveAspectRatio:'xMidYMid meet', opacity:'0.88' }));
  }
  svg.appendChild(svgEl('circle', { cx:CX, cy:CY, r:R_HOLE-7, fill:'none', stroke:'#303949', 'stroke-width':1 }));

  return svg;
}
