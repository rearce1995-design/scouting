// Los matices de rendimiento pertenecen exclusivamente a BUCKET.
export const CATEGORY_SWATCHES = [
  ['Violeta', '#A78BFA'], ['Plata', '#D4D7DD'], ['Orquídea', '#D77AC8'],
  ['Marfil', '#E7E3DA'], ['Ciruela', '#986D96'], ['Grafito', '#85838B'],
  ['Lavanda', '#CDC1EA'], ['Topo', '#AA9C95'],
  ['Cian', '#48DCE8'], ['Rosa', '#FF90C6'], ['Amatista', '#9354DC'], ['Hielo', '#CEFAFF'],
  ['Fucsia', '#EE50BC'], ['Petróleo', '#3797A4'], ['Malva', '#B985AB'], ['Perla', '#FFF8FF'],
  ['Berenjena', '#A05291'], ['Aguamarina', '#81F3E8'], ['Lila', '#E2A1FF'], ['Pizarra', '#8199A5'],
  ['Peonía', '#D95194'], ['Niebla', '#ABC5C6'], ['Púrpura', '#C862FF'], ['Rosa pastel', '#FFD1EA']
];
export const PALETTE = CATEGORY_SWATCHES.map(([,color]) => color);
const LEGACY_CATEGORY_COLORS = ['#6089D8','#4B9973','#C9A052','#C15C5C','#8A72C2','#3F9AA8','#B96E8C','#7C9C4A'];

export function restoreCategoryColors(items){
  return items.map((cat,i) => {
    const color = String(cat.color || '').toUpperCase();
    const current = PALETTE.indexOf(({'#AD84DF':'#A78BFA','#BDC1C8':'#D4D7DD','#DA86CE':'#D77AC8'})[color] || color);
    const legacy = LEGACY_CATEGORY_COLORS.indexOf(color);
    const fallback = Number.isInteger(cat.colorIdx) && cat.colorIdx >= 0 ? cat.colorIdx : i;
    const index = current >= 0 ? current : legacy >= 0 ? legacy : fallback % PALETTE.length;
    return {...cat, color:PALETTE[index], colorIdx:index};
  });
}
export const BUCKET = { elite:'#6089D8', above:'#4B9973', avg:'#C9A052', below:'#C15C5C' };

export function bucketColor(pct){
  if(pct === null) return '#3A4256';
  if(pct >= 90) return BUCKET.elite;
  if(pct >= 65) return BUCKET.above;
  if(pct >= 34) return BUCKET.avg;
  return BUCKET.below;
}
