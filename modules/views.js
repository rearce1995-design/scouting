import { syncFilteredSelection } from './filters.js';

// El punto de entrada conecta las vistas antes del primer renderizado.
let views;
export function connectViews({main,sidebar}){
  views = {main,sidebar};
}

export function renderMain(){ views.main(); }
export function renderSidebar(){ views.sidebar(); }

export function refreshAll(){
  syncFilteredSelection();
  renderSidebar();
  renderMain();
}
