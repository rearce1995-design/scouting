import { state } from './state.js';

/* ========================================================================
   Geometría de la rueda (SVG)
   ======================================================================== */

export const CX = 350;
export const CY = 350;
export const R_HOLE = 68;
export const R_MAX = 262;       // radio máximo que puede alcanzar un sector (100%)
export const R_RING_IN = 267;   // anillo fino de categoría (inicio)
export const R_RING_OUT = 289;  // anillo fino de categoría (fin)
export const R_CATLABEL = (R_RING_IN + R_RING_OUT) / 2;
// Todos los sectores ocupan el mismo ángulo y todos los cortes la misma
// separación. Las categorías se distinguen exclusivamente por su arco.
const GAP_METRIC = 2;
const GAP_CAT = 2;

export function deg2rad(d){ return (d * Math.PI) / 180; }
export function polar(r, angleDeg){
  const rad = deg2rad(angleDeg);
  return { x: CX + r * Math.cos(rad), y: CY + r * Math.sin(rad) };
}
export function normAngle(a){ let x = a % 360; if(x<0) x+=360; return x; }

export function sectorPath(r1, r2, a1, a2){
  const p1 = polar(r1, a1), p2 = polar(r2, a1), p3 = polar(r2, a2), p4 = polar(r1, a2);
  const large = Math.abs(a2 - a1) > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} `
       + `A ${r2.toFixed(2)} ${r2.toFixed(2)} 0 ${large} 1 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} `
       + `L ${p4.x.toFixed(2)} ${p4.y.toFixed(2)} `
       + `A ${r1.toFixed(2)} ${r1.toFixed(2)} 0 ${large} 0 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} Z`;
}

export function arcPathDir(r, aFrom, aTo, sweepFlag){
  const p1 = polar(r, aFrom), p2 = polar(r, aTo);
  const large = Math.abs(aTo - aFrom) > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} ${sweepFlag} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

// BUILD METRIC LAYOUT optimizado O(n)
export function buildMetricLayout(){
  const flat = [];
  const catsWithMetrics = state.categories.filter(c => c.metrics.some(m=>m.col));
  if(catsWithMetrics.length === 0) return { flat: [], catSpans: [] };

  let metricCount = 0;
  catsWithMetrics.forEach(c => {
    const metrics = c.metrics.filter(m => m.col);
    metricCount += metrics.length;
  });

  const totalGapDeg = metricCount * GAP_METRIC;
  const remaining = Math.max(360 - totalGapDeg, 10);
  const spanPerMetric = remaining / metricCount;

  let angle = -90; // empieza arriba
  const catSpans = [];

  catsWithMetrics.forEach(cat => {
    const metrics = cat.metrics.filter(m => m.col);
    if(!metrics.length) return;
    const catStart = angle;
    metrics.forEach((m, i) => {
      const span = spanPerMetric;
      const a1 = angle;
      const a2 = angle + span;
      flat.push({ cat, m, angles: { a1, a2 } });
      angle = a2 + GAP_METRIC;
    });
    const catEnd = angle - GAP_METRIC;
    catSpans.push({ cat, a1: catStart, a2: catEnd });
  });

  return { flat, catSpans };
}
