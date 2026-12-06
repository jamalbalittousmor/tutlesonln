// App boundary: owns subscriptions, async loading and the background host clock.
import { net } from './session.js';
import { BattleSync } from './battleNet.js';
import { clone } from './protocol.js';
import { input } from '../core/input.js';
import { profile } from '../core/profile.js';
import { settings } from '../core/settings.js';
import { closeTopWindow, toast } from '../ui/windows.js';

export class NetworkController {
  constructor(app) {
    this.app = app; this.epoch = 0; this.sync = null; this.matchId = null; this.lastTick = 0;
    net.configure({ maps: app.man.maps, paints: [...app.man.paints, ...app.man.holidayPaints] });
    net.setIdentity({ name: profile.name, loadout: profile.loadout(), rank: profile.rank,
      manualAim: settings.get('cMode') !== 'keyboard' });
    this.offs = [net.on('enter', match => this.enter(match)), net.on('closed', reason => this.closed(reason)),
      net.on('matchChanged', () => {
        ++this.epoch; this.stopClock(); this.sync?.dispose(); this.sync = null;
        app.cancelBattleLoad();
        if (app.battle?.cfg.net) app.leaveBattle(true, false, true); this.matchId = null; app.setMode('net');
      }),
      net.on('notice', message => toast(message, 5000)),
      net.on('change', () => {
        if (net.isHost && net.match && this.matchId !== net.match.id && !net.localJoined && !net.entering) net.enterMatch();
        if (net.state === 'idle' && (this.sync || this.app.battle?.cfg.net)) this.closed();
      }),
      net.on('chat', m => {
        const b = app.battle; if (!b?.cfg.net) return;
        const who = b.tanks.find(t => t.netPeer === m.peerId) || { name: m.from, team: null };
        b.emit('chat', { who, text: m.text, team: m.team });
      })];
    this.visibility = () => { input.clear(); this.lastTick = performance.now(); };
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', () => net.suspend());
  }
  async enter(match) {
    if (this.sync && this.matchId === match.id && net.isHost) {
      await net.markLoaded(match.id); this.resume(); return;
    }
    const epoch = ++this.epoch; this.matchId = match.id;
    while (closeTopWindow()) { /* close registered windows, preserving their cleanup */ }
    const cfg = { ...clone(match.cfg), net: { ...clone(match.cfg.net), matchId: match.id, myPeerId: net.selfId,
      isClient: !net.isHost, players: clone(match.players), bots: clone(match.bots) } };
    const ownMatch = net.match?.id === match.id;
    if (!ownMatch) return;
    let ready;
    try {
      // Guests may ask to enter while the host is loading. Admit only after its world exists.
      if (net.isHost) net.onEnterPlayer = async player => {
        await this.loadingReady; if (epoch !== this.epoch || !this.sync) throw new Error('Хост вышел из боя'); await this.sync.addPlayer(player);
      };
      this.loadingReady = new Promise(resolve => { ready = resolve; });
      const b = await this.app.startBattle(cfg);
      if (epoch !== this.epoch || net.state !== 'lobby') { if (b && this.app.battle === b) this.app.leaveBattle(true, false, true); ready(); return; }
      if (!b) throw new Error('Не удалось загрузить сетевой бой');
      this.sync = new BattleSync(b, net);
      if (net.isHost) {
        // Roster may have grown while assets were loading; stable IDs allow incremental admission.
        for (const card of net.match.players) if (!this.sync.find(card.netId)) await this.sync.addPlayer(card);
      }
      ready();
      await net.markLoaded(match.id); this.startClock();
      b.centerMessage('B — техника · Esc — лобби и меню · Enter — чат', '#e8f5c8', 5);
    } catch (e) {
      ready?.();
      this.loadingReady = Promise.resolve();
      if (epoch === this.epoch) { this.app.cancelBattleLoad(); this.app.leaveBattle(true, false, true); net.entering = false;
        if (net.isHost) net.finishMatch(); else await net.exitMatch(); this.app.setMode('net'); toast(e.message, 6000); }
    }
  }
  startClock() {
    if (this.worker || !net.isHost) return;
    const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0), 16)'], { type: 'text/javascript' }));
    this.worker = new Worker(url); URL.revokeObjectURL(url);
    this.lastTick = performance.now();
    this.worker.onmessage = () => {
      if (!document.hidden || this.app.manual || !this.app.battle || !net.isHost) return;
      const now = performance.now(); let elapsed = Math.min(1, Math.max(0, (now - this.lastTick) / 1000)); this.lastTick = now;
      input.enabled = false; input.clear();
      // Background worker messages can be batched by the browser. Consume elapsed
      // time in bounded physics frames instead of silently throwing away 90% of it.
      while (elapsed > 0.00001 && this.app.battle) { const dt = Math.min(0.05, elapsed); this.app.battle.frame(dt); elapsed -= dt; }
      input.endFrame();
    };
  }
  frame(now) { this.lastTick = now; }
  stopClock() { this.worker?.terminate(); this.worker = null; }
  async exit() {
    if (!net.localJoined && !net.entering) return;
    input.clear(); input.exitLock();
    if (net.isHost && this.sync) {
      await net.exitMatch(); this.app.hud.root.classList.add('hidden'); this.app.setMode('net'); input.captureGame = false; return;
    }
    ++this.epoch; this.stopClock(); this.sync?.dispose(); this.sync = null;
    this.app.cancelBattleLoad(); this.app.leaveBattle(true, false, true);
    await net.exitMatch(); this.app.setMode('net');
  }
  closed(reason) {
    ++this.epoch; this.stopClock(); this.sync?.dispose(); this.sync = null; this.matchId = null;
    this.app.cancelBattleLoad();
    if (this.app.battle?.cfg.net) this.app.leaveBattle(true, false, true);
    if (this.app.mode === 'loading') { this.app.loading.hide(); this.app.loadingBattle = false; }
    this.app.setMode('net'); if (reason) toast(reason, 6000);
  }
  returnLobby() {
    const b = this.app.battle;
    if (b?.cfg.net) { this.app.hud.closeChat(); this.app.hud.root.classList.add('hidden'); this.app.setMode('net'); input.captureGame = false; input.clear(); input.exitLock(); }
    else this.app.goNet();
  }
  resume() { if (this.app.battle?.cfg.net && net.localJoined) { this.app.setMode('battle'); this.app.hud.root.classList.remove('hidden'); input.captureGame = true; input.clear(); this.app.focusGame(); } }
}
