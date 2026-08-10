/**
 * Veladura — datos integrados: paletas y degradados
 *
 * Vive en `public/` y no en el servidor a propósito: el editor tiene que poder
 * arrancar con todas sus paletas cuando no hay ningún servidor detrás (página
 * estática o aplicación de escritorio). El servidor importa este mismo módulo
 * para responder `/api/palettes` y `/api/gradients`, de modo que las tres
 * plataformas sirven exactamente los mismos datos.
 */

/** Paletas de muestras integradas. */
export const PALETTES = [
  {
    id: 'veladura-default',
    name: 'Veladura Default',
    colors: [
      '#000000', '#404040', '#808080', '#c0c0c0', '#ffffff',
      '#7f0000', '#ff0000', '#ff7f00', '#ffff00', '#7fff00',
      '#00ff00', '#00ff7f', '#00ffff', '#007fff', '#0000ff',
      '#7f00ff', '#ff00ff', '#ff007f', '#8b5a2b', '#c8a165',
    ],
  },
  {
    id: 'grayscale',
    name: 'Grayscale 16',
    colors: [
      '#000000', '#111111', '#222222', '#333333', '#444444', '#555555',
      '#666666', '#777777', '#888888', '#999999', '#aaaaaa', '#bbbbbb',
      '#cccccc', '#dddddd', '#eeeeee', '#ffffff',
    ],
  },
  {
    id: 'skin-tones',
    name: 'Skin Tones',
    colors: [
      '#3b2219', '#5c3a2e', '#7a4f3a', '#95674a', '#b07d5c',
      '#c69373', '#d9a88a', '#e8bfa0', '#f2d3ba', '#f8e5d4',
    ],
  },
  {
    id: 'pico-8',
    name: 'PICO-8',
    colors: [
      '#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f',
      '#c2c3c7', '#fff1e8', '#ff004d', '#ffa300', '#ffec27', '#00e436',
      '#29adff', '#83769c', '#ff77a8', '#ffccaa',
    ],
  },
  {
    id: 'endesga-32',
    name: 'Endesga 32',
    colors: [
      '#be4a2f', '#d77643', '#ead4aa', '#e4a672', '#b86f50', '#733e39',
      '#3e2731', '#a22633', '#e43b44', '#f77622', '#feae34', '#fee761',
      '#63c74d', '#3e8948', '#265c42', '#193c3e', '#124e89', '#0099db',
      '#2ce8f5', '#ffffff', '#c0cbdc', '#8b9bb4', '#5a6988', '#3a4466',
      '#262b44', '#181425', '#ff0044', '#68386c', '#b55088', '#f6757a',
      '#e8b796', '#c28569',
    ],
  },
  {
    id: 'terrain',
    name: 'Terrain / Landscape',
    colors: [
      '#1b3b1a', '#2d5a27', '#4a7c3f', '#6b9b5c', '#8fb87c', '#b8ad7d',
      '#c9a86a', '#a58252', '#7d6244', '#5c4a38', '#8a8577', '#b3b0a5',
      '#d9d7d0', '#f0efeb', '#3d5a80', '#5e8bb5',
    ],
  },
  {
    id: 'metal',
    name: 'Metal & Rust',
    colors: [
      '#0f0f10', '#1f2124', '#35383d', '#4d5157', '#6a6f76', '#8d949c',
      '#b3bac2', '#dfe4ea', '#5a3821', '#7a4a26', '#9c5f2c', '#b8763a',
      '#c98c4d', '#8c5b3f', '#6d4530', '#3f2a1e',
    ],
  },
  {
    id: 'pastel',
    name: 'Soft Pastel',
    colors: [
      '#ffd6e0', '#ffefcf', '#fdffb6', '#caffbf', '#9bf6ff',
      '#a0c4ff', '#bdb2ff', '#ffc6ff', '#f1faee', '#e9ecef',
    ],
  },
];

/**
 * Degradados integrados.
 *
 * `stops: null` es deliberado: son los dos degradados que se resuelven con los
 * colores de frente y fondo actuales, así que no pueden llevar paradas fijas.
 */
export const GRADIENTS = [
  { id: 'fg-bg', name: 'FG to BG', stops: null },
  { id: 'fg-transparent', name: 'FG to Transparent', stops: null },
  {
    id: 'sunrise',
    name: 'Sunrise',
    stops: [
      { at: 0, color: '#0b1a3a' },
      { at: 0.45, color: '#c94b4b' },
      { at: 0.75, color: '#f2994a' },
      { at: 1, color: '#ffe29f' },
    ],
  },
  {
    id: 'deep-sea',
    name: 'Deep Sea',
    stops: [
      { at: 0, color: '#020d1a' },
      { at: 0.5, color: '#0f4c75' },
      { at: 1, color: '#7fe3ff' },
    ],
  },
  {
    id: 'copper',
    name: 'Copper',
    stops: [
      { at: 0, color: '#2b1a10' },
      { at: 0.4, color: '#a8642c' },
      { at: 0.7, color: '#e2a35a' },
      { at: 1, color: '#fff0d0' },
    ],
  },
  {
    id: 'toxic',
    name: 'Toxic',
    stops: [
      { at: 0, color: '#08130a' },
      { at: 0.5, color: '#2ecc40' },
      { at: 1, color: '#eaff6b' },
    ],
  },
  {
    id: 'spectrum',
    name: 'Full Spectrum',
    stops: [
      { at: 0, color: '#ff0000' },
      { at: 0.17, color: '#ffff00' },
      { at: 0.33, color: '#00ff00' },
      { at: 0.5, color: '#00ffff' },
      { at: 0.67, color: '#0000ff' },
      { at: 0.83, color: '#ff00ff' },
      { at: 1, color: '#ff0000' },
    ],
  },
  {
    id: 'grayscale',
    name: 'Grayscale',
    stops: [
      { at: 0, color: '#000000' },
      { at: 1, color: '#ffffff' },
    ],
  },
  {
    id: 'neon-night',
    name: 'Neon Night',
    stops: [
      { at: 0, color: '#12002e' },
      { at: 0.5, color: '#8f00ff' },
      { at: 1, color: '#00e5ff' },
    ],
  },
];
