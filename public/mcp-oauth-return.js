(() => {
  const callback = new URLSearchParams(location.search);
  history.replaceState(null, '', location.pathname);
  const params = new URLSearchParams();
  for (const key of ['state', 'code', 'iss', 'error']) {
    const value = callback.get(key);
    if (value && value.length <= 4096) params.set(key, value);
  }
  if (!params.has('state')) return;
  const androidLink = document.getElementById('mcp-app-return');
  if (androidLink) {
    androidLink.setAttribute('href', `aicodezero://mcp-oauth/callback?${params}`);
    androidLink.hidden = false;
  } else if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('appblips-mcp-oauth');
    channel.postMessage(params.toString());
    channel.close();
  }
})();
