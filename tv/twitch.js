// Обгортка плеєра Twitch для «Дивлюсь».
// Twitch пускає свій плеєр лише на звичайні https-сайти (параметр parent), тому розширення
// вставляє цю сторінку, а вона вже показує офіційний плеєр Twitch з усім, що в ньому є (і рекламою теж).
// Керування з батьківської сторінки через postMessage: {dy:'mute', v:true|false}, {dy:'vol', v:0..1}.
// Назад батьківській сторінці: {dy:'tw', ev:'ready'|'playing'|'offline'|'online'|'pause'|'error'}.
(function () {
  const q = new URLSearchParams(location.search);
  const channel = (q.get('channel') || '').trim();
  const video = (q.get('video') || '').trim();
  const muted = q.get('muted') !== 'false';
  const tell = (ev, extra) => { try { parent.postMessage(Object.assign({ dy: 'tw', ev, channel }, extra || {}), '*'); } catch (e) {} };
  const msg = (t) => { const m = document.getElementById('msg'); m.textContent = t; m.style.display = 'grid'; };

  if (!channel && !video) { msg('Не вказано канал Twitch'); tell('error', { why: 'no-channel' }); return; }
  if (!window.Twitch || !Twitch.Player) { msg('Не вдалося завантажити плеєр Twitch'); tell('error', { why: 'no-sdk' }); return; }

  const opt = { width: '100%', height: '100%', parent: [location.hostname], autoplay: true, muted };
  if (video) opt.video = video; else opt.channel = channel;
  const p = new Twitch.Player('p', opt);
  const E = Twitch.Player;
  p.addEventListener(E.READY, () => tell('ready'));
  p.addEventListener(E.PLAYING, () => tell('playing'));
  p.addEventListener(E.PLAY, () => tell('play'));
  p.addEventListener(E.PAUSE, () => tell('pause'));
  p.addEventListener(E.OFFLINE, () => tell('offline'));
  p.addEventListener(E.ONLINE, () => tell('online'));

  addEventListener('message', (e) => {
    const d = e.data; if (!d || typeof d !== 'object') return;
    try {
      if (d.dy === 'mute') { p.setMuted(!!d.v); if (!d.v && p.getVolume() === 0) p.setVolume(0.5); }
      if (d.dy === 'vol') p.setVolume(Math.max(0, Math.min(1, +d.v || 0)));
      if (d.dy === 'play') p.play();
      if (d.dy === 'pause') p.pause();
    } catch (err) { tell('error', { why: String(err) }); }
  });
})();
