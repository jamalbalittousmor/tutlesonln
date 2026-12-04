// Vector icons in the spirit of the 2011 client: rank insignia (27 ranks), crystal, menu / supply / HUD pictograms.
const svg = (w, h, body, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

const GOLD = ['#fff3a6', '#f2c230', '#a8740c'], SILVER = ['#ffffff', '#c9d0d6', '#6f7a84'], OLIVE = ['#e9f0a0', '#b5c440', '#5e6a14'];
function grad(id, c) { return `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c[0]}"/><stop offset=".55" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/></linearGradient>`; }
let gid = 0;
const chevron = (y, f) => `<path d="M3 ${y + 6} L16 ${y} L29 ${y + 6} L29 ${y + 10} L16 ${y + 4} L3 ${y + 10} Z" fill="url(#${f})" stroke="#2a2108" stroke-width=".9"/>`;
const rocker = (y, f) => `<path d="M3 ${y} Q16 ${y + 7} 29 ${y} L29 ${y + 3.6} Q16 ${y + 10.6} 3 ${y + 3.6} Z" fill="url(#${f})" stroke="#2a2108" stroke-width=".9"/>`;
const diamond = (x, y, s, f) => `<path d="M${x} ${y - s} L${x + s * 0.8} ${y} L${x} ${y + s} L${x - s * 0.8} ${y} Z" fill="url(#${f})" stroke="#3a2a04" stroke-width=".9"/>`;
function starPath(cx, cy, R, r) { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r : R; d += (i ? 'L' : 'M') + (cx + Math.cos(a) * rr).toFixed(2) + ' ' + (cy + Math.sin(a) * rr).toFixed(2); } return d + 'Z'; }
const star = (x, y, R, f) => `<path d="${starPath(x, y, R, R * 0.45)}" fill="url(#${f})" stroke="#3a2a04" stroke-width=".9"/>`;
const wreath = (f) => `<path d="M5 22 Q3 12 9 5 M27 22 Q29 12 23 5" fill="none" stroke="url(#${f})" stroke-width="2.6" stroke-linecap="round"/>` +
  [0, 1, 2, 3].map(i => `<ellipse cx="${6 + i * 0.2}" cy="${19 - i * 4}" rx="1.6" ry="2.6" transform="rotate(-30 ${6 + i * 0.2} ${19 - i * 4})" fill="url(#${f})"/><ellipse cx="${26 - i * 0.2}" cy="${19 - i * 4}" rx="1.6" ry="2.6" transform="rotate(30 ${26 - i * 0.2} ${19 - i * 4})" fill="url(#${f})"/>`).join('');

// rank 0..26 → insignia SVG (32x32 design units)
export function rankIcon(rank, size = 22) {
  const id = 'rk' + (gid++);
  let defs = '', body = '';
  const g = (c, n = '') => { defs += grad(id + n, c); return id + n; };
  if (rank <= 0) { const f = g(OLIVE); body = `<circle cx="16" cy="16" r="6" fill="url(#${f})" stroke="#2a3006"/>`; }
  else if (rank <= 4) { const f = g(GOLD); for (let i = 0; i < rank; i++) body += chevron(4 + i * 6.4 + (4 - rank) * 3.2, f); }
  else if (rank <= 9) { const f = g(GOLD); for (let i = 0; i < 3; i++) body += chevron(2 + i * 5.6, f); for (let i = 0; i < rank - 4; i++) body += rocker(19 + i * 2.6 - (rank - 5) * 0.6, f); }
  else if (rank <= 14) { const f = g(SILVER); const n = rank - 9; body = `<rect x="4" y="11" width="24" height="10" rx="2" fill="url(#${f})" stroke="#2c3238"/>`; for (let i = 0; i < n; i++) body += `<rect x="${16 - (n * 4.4) / 2 + i * 4.4 + 0.6}" y="14" width="3.2" height="4" fill="#2a3a8c"/>`; }
  else if (rank <= 18) { const f = g(GOLD); const n = rank - 14; const pos = [[[16, 16]], [[10, 16], [22, 16]], [[16, 8.5], [9.5, 21], [22.5, 21]], [[16, 6], [8, 16], [24, 16], [16, 26]]][n - 1]; for (const [x, y] of pos) body += diamond(x, y, n >= 3 ? 6 : 7.5, f); }
  else if (rank <= 21) { const f = g(GOLD); const n = rank - 18; const pos = [[[16, 16]], [[9.5, 16], [22.5, 16]], [[16, 8.5], [9.5, 21.5], [22.5, 21.5]]][n - 1]; for (const [x, y] of pos) body += star(x, y, n === 1 ? 10 : 7, f); }
  else if (rank === 22) { const f = g(GOLD); body = wreath(f) + star(16, 14, 8, f); }
  else if (rank <= 25) { const f = g(GOLD); const n = rank - 22; body = `<path d="M3 4 H29 V20 Q29 27 16 30 Q3 27 3 20 Z" fill="#8c1b12" stroke="#f2c230" stroke-width="1.4"/>`; const pos = [[[16, 15]], [[10.5, 15], [21.5, 15]], [[16, 10], [10.5, 20], [21.5, 20]]][n - 1]; for (const [x, y] of pos) body += star(x, y, n === 1 ? 8 : 5.6, f); }
  else { const f = g(GOLD); body = `<circle cx="16" cy="16" r="14" fill="#8c1b12" stroke="#f2c230" stroke-width="1.4"/>` + wreath(f) + star(16, 15, 9.5, f); }
  return svg(32, 32, `<defs>${defs}</defs>${body}`, 'rank').replace('width="32" height="32"', `width="${size}" height="${size}"`);
}

