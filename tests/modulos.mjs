// Ejecutar desde el proyecto actualizado con Node.js 24.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPercentileLookup, computePercentile} from '../modules/statistics.js';
import {metricNumber} from '../modules/numbers.js';

const visiting = new Set(), visited = new Set();
function check(url){
  if(visited.has(url.href)) return;
  assert(!visiting.has(url.href), 'Dependencia circular en ' + url.pathname);
  visiting.add(url.href);
  const code = readFileSync(url, 'utf8');
  for(const [,path] of code.matchAll(/\bfrom\s+['"](\.[^'"]+\.js)['"]/g)){
    check(new URL(path,url));
  }
  visiting.delete(url.href);
  visited.add(url.href);
}
check(new URL('../app.js',import.meta.url));
assert.equal(metricNumber('6,76'),6.76);
assert.equal(metricNumber('1.234,56'),1234.56);
let comparisons = 0;
for(const n of [0,1,2,10,115,178]){
  const group = Array.from({length:n},(_,i)=>({value:i%7===0 ? null : (i*17)%29}));
  const lookup = createPercentileLookup(group);
  for(const invert of [false,true]){
    for(const value of [null,-1,45,...group.map(row=>row.value)]){
      const expected = computePercentile(group,'value',value,invert).pct;
      assert.equal(lookup('value',value,invert),expected);
      comparisons++;
    }
  }
}
console.log(visited.size,'archivos sin ciclos y',comparisons,'percentiles verificados.');
