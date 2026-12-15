export function debounce(fn, wait = 120){
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function el(tag, attrs={}, children=[]){
  const e = document.createElement(tag);
  for(const k in attrs){
    if(attrs[k] === undefined || attrs[k] === null) continue;
    if(k === 'html') e.innerHTML = attrs[k];
    else if(k === 'text') e.textContent = attrs[k];
    else if(k.startsWith('on') && typeof attrs[k] === 'function') e.addEventListener(k.slice(2), attrs[k]);
    else if(k === 'disabled'){ if(attrs[k]) e.setAttribute('disabled','disabled'); }
    else if(k === 'selected'){ e.selected = !!attrs[k]; }
    else e.setAttribute(k, attrs[k]);
  }
  (Array.isArray(children)?children:[children]).forEach(c => { if(c) e.appendChild(c); });
  return e;
}
export function opt(value, label, selected){
  const o = document.createElement('option');
  o.value = value; o.textContent = label;
  if(selected) o.selected = true;
  return o;
}

export function stepShell(n, title, bodyChildren, opts={}){
  const body = el('div', {class:'step-body'}, bodyChildren);
  const card = el('div', {class:'step' + (opts.collapsed ? ' collapsed':'')});
  const badge = opts.badge || null;
  const head = el('div', {class:'step-head', onclick: () => {
    card.classList.toggle('collapsed');
  }}, [
    el('div', {class:'num', text:String(n)}),
    el('div', {class:'title', text:title}),
    badge,
    el('div', {class:'chev', html:'&#9662;'})
  ]);
  card.appendChild(head);
  card.appendChild(body);
  return card;
}

export function escapeXmlText(s){
  if(s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Posiciona el tooltip de la rueda pegado al cursor, pero sin salirse del
// contenedor (evita que se corte contra el borde de la tarjeta).
export function positionTooltip(tooltipEl, evt){
  const container = tooltipEl.parentElement;
  if(!container) return;
  const rect = container.getBoundingClientRect();
  const OFFSET = 14;
  let x = evt.clientX - rect.left + OFFSET;
  let y = evt.clientY - rect.top + OFFSET;
  const ttW = tooltipEl.offsetWidth || 170;
  const ttH = tooltipEl.offsetHeight || 90;
  if(x + ttW > rect.width) x = evt.clientX - rect.left - ttW - OFFSET;
  if(y + ttH > rect.height) y = evt.clientY - rect.top - ttH - OFFSET;
  tooltipEl.style.left = Math.max(4, x) + 'px';
  tooltipEl.style.top = Math.max(4, y) + 'px';
}

export function svgEl(tag, attrs={}){
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for(const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

// Ajusta etiquetas que exceden ancho disponible (se ejecuta después de insertarse el SVG en DOM)
export function fitLabelsToArcs(svg){
  svg.querySelectorAll('[data-maxw]').forEach(t => {
    const maxW = parseFloat(t.getAttribute('data-maxw'));
    if(!maxW || maxW <= 4) return;
    t.removeAttribute('textLength');
    t.removeAttribute('lengthAdjust');
    let actual;
    try{ actual = t.getComputedTextLength(); }catch(e){ return; }
    if(actual > maxW){
      t.setAttribute('textLength', maxW.toFixed(2));
      t.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  });
}
