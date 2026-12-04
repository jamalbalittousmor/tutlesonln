// Top navigation (v3): logo, «Бой» / «Ангар», call sign with rank, settings / sound / help / fullscreen / exit.
import { el } from '../core/util.js';
import { icon, rankIcon } from './icons.js';
import { openHelp, openName, confirmBox } from './windows.js';
import { audio } from '../core/audio.js';

export class Shell {
  constructor(app, root) {
    this.app = app;
    const click = (fn) => () => { audio.play('click', { ui: true, vol: 0.45 }); fn(); };
    const tab = (k, ic, label, fn) => { const b = el('button', { class: 'nav-tab', 'data-k': k, onclick: click(fn) }, el('span', { html: icon(ic, 16) }), label); return b; };
    const ib = (ic, title, fn) => el('button', { class: 'icon-btn', title, onclick: click(fn) }, el('span', { html: icon(ic, 17) }));
    this.tabs = [tab('play', 'battles', 'Бой', () => app.goPlay()), tab('hangar', 'garage', 'Ангар', () => app.goHangar()), tab('net', 'battles', 'Сеть', () => app.goNet())];
    this.me = el('button', { class: 'me', title: 'Сменить позывной', onclick: click(() => openName(app, false)) });
    this.bSound = ib(audio.muted ? 'mute' : 'sound', 'Звук', () => { audio.setMuted(!audio.muted); this.bSound.innerHTML = icon(audio.muted ? 'mute' : 'sound', 17); });
    this.root = el('div', { id: 'shell' },
      el('div', { class: 'logo' }, el('b', {}, 'ТАНКИ'), el('span', {}, '2011')),
      el('nav', {}, ...this.tabs),
      el('div', { class: 'sp' }),
      this.me,
      ib('gear', 'Настройки', () => app.openSettings()),
      this.bSound,
      ib('help', 'Управление', () => openHelp()),
      ib('full', 'Полный экран (F11)', () => app.toggleFullscreen()),
      ib('exit', 'Выход', () => confirmBox('Выход', 'Закрыть игру?', 'Выйти', () => app.quit())));
    root.append(this.root);
    app.profile.on('change', () => this.refresh());
    this.refresh();
  }
  refresh() {
    const p = this.app.profile;
    this.me.replaceChildren(el('span', { class: 'rk', html: rankIcon(p.rank, 24) }), el('span', { class: 'nm' }, p.name));
  }
  setMode(m) { for (const t of this.tabs) t.classList.toggle('on', t.dataset.k === m); }
}
