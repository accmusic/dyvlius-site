// Обгортка плеєра Twitch для «Дивлюсь».
// Twitch пускає свій плеєр лише на звичайні https-сайти (параметр parent), тому розширення
// вставляє цю сторінку, а вона вже показує офіційний плеєр Twitch з усім, що в ньому є (і рекламою теж).
// Керування з батьківської сторінки через postMessage: {dy:'mute', v:true|false}, {dy:'vol', v:0..1},
// {dy:'play'}, {dy:'pause'}, {dy:'quality', v:'720p60'}. Стан плеєра надсилається назад як {dy:'tw', ev:'state', ...}.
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
  // controls=false: штатний параметр плеєра Twitch, ховає їхні кнопки й плашку з назвою (керуємо своїми кнопками)
  if (q.get('controls') === 'false') opt.controls = false;
  const p = new Twitch.Player('p', opt);
  const E = Twitch.Player;
  p.addEventListener(E.READY, () => tell('ready'));
  p.addEventListener(E.PLAYING, () => tell('playing'));
  p.addEventListener(E.PLAY, () => tell('play'));
  p.addEventListener(E.PAUSE, () => tell('pause'));
  p.addEventListener(E.OFFLINE, () => tell('offline'));
  p.addEventListener(E.ONLINE, () => tell('online'));

  // стан для наших кнопок: пауза, звук, якість (раз на 1,5 с і після кожної події)
  let last = '';
  function state(force) {
    try {
      const q = (p.getQualities() || []).map((x) => ({ id: x.group || x.name, name: x.name || x.group })).filter((x) => x.id);
      // реальна затримка до стрімера (секунди), якщо плеєр її віддає
      let lat = null; try { const ps = p.getPlaybackStats && p.getPlaybackStats(); if (ps && ps.hlsLatencyBroadcaster != null) lat = Math.round(+ps.hlsLatencyBroadcaster * 10) / 10; } catch (e) {}
      const st = { paused: p.isPaused(), muted: p.getMuted(), volume: p.getVolume(), quality: p.getQuality(), qualities: q, lat };
      const k = JSON.stringify(st);
      if (force || k !== last) { last = k; tell('state', st); }
    } catch (e) {}
  }
  setInterval(state, 1500);
  [E.READY, E.PLAYING, E.PLAY, E.PAUSE].forEach((ev) => p.addEventListener(ev, () => setTimeout(() => state(true), 300)));
  if (E.PLAYBACK_BLOCKED) p.addEventListener(E.PLAYBACK_BLOCKED, () => tell('blocked'));

  addEventListener('message', (e) => {
    const d = e.data; if (!d || typeof d !== 'object') return;
    try {
      if (d.dy === 'mute') { p.setMuted(!!d.v); if (!d.v && p.getVolume() === 0) p.setVolume(0.5); }
      if (d.dy === 'vol') p.setVolume(Math.max(0, Math.min(1, +d.v || 0)));
      if (d.dy === 'play') p.play();
      if (d.dy === 'pause') p.pause();
      if (d.dy === 'quality' && d.v) p.setQuality(String(d.v));
      if (d.dy === 'state') state(true);
      // «Догнати ефір»: перезапуск каналу ставить плеєр на живий край
      // живий потік після паузи Twitch продовжує з живого краю
      if (d.dy === 'live') { p.pause(); setTimeout(() => { try { p.play(); } catch (e) {} }, 400); }
      setTimeout(() => state(true), 250);
    } catch (err) { tell('error', { why: String(err) }); }
  });
})();
