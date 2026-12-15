// Aceptar decimales de texto con coma o punto sin truncar los valores.
export function metricNumber(value){
  if(typeof value === 'number') return value;
  if(typeof value !== 'string') return NaN;
  let text = value.trim().replace(/%$/, '').trim();
  if(!text) return NaN;
  if(text.includes(',') && text.includes('.')){
    text = text.lastIndexOf(',') > text.lastIndexOf('.') ? text.replaceAll('.', '') : text.replaceAll(',', '');
  }
  return Number(text.replace(',', '.'));
}

export function numVal(row, col){
  const n = metricNumber(row[col]);
  return Number.isFinite(n) ? n : null;
}
