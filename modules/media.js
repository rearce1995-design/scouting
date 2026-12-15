import { flagCdnUrl } from '../flags.js';
import { el } from './dom.js';
import { RADAR_FONT_CSS } from './fonts.js';
import { shortlistKey } from './shortlist-store.js';
import { state } from './state.js';
import { renderMain, renderSidebar } from './views.js';

/* ---- Paso 4: jugador + textos del gráfico ---- */
// Las fotos locales pertenecen a la fila elegida, nunca al preset.
const playerPhotos = new WeakMap();
export function currentPhoto(){
  const row = state.selectedRow;
  if(!row) return '';
  const saved = state.meta.portrait;
  if(saved && saved.key === shortlistKey(row) && typeof saved.src === 'string' &&
     /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(saved.src)){
    playerPhotos.set(row, saved.src);
    delete state.meta.portrait;
  }
  return playerPhotos.get(row) || '';
}

export function playerPhotoControl(){
  const row = state.selectedRow;
  const photo = currentPhoto();
  const input = el('input', {type:'file', accept:'image/png,image/webp,image/jpeg', style:'display:none;'});
  const button = el('button', {type:'button', class:'btn btn-sm', disabled:!row,
    text:photo ? 'Cambiar foto' : 'Cargar foto', onclick:()=>input.click()});
  input.addEventListener('change', async ()=>{
    const file = input.files[0];
    if(!file || !row) return;
    input.value = '';
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)){
      alert('Elegí una foto PNG, JPG o WebP.'); return;
    }
    const url = URL.createObjectURL(file);
    button.disabled = true;
    try{
      const img = new Image();
      img.src = url;
      await img.decode();
      // Conservar proporciones y transparencia sin guardar el original a tamaño completo.
      const ratio = Math.min(1, 768/Math.max(img.naturalWidth,img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth*ratio));
      canvas.height = Math.max(1, Math.round(img.naturalHeight*ratio));
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      playerPhotos.set(row,canvas.toDataURL('image/png'));
    }catch(err){
      alert('No se pudo leer la foto. Probá con otro PNG, JPG o WebP.'); return;
    }finally{
      URL.revokeObjectURL(url);
      button.disabled = false;
    }
    if(row === state.selectedRow){ renderSidebar(); renderMain(); }
  });
  return el('div', {style:'margin-top:14px;'}, [
    el('label', {class:'field-label', text:'Foto del jugador'}),
    el('div', {style:'display:flex;align-items:center;gap:8px;'}, [
      photo ? el('img', {src:photo,alt:'Foto seleccionada',style:'width:42px;height:52px;object-fit:contain;'}) : null,
      input,button,
      photo ? el('button', {type:'button',class:'btn btn-sm',text:'Quitar foto',onclick:()=>{
        playerPhotos.delete(row); renderSidebar(); renderMain();
      }}) : null
    ]),
    el('div', {class:'helptext',text:row ? 'Encabezado del radar individual · PNG, WebP o JPG. Para un rostro recortado, usá fondo transparente.' : 'Elegí un jugador para cargar su foto.'})
  ]);
}

/* Trae una bandera como data URI en base64 (mismo patrón ya probado en
   exportPNG): evita el SecurityError de canvas.toBlob() por CORS al
   rasterizar, porque no queda ningún pedido de red pendiente en ese
   momento. Se exporta para que compare.js la reuse en el PDF en vez de
   duplicar esta lógica. */
export async function fetchFlagDataUri(fifaCode){
  if(!fifaCode) return null;
  try{
    const resp = await fetch(flagCdnUrl(fifaCode));
    const blob = await resp.blob();
    const dataUri = await new Promise((res, rej) => {
      const reader = new FileReader();
      reader.onload = () => res(reader.result);
      reader.onerror = rej;
      reader.readAsDataURL(blob);
    });
    const dims = await new Promise((res) => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => res(null);
      img.src = dataUri;
    });
    return { dataUri, aspect: (dims && dims.h) ? dims.w / dims.h : 4/3 };
  }catch(e){ return null; } // sin conexión / bandera no encontrada
}

/* Rasteriza un string SVG a PNG (data URL) vía canvas @2x, mismo patrón
   probado en exportPNG. Se exporta para que compare.js arme las imágenes
   de cada rueda para el PDF sin reimplementar esto. */
export function svgStringToPngDataUrl(svgString, w, h, bg){
  return new Promise((resolve, reject) => {
    const withFonts = svgString.replace(/<svg\b[^>]*>/i, tag => tag + '<style>' + RADAR_FONT_CSS + '</style>');
    const svgBlob = new Blob([withFonts], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      if(bg){ ctx.fillStyle = bg; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}
