// Офіційні вбудовування Twitch (чат каналу і кліп) для «Дивлюсь»: parent — цей сайт, як вимагає Twitch.
(function () {
  const q = new URLSearchParams(location.search), f = document.getElementById('f'), host = encodeURIComponent(location.hostname);
  const ch = (q.get('channel') || '').replace(/[^a-zA-Z0-9_]/g, ''), clip = (q.get('clip') || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (/chat\.html$/.test(location.pathname) && ch) f.src = `https://www.twitch.tv/embed/${ch}/chat?parent=${host}&darkpopout`;
  if (/clip\.html$/.test(location.pathname) && clip) f.src = `https://clips.twitch.tv/embed?clip=${clip}&parent=${host}&autoplay=true`;
})();