export const crystal = (s = 12) => svg(12, 12, '<path d="M6 .5 L11 4 L6 11.5 L1 4 Z" fill="#9fe7ff" stroke="#1d5f86" stroke-width=".8"/><path d="M1 4 H11 M6 .5 L4 4 L6 11.5 L8 4 Z" fill="none" stroke="#2e86b8" stroke-width=".6"/>', 'cry').replace('width="12" height="12"', `width="${s}" height="${s}"`);

const I = {
  battles: '<path d="M3 3 L13 13 M13 13 L11 15 M13 13 L15 11 M17 3 L7 13 M7 13 L9 15 M7 13 L5 11" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round"/>',
  garage: '<path d="M14.5 2.5 a4 4 0 0 0 -4.8 5.4 L3 14.6 L5.4 17 L12.1 10.3 a4 4 0 0 0 5.4 -4.8 L15 8 L12.8 7.2 L12 5 Z" fill="currentColor"/>',
  fame: '<path d="M7 9 H13 L11.5 18 H8.5 Z" fill="currentColor"/><path d="M10 1 C13 4 14 6 12.5 8.5 H7.5 C6 6 7 4 10 1 Z" fill="#ff9a2a"/>',
  people: '<circle cx="7" cy="6" r="3" fill="currentColor"/><circle cx="14" cy="7" r="2.4" fill="currentColor"/><path d="M1.5 17 Q2 10.5 7 10.5 Q12 10.5 12.5 17 Z M12 11 Q17.5 10 18.5 16 H13.6" fill="currentColor"/>',
  helmet: '<path d="M2 13 Q2 3 10 3 Q18 3 18 13 Z" fill="currentColor"/><rect x="1" y="12.5" width="18" height="3" rx="1" fill="currentColor"/>',
  gear: '<path d="M10 6.2 a3.8 3.8 0 1 0 .01 0 Z" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M8.8 1 h2.4 l.5 2.6 2 .9 2.2-1.5 1.7 1.7-1.5 2.2.9 2 2.6.5 v2.4 l-2.6.5-.9 2 1.5 2.2-1.7 1.7-2.2-1.5-2 .9-.5 2.6 H8.8 l-.5-2.6-2-.9-2.2 1.5-1.7-1.7 1.5-2.2-.9-2 L.4 11.2 V8.8 l2.6-.5.9-2 L2.4 4.1 4.1 2.4l2.2 1.5 2-.9Z" fill="currentColor" fill-rule="evenodd" opacity=".9"/><circle cx="10" cy="10" r="2.6" fill="#555"/>',
  sound: '<path d="M2 7 H6 L11 3 V17 L6 13 H2 Z" fill="currentColor"/><path d="M13.5 6.5 Q16 10 13.5 13.5 M15.5 4.5 Q19.5 10 15.5 15.5" stroke="currentColor" stroke-width="1.6" fill="none"/>',
  mute: '<path d="M2 7 H6 L11 3 V17 L6 13 H2 Z" fill="currentColor"/><path d="M13.5 7 L18.5 13 M18.5 7 L13.5 13" stroke="#c22" stroke-width="2"/>',
  full: '<path d="M2 7 V2 H7 M13 2 H18 V7 M18 13 V18 H13 M7 18 H2 V13" stroke="currentColor" stroke-width="2.2" fill="none"/>',
  help: '<path d="M6.5 7 Q6.5 3 10 3 Q13.5 3 13.5 6.3 Q13.5 8.5 11 9.6 Q10 10.1 10 12" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round"/><circle cx="10" cy="16" r="1.6" fill="currentColor"/>',
  close: '<path d="M5 5 L15 15 M15 5 L5 15" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>',
  medkit: '<path d="M7 2 H13 V7 H18 V13 H13 V18 H7 V13 H2 V7 H7 Z" fill="currentColor"/>',
  da: '<path d="M10 1.5 L17.5 4.5 V9.5 Q17.5 15.5 10 18.5 Q2.5 15.5 2.5 9.5 V4.5 Z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 6 L15 6 M5 9.5 L15 9.5 M6 13 L14 13" stroke="currentColor" stroke-width="1.8"/>',
  dd: '<circle cx="10" cy="10" r="2" fill="currentColor"/><path d="M10 10 L6 3.2 A8 8 0 0 1 14 3.2 Z M10 10 L18 10 A8 8 0 0 1 14 16.9 Z M10 10 L6 16.9 A8 8 0 0 1 2 10 Z" fill="currentColor"/>',
  nitro: '<text x="10" y="13.5" text-anchor="middle" font-family="Arial,Helvetica" font-weight="bold" font-size="9" fill="currentColor">N₂O</text>',
  mine: '<ellipse cx="10" cy="12" rx="8" ry="4" fill="currentColor"/><rect x="7.5" y="5.5" width="5" height="5" rx="1" fill="currentColor"/>',
  flag: '<path d="M4 18 V2" stroke="currentColor" stroke-width="2"/><path d="M5 2.5 H17 L14 6.5 L17 10.5 H5 Z" fill="currentColor"/>',
  clock: '<circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 5 V10 L13.5 12" stroke="currentColor" stroke-width="2" fill="none"/>',
  fund: '<ellipse cx="10" cy="13" rx="8" ry="3.5" fill="currentColor"/><ellipse cx="10" cy="9.5" rx="8" ry="3.5" fill="currentColor" opacity=".75"/><ellipse cx="10" cy="6" rx="8" ry="3.5" fill="currentColor" opacity=".55"/>',
  person: '<circle cx="10" cy="5.5" r="3.6" fill="currentColor"/><path d="M3 18 Q3.5 10.5 10 10.5 Q16.5 10.5 17 18 Z" fill="currentColor"/>',
  skull: '<path d="M10 2 Q17 2 17 9 Q17 12 14.5 13.5 V16 H5.5 V13.5 Q3 12 3 9 Q3 2 10 2 Z" fill="currentColor"/><circle cx="7.2" cy="9" r="1.9" fill="#222"/><circle cx="12.8" cy="9" r="1.9" fill="#222"/>',
  chat: '<path d="M2 3 H18 V13 H8 L4 17 V13 H2 Z" fill="currentColor"/>',
  lock: '<rect x="4" y="9" width="12" height="9" rx="1.5" fill="currentColor"/><path d="M6.5 9 V6 Q6.5 2.5 10 2.5 Q13.5 2.5 13.5 6 V9" stroke="currentColor" stroke-width="2" fill="none"/>',
  gift: '<rect x="2.5" y="8" width="15" height="10" fill="currentColor"/><rect x="1.5" y="5.5" width="17" height="3.5" fill="currentColor"/><path d="M10 5.5 V18" stroke="#c33" stroke-width="2"/><path d="M10 5.5 Q6 0 4.5 3.5 Q4 5.5 10 5.5 Q16 5.5 15.5 3.5 Q14 0 10 5.5" fill="none" stroke="#c33" stroke-width="1.5"/>',
  exit: '<path d="M8 3 H3 V17 H8" stroke="currentColor" stroke-width="2" fill="none"/><path d="M7 10 H17 M13 6 L17 10 L13 14" stroke="currentColor" stroke-width="2" fill="none"/>',
  play: '<path d="M5 3 L16 10 L5 17 Z" fill="currentColor"/>',
};
export function icon(name, size = 16) { return svg(20, 20, I[name] || '', 'i-' + name).replace('width="20" height="20"', `width="${size}" height="${size}"`); }
export const SUPPLY_ICON = { medkit: 'medkit', da: 'da', dd: 'dd', nitro: 'nitro', mine: 'mine' };
