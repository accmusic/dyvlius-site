// Запасний мультиперегляд «Дивлюсь» на звичайній https-сторінці: тут Twitch, Kick і YouTube
// працюють так, як вони самі це дозволяють, без жодних обхідних прийомів.
// Список трансляцій приходить у хеші адреси: #[{"kind":"twitch","ch":"esl_dota2","title":"…"},…]
(function () {
  const g = document.getElementById('g');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let list = [];
  try { list = JSON.parse(decodeURIComponent(location.hash.slice(1)) || '[]'); } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  list = list.slice(0, 4).filter((it) => it && typeof it === 'object');
  const host = location.hostname;
  const enc = encodeURIComponent;
  function src(it, muted) {
    if (it.kind === 'twitch' && it.ch) return `https://player.twitch.tv/?channel=${enc(it.ch)}&parent=${enc(host)}&autoplay=true&muted=${muted}`;
    if (it.kind === 'kick' && it.ch) return `https://player.kick.com/${enc(it.ch)}?autoplay=true&muted=${muted}`;
    if (it.kind === 'youtube' && it.vid) return `https://www.youtube.com/embed/${enc(it.vid)}?autoplay=1&mute=${muted ? 1 : 0}`;
    if (it.kind === 'youtube' && it.ch) return `https://www.youtube.com/embed/live_stream?channel=${enc(it.ch)}&autoplay=1&mute=${muted ? 1 : 0}`;
    return '';
  }
  const ico = (k) => ({ twitch: '🟣', youtube: '▶️', kick: '🟢' }[k] || '🔗');
  if (!list.length) { g.className = 'n1'; g.innerHTML = '<div class="empty">Нічого не вибрано. Додай трансляції в розділі «Кіберспорт» у Дивлюсь.</div>'; }
  else {
    g.className = 'n' + list.length;
    g.innerHTML = list.map((it, i) => {
      const s = src(it, i !== 0);
      return `<section>${s ? `<iframe src="${esc(s)}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe>` : '<div class="empty">Цю трансляцію не можна вбудувати</div>'}<div class="bar"><span>${ico(it.kind)} ${esc(it.title || it.ch || '')}</span></div></section>`;
    }).join('');
  }
  document.getElementById('full').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}));
})();
