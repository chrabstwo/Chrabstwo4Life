/* Private map publication notifications, one timer per tab. */
window.startMapNews = function ({host, userId, read, onRevision, onLocate, onError}) {
    const duration = 10000, maxVisible = 5;
    const key = `chrabstwo_map_news_v1:${userId}`;
    const idPattern = /^[1-9]\d{0,11}$/;
    const categoryPattern = /^[a-z][a-z0-9_-]{1,47}$/;
    const validItem = item => item && typeof item.id === 'string' && idPattern.test(item.id) &&
        typeof item.categoryId === 'string' && categoryPattern.test(item.categoryId) &&
        typeof item.categoryTitle === 'string' && Number.isSafeInteger(item.number) && item.number > 0;
    let since = 0, queue = [], seen = new Set();
    try {
        const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
        if (Number.isFinite(saved?.since) && saved.since > 0) since = saved.since;
        if (Array.isArray(saved?.seen)) seen = new Set(saved.seen.filter(id => typeof id === 'string').slice(-2000));
        if (Array.isArray(saved?.queue)) queue = saved.queue.filter(item => validItem(item) && item.remaining > 0 && item.remaining <= duration && Date.now()-item.at < 86400000).slice(0,300);
    } catch { /* Notifications still work with no session storage. */ }
    function persist() {
        try { sessionStorage.setItem(key, JSON.stringify({since,seen:[...seen],queue})); }
        catch { /* Some browsers restrict tab storage. */ }
    }

    let audio = null, audioNext = 0;
    function unlockSound() {
        try {
            const Context = window.AudioContext || window.webkitAudioContext;
            if (!Context) return;
            audio ??= new Context();
            if (audio.state === 'suspended') void audio.resume().catch(() => {});
        } catch { /* Browser audio is optional. */ }
    }
    function beep() {
        if (audio?.state !== 'running') return;
        try {
            const tone = audio.createOscillator();
            const volume = audio.createGain();
            const start = Math.max(audio.currentTime + 0.015,audioNext);
            tone.type = 'sine'; tone.frequency.value = 880;
            volume.gain.setValueAtTime(0.0001,start);
            volume.gain.exponentialRampToValueAtTime(0.055,start+0.02);
            volume.gain.exponentialRampToValueAtTime(0.0001,start+0.12);
            tone.connect(volume); volume.connect(audio.destination);
            tone.start(start); tone.stop(start+0.125);
            tone.onended = () => { tone.disconnect(); volume.disconnect(); };
            audioNext = start+0.2;
        } catch { /* The toast remains available if audio cannot play. */ }
    }
    document.addEventListener('pointerdown',unlockSound,{passive:true});
    document.addEventListener('keydown',unlockSound);

    let active = !document.hidden && document.hasFocus();
    let activeSince = null, displayTimer;
    function updateTime() {
        if (activeSince === null) return;
        const elapsed = Math.max(0,performance.now()-activeSince);
        activeSince = null;
        for (const item of queue.slice(0,maxVisible)) item.remaining -= elapsed;
        queue = queue.filter(item => item.remaining > 0);
    }
    function render() {
        clearTimeout(displayTimer);
        host.replaceChildren();
        host.hidden = !active || !queue.length;
        if (host.hidden) { persist(); return; }
        for (const item of queue.slice(0,maxVisible)) {
            const card = document.createElement('div');
            card.className = 'map-news-card';
            const title = document.createElement('strong'); title.textContent = `Nowa znajdźka #${item.number}`;
            const locate = document.createElement('button');
            locate.type = 'button'; locate.className = 'map-news-locate';
            locate.setAttribute('aria-label',`Pokaż znajdźkę ${item.number} na mapie (${item.categoryTitle})`);
            locate.title = 'Pokaż na mapie';
            locate.innerHTML = '<svg viewBox="0 0 384 512" aria-hidden="true"><path d="M172.268 501.67C26.97 291.031 0 269.413 0 192 0 85.961 85.961 0 192 0s192 85.961 192 192c0 77.413-29.93 99.031-172.268 309.67a24 24 0 0 1-39.464 0zM192 272c44.183 0 80-35.817 80-80s-35.817-80-80-80-80 35.817-80 80 35.817 80 80 80z"/></svg>';
            locate.onclick = () => {
                updateTime(); queue = queue.filter(candidate => candidate !== item); render();
                void Promise.resolve(onLocate(item)).catch(() => {});
            };
            const progress = document.createElement('i');
            progress.className = 'map-news-timer';
            progress.setAttribute('aria-hidden','true');
            progress.style.setProperty('--news-start',String(item.remaining/duration));
            progress.style.setProperty('--news-duration',`${item.remaining}ms`);
            card.append(title,locate,progress); host.append(card);
        }
        activeSince = performance.now();
        displayTimer = setTimeout(() => { updateTime(); render(); },Math.max(1,Math.ceil(Math.min(...queue.slice(0,maxVisible).map(item=>item.remaining)))));
        persist();
    }
    function activityChanged() {
        const next = !document.hidden && document.hasFocus();
        if (next === active) return;
        updateTime(); active = next; render();
        if (active) void poll();
    }
    document.addEventListener('visibilitychange',activityChanged);
    window.addEventListener('focus',activityChanged);
    window.addEventListener('blur',activityChanged);
    window.addEventListener('pagehide',() => { updateTime(); active = false; render(); });
    window.addEventListener('pageshow',activityChanged);

    function receive(batches) {
        let changed = false;
        for (const batch of batches) {
            if (typeof batch?.id !== 'string' || seen.has(batch.id) || !Number.isFinite(batch.at) || !Array.isArray(batch.items)) continue;
            const items = batch.items.filter(validItem);
            if (!items.length) continue;
            if (!changed) updateTime();
            changed = true;
            seen.add(batch.id);
            if (seen.size > 2000) seen.delete(seen.values().next().value);
            queue.push(...items.map(item => ({...item,at:batch.at,remaining:duration})));
            queue = queue.slice(0,300);
            beep();
        }
        if (changed) render();
    }
    let pollTimer, inFlight = false, stopped = false;
    async function poll() {
        if (inFlight || stopped) return;
        clearTimeout(pollTimer); inFlight = true;
        try {
            const response = await read(since);
            if (response === null) { stopped = true; return; }
            if (!Number.isFinite(response?.now) || !Array.isArray(response.batches)) return;
            if (!since) { since = response.now; persist(); }
            else receive(response.batches);
            if (typeof response.currentRevision === 'string') await onRevision(response.currentRevision);
        } catch (error) {
            if ([401,403,404].includes(error?.status)) stopped = true;
            onError(error);
        } finally {
            inFlight = false;
            if (!stopped) pollTimer = setTimeout(poll,active ? 15000 : 30000);
        }
    }
    render(); void poll();
    return {receive};
};
