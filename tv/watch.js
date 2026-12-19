// ТВ-плеєр «Дивлюсь» для кіберспорту: на весь екран офіційний плеєр площадки (Twitch / Kick / YouTube),
// а наша смуга з командами й рахунком з'являється на кілька секунд на старті й після кнопки пульта.
// ?k=twitch|kick|youtube &ch=канал &v=відео YouTube &t=назва &a=&b=команди &sa=&sb=рахунок &lg=турнір
(function () {
  const q = new URLSearchParams(location.search);
  const k = q.get('k') || '', ch = (q.get('ch') || '').trim(), v = (q.get('v') || '').trim(), host = location.hostname;
  const enc = encodeURIComponent;
  let src = '';
  if (k === 'twitch' && ch) src = `https://player.twitch.tv/?channel=${enc(ch)}&parent=${enc(host)}&autoplay=true&muted=false`;
  else if (k === 'kick' && ch) src = `https://player.kick.com/${enc(ch)}?autoplay=true&muted=false`;
  else if (k === 'youtube' && v) src = `https://www.youtube.com/embed/${enc(v)}?autoplay=1&rel=0`;
  else if (k === 'youtube' && ch) src = `https://www.youtube.com/embed/live_stream?channel=${enc(ch)}&autoplay=1&rel=0`;
  const bar = document.getElementById('bar');
  if (!src) { document.body.innerHTML = '<div class="err">Не вказано трансляцію. Відкрий її з «Кіберспорту» в Дивлюсь.</div>'; return; }
  const f = document.createElement('iframe');
  f.id = 'v'; f.src = src; f.allow = 'autoplay; fullscreen; encrypted-media'; f.allowFullscreen = true;
  document.body.insertBefore(f, bar);
  const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const a = q.get('a'), b = q.get('b'), sa = q.get('sa'), sb = q.get('sb');
  const name = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' }[k];
  bar.innerHTML = `<span class="logo">Дивлюсь</span><span class="live">LIVE</span>` +
    (a && b ? `<span class="vs"><span>${esc(a)}</span><span class="sc">${sa !== null && sa !== '' ? esc(sa) + ' : ' + esc(sb) : 'vs'}</span><span>${esc(b)}</span></span>` : `<span class="vs">${esc(q.get('t') || ch)}</span>`) +
    `<span class="sp"></span><span class="mut">${esc(q.get('lg') || '')}</span><span class="mut">${esc(q.get('t') || ch)} · ${name}</span>`;
  let tm = 0;
  const show = () => { bar.classList.remove('hide'); clearTimeout(tm); tm = setTimeout(() => bar.classList.add('hide'), 6000); };
  show();
  // будь-яка кнопка пульта / клавіатури показує смугу ще раз
  addEventListener('keydown', show);
  document.title = (a && b ? a + ' — ' + b : q.get('t') || ch) + ' · Дивлюсь';
})();
