import { restoreCategoryColors } from './colors.js';

let activeCategories = [];
export const state = {
  headers: [],
  rows: [],
  numericCols: [],
  playerCol: null,
  teamCol: null,
  posCol: null,
  minutesCol: null,
  footCol: null,
  ageCol: null,
  heightCol: null,
  nationCol: null,
  passportCol: null,
  birthCol: null,
  filters: [],
  get categories(){ return activeCategories; },
  set categories(items){ activeCategories = restoreCategoryColors(items); },
  selectedRow: null,
  meta: {
    displayName: '', groupLabel: 'vs. jugadores del grupo', competition: '',
    club: '', season: '', flag: '', centerLabel: '', bio1: '', bio2: '', age: '',
    selectedNationality: ''
  },
  presetUI: { position: '', role: '', customName: '', includePhysical: false },
  activeRanking: null, // { catName, label, col, invert }
  viewMode: 'single', // 'single' | 'compare' | 'profile' | 'shortlist'
  compare: { rowA: null, rowB: null },
  profile: { weights: {}, lastCategorySignature: null }, // weights[catName] = 0-100, suman <=100 entre todas
  profileExpanded: null,    // fila del jugador con el desglose abierto en el ranking de perfil
  profileFilters: { priority:'', ageMin:'', ageMax:'', minutesMin:'', minutesMax:'', club:'', foot:'', nationality:'', shortlisted:'' },
  profileColumns: { age:true, minutes:true, club:true, foot:false, nationality:false, shortlisted:true },
  shortlistView: 'table',   // 'table' | 'kanban'
  shortlistId: null,        // lista de seguimiento vinculada al Excel activo
  exportFormat: '4:5',
};

export const uid = (p) => p + '_' + (Date.now().toString(36)) + Math.random().toString(36).slice(2,7);
