import { countryToFifaCode, flagCdnUrl } from '../flags.js';
import { fitLabelsToArcs, svgEl } from './dom.js';
import { RADAR_BODY, RADAR_FONT_CSS, RADAR_NAME } from './fonts.js';
import { CX, CY } from './geometry.js';
import { MEDIAN_NOTE, RADAR_LEGEND, radarCategories, radarCredit, radarHeader } from './header.js';
import { currentPhoto } from './media.js';
import { formatPlayerTitle, resolveCountryName } from './players.js';
import { renderWheelSVG } from './radar.js';
import { state } from './state.js';

/* ---- Export PNG con identidad "informe editorial" (Wyscout/Hudl/Opta) ---- */
export async function exportPNG(format = state.exportFormat || '4:5'){
  const svg = document.getElementById('wheel-svg');
  if(!svg){ alert('Nada para exportar'); return; }

  try{ if(document.fonts && document.fonts.ready) await document.fonts.ready; }catch(e){}

  const serializer = new XMLSerializer();
  const story = format === '9:16', square = format === '1:1';
  const svgClone = renderWheelSVG(null,state.selectedRow,false,story ? 1.27 : square ? 1.12 : 1.16);
  // Medir las etiquetas con las fuentes del documento antes de rasterizar.
  if(document.body){
    svgClone.style.cssText='position:fixed;left:-10000px;top:0;width:790px;height:790px;visibility:hidden';
    document.body.appendChild(svgClone);
    try { fitLabelsToArcs(svgClone); } finally { svgClone.remove(); }
    svgClone.removeAttribute('style');
  }
  const fontStyle = svgEl('style');
  fontStyle.textContent = RADAR_FONT_CSS;
  svgClone.appendChild(fontStyle);
  const wheelOuter = serializer.serializeToString(svgClone);

  const titleText = formatPlayerTitle();
  const portrait = currentPhoto();
  const {clubRoleLine, percentileLine, playerFacts, minutesText, minutesBadge, minutesRank} = radarHeader();
  const extractionDate = (state.meta.extractionDate || '').trim();

  // Bandera: la traemos como data URI en base64 ANTES de armar el SVG.
  // Si la embebiéramos como <image href="https://flagcdn.com/..."> el
  // navegador la pide en el momento de rasterizar para canvas.toBlob(),
  // y como es un recurso cross-origin eso "tinta" el canvas y explota el
  // export con SecurityError. Con la imagen ya en base64 no hace falta
  // ningún pedido de red adicional al rasterizar, así que no hay problema.
  const countryName = resolveCountryName();
  const fifaCode = countryToFifaCode(countryName);
  let flagDataUri = null, flagAspect = 4 / 3;
  if(fifaCode){
    try{
      const resp = await fetch(flagCdnUrl(fifaCode));
      const blob = await resp.blob();
      flagDataUri = await new Promise((res, rej) => {
        const reader = new FileReader();
        reader.onload = () => res(reader.result);
        reader.onerror = rej;
        reader.readAsDataURL(blob);
      });
      const dims = await new Promise((res) => {
        const img = new Image();
        img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => res(null);
        img.src = flagDataUri;
      });
      if(dims && dims.h) flagAspect = dims.w / dims.h;
    }catch(e){ flagDataUri = null; } // sin conexión / bandera no encontrada: seguimos sin ella
  }

  function escapeXml(s){
    if(!s) return '';
    return String(s)
      .replace(/&/g,'&amp;')
      .replace(/</g,'&lt;')
      .replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;')
      .replace(/'/g,'&#39;');
  }
  // Mide texto real con canvas 2D (usa el mismo font-family/weight que se
  // va a dibujar) para poder achicar automáticamente lo que no entre, en
  // vez de recortarlo o dejar que se superponga a la bandera.
  const measureCtx = document.createElement('canvas').getContext('2d');
  function textWidth(text, font){
    measureCtx.font = font;
    return measureCtx.measureText(text || '').width;
  }
  function fitFontSize(text, maxWidth, family, weight, basePx, minPx){
    let size = basePx;
    while(size > minPx && textWidth(text, `${weight} ${size}px ${family}`) > maxWidth) size -= 0.5;
    return size;
  }

  const W = 1080, H = story ? 1920 : square ? 1080 : 1350;
  const margin = story ? 44 : square ? 23 : 30;
  const usable = W - 2*margin;
  const text = (label,x,y,font,weight,size,maxWidth,color,anchor='start') => {
    const fitted = fitFontSize(label,maxWidth,font,weight,size,Math.min(size,14));
    const squeeze = textWidth(label,`${weight} ${fitted}px ${font}`) > maxWidth
      ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"` : '';
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="${font}" font-size="${fitted}" font-weight="${weight}" fill="${color}"${squeeze}>${escapeXml(label)}</text>`;
  };
  const flagH = story ? 58 : square ? 30 : 40;
  const flagW = flagDataUri ? flagH*flagAspect : 0;
  const nameY = story ? 115 : square ? 46 : 61;
  // En 4:5 se reserva el mismo espacio a ambos lados para centrar el texto.
  const photoSize = portrait && !story && !square ? 180 : 0;
  const headerWidth = W-2*Math.max(W*.18,margin+flagW+16,margin+photoSize+12);
  let headerMarkup = text(titleText,W/2,nameY,RADAR_NAME,700,story ? 88 : square ? 48 : 60,
    headerWidth,'#CDA653','middle');
  if(flagDataUri) headerMarkup += `<image href="${flagDataUri}" x="${W-margin-flagW}" y="${nameY-flagH*.9}" width="${flagW}" height="${flagH}" preserveAspectRatio="xMidYMid meet"/>`;
  let y = nameY;
  const headerLines = [
    [clubRoleLine,story ? 37 : square ? 24 : 30,700,'#E0E4EC'],
    [percentileLine,story ? 28 : square ? 18 : 22,400,'#A6B0C1'],

  ];
  for(const [label,size,weight,color] of headerLines){
    if(!label) continue;
    y += size + (story ? 12 : square ? 3 : 5);
    headerMarkup += text(label,W/2,y,RADAR_BODY,weight,size,headerWidth,color,'middle');
  }
  if(playerFacts || minutesText){
    const size = story ? 28 : square ? 19 : 22;
    const prefix = playerFacts+(playerFacts && minutesText ? ' · ' : '');
    const pieces = [[prefix,400,size],[minutesText,700,size],[minutesBadge,700,size*.88],[minutesRank,400,size*.9]];
    const widths = pieces.map(([label,weight,fs]) => textWidth(label,`${weight} ${fs}px ${RADAR_BODY}`));
    const pad = minutesBadge ? size*.25 : 0;
    const width = widths.reduce((sum,w)=>sum+w,0)+pad*4;
    y += size + (story ? 12 : square ? 3 : 5);
    const scale = Math.min(1,headerWidth/Math.max(1,width));
    headerMarkup += `<g transform="translate(${W/2} ${y}) scale(${scale})">`;
    let x = -width/2;
    pieces.forEach(([label,weight,fs],i)=>{
      if(!label) return;
      if(i===2){
        x+=pad;
        headerMarkup += `<rect x="${x}" y="${-fs*.95}" width="${widths[i]+2*pad}" height="${fs*1.23}" rx="4" fill="#101724" stroke="#707885"/>`;
        x+=pad;
      }
      headerMarkup += text(label,x,0,RADAR_BODY,weight,fs,widths[i]+1,['#C0CAD8','#E0E4EC','#FFFFFF','#AFB9C9'][i]);
      x+=widths[i]+(i===2 ? 2*pad : 0);
    });
    headerMarkup+='</g>';
  }
  // En historias las categorías ya se identifican sobre los arcos.
  if(!story){
    const keySize = square ? 17 : 20;
    y += keySize + 8;
    const categories = radarCategories();
    const keyGap = 22;
    let row = [], rowWidth = 0;
    function drawCategoryRow(){
      let x = (W-rowWidth)/2;
      for(const {cat,width} of row){
        headerMarkup += `<circle cx="${x+6}" cy="${y-keySize*.32}" r="5" fill="${escapeXml(cat.color)}"/>`;
        headerMarkup += text(cat.name,x+20,y,RADAR_BODY,700,keySize,width-18,'#D4DBE6');
        x += width+keyGap;
      }
    }
    for(const cat of categories){
      const width = Math.min(headerWidth,22+textWidth(cat.name,`700 ${keySize}px ${RADAR_BODY}`));
      if(row.length && rowWidth+keyGap+width>headerWidth){
        drawCategoryRow();
        row=[]; rowWidth=0;
        y+=keySize+9;
      }
      rowWidth += (row.length ? keyGap : 0)+width;
      row.push({cat,width});
    }
    drawCategoryRow();
  }
  const headerEnd = Math.max(y+(story ? 28 : 12), photoSize ? photoSize+10 : 0);
  if(portrait){
    const top = story ? 32 : 6;
    const width = photoSize || Math.floor((W-headerWidth)/2-margin-8);
    const height = photoSize || Math.min(headerEnd-top-2,story ? 265 : 150);
    headerMarkup += `<image href="${escapeXml(portrait)}" x="${margin}" y="${story ? top : headerEnd-height-2}" width="${width}" height="${height}" preserveAspectRatio="${story ? "xMidYMin" : "xMidYMax"} meet"/>`;
  }
  headerMarkup += `<path d="M ${margin} ${headerEnd} H ${W-margin}" stroke="#CDA653" stroke-opacity=".55"/>`;

  const creditY = H-(story ? 72 : 19);
  const creditSize = story ? 24 : square ? 16 : 19;
  const footSize = story ? 28 : square ? 17 : 20;
  const step = story ? 44 : square ? 23 : 28;
  const details = ['Fuente: Wyscout',MEDIAN_NOTE];
  if(extractionDate) details.push('Extracción: '+extractionDate);
  const footBottom = creditY-creditSize-(story ? 34 : 12);
  const detailsTop = footBottom-(details.length-1)*step-footSize;
  const footerTop = detailsTop-(story ? 155 : 0);
  let footerMarkup = text(radarCredit(),margin,creditY,RADAR_BODY,400,creditSize,usable,'#BCC5D3');
  const legendWidth = story ? 360 : 252;
  details.forEach((line,i) => {
    footerMarkup += text(line,margin,detailsTop+footSize+i*step,RADAR_BODY,i===0 ? 700 : 400,
      footSize,story ? usable : usable-legendWidth-24,i===0 ? '#DBE1EB' : '#B6C0D0');
  });
  if(story){
    footerMarkup += text('Percentiles dentro del grupo',margin,footerTop+30,RADAR_BODY,700,30,usable,'#E0E4EC');
    RADAR_LEGEND.forEach(([color,label],i) => {
      const cell = usable/4, x=margin+i*cell;
      footerMarkup += `<rect x="${x}" y="${footerTop+56}" width="${cell-16}" height="6" rx="3" fill="${color}"/>`;
      footerMarkup += text(label,x,footerTop+102,RADAR_BODY,700,30,cell-16,'#D4DBE6');
    });
  }else RADAR_LEGEND.forEach(([color,label],i) => {
    const x=W-margin-legendWidth+(i%2)*legendWidth/2, cy=footerTop+footSize+Math.floor(i/2)*step;
    const side=story ? 18 : 13;
    footerMarkup += `<rect x="${x}" y="${cy-side}" width="${side}" height="${side}" rx="3" fill="${color}"/>`;
    footerMarkup += text(label,x+side+8,cy,RADAR_BODY,700,footSize,legendWidth/2-side-12,'#D4DBE6');
  });

  // La caja se calcula sobre los rótulos y el anillo, sin el margen del SVG interactivo.
  const halfW=Number(svgClone.dataset.halfWidth), halfH=Number(svgClone.dataset.halfHeight);
  const gap = story ? 24 : 7;
  const chartTop = headerEnd+gap, chartBottom = footerTop-gap;
  const scale = Math.min((W-2*(story ? 16 : 12))/(2*halfW),(chartBottom-chartTop)/(2*halfH));
  const cx = W/2, cy = (chartTop+chartBottom)/2;
  const wheelGroup = wheelOuter.replace(/^<svg[^>]*>/i,
    `<g transform="translate(${cx} ${cy}) scale(${scale}) translate(${-CX} ${-CY})">`).replace(/<\/svg>$/i,'</g>');

  const wrapper = `
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
      <rect x="0" y="0" width="${W}" height="${H}" fill="#0D101A"/>
      ${headerMarkup}

      ${wheelGroup}

      ${footerMarkup}
    </svg>
  `;

  const svgBlob = new Blob([wrapper], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const scale = 1;
    const canvas = document.createElement('canvas');
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0D101A';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, W, H);
    URL.revokeObjectURL(url);
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(state.meta.displayName||'rueda').replace(/\s+/g,'_')}_percentiles.png`;
      a.click();
    });
  };
  img.onerror = () => alert('No se pudo exportar el PNG. Probá con "Guardar configuración" y generá el gráfico de nuevo.');
  img.src = url;
}
