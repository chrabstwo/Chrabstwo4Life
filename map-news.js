/* Private map publication notifications, one timer per tab. */
window.startMapNews = function ({host, userId, read, onRevision, onRevisions, onLocate, onError}) {
    const duration = 30000, maxVisible = 5;
    const activeInterval = 60000, backgroundInterval = 5 * 60000;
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

    let audio = null, audioNext = 0, pendingSounds = 0, soundRequested = false;
    const Context = window.AudioContext || window.webkitAudioContext;
    function beep() {
        if (audio?.state !== 'running') return false;
        try {
            const tone = audio.createOscillator();
            const volume = audio.createGain();
            const start = Math.max(audio.currentTime + 0.015,audioNext);
            tone.type = 'sine'; tone.frequency.value = 880;
            volume.gain.setValueAtTime(0.0001,start);
            volume.gain.exponentialRampToValueAtTime(0.96,start+0.012);
            volume.gain.exponentialRampToValueAtTime(0.0001,start+0.19);
            tone.connect(volume); volume.connect(audio.destination);
            tone.start(start); tone.stop(start+0.2);
            tone.onended = () => { tone.disconnect(); volume.disconnect(); };
            audioNext = start+0.25;
            return true;
        } catch { return false; }
    }
    async function unlockSound() {
        soundRequested = true;
        try {
            if (!Context) return;
            audio ??= new Context();
            if (audio.state !== 'running') await audio.resume();
            while (pendingSounds && beep()) pendingSounds--;
        } catch { /* The browser may require another direct interaction. */ }
    }
    function onGesture() {
        if (audio?.state !== 'running' || pendingSounds) void unlockSound();
    }
    document.addEventListener('click',onGesture,{capture:true,passive:true});
    document.addEventListener('keydown',onGesture,{capture:true});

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
                void Promise.resolve(onLocate(item)).catch(() => {});
            };
            const progress = document.createElement('i');
            progress.className = 'map-news-timer';
            progress.setAttribute('aria-hidden','true');
            progress.style.setProperty('--news-start',String(item.remaining/duration));
            progress.style.setProperty('--news-duration',`${item.remaining}ms`);
            const text = document.createElement('div');
            text.append(title);
            if (typeof item.authorDisplayName === 'string' && item.authorDisplayName.trim()) {
                const author = document.createElement('small');
                author.className = 'map-news-author';
                author.textContent = item.authorDisplayName.trim().slice(0,100);
                text.append(author);
            }
            card.append(text,locate,progress); host.append(card);
        }
        activeSince = performance.now();
        displayTimer = setTimeout(() => { updateTime(); render(); },Math.max(1,Math.ceil(Math.min(...queue.slice(0,maxVisible).map(item=>item.remaining)))));
        persist();
    }
    function activityChanged() {
        const next = !document.hidden && document.hasFocus();
        if (next === active) return;
        updateTime(); active = next; render();
        if (active) {
            if (soundRequested && (audio?.state !== 'running' || pendingSounds)) void unlockSound();
            void poll();
        } else schedulePoll();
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
            if (!beep()) pendingSounds = Math.min(pendingSounds+1,5);
        }
        if (changed) {
            if (pendingSounds && soundRequested) void unlockSound();
            render();
        }
    }
    let pollTimer, inFlight = false, stopped = false;
    function schedulePoll() {
        clearTimeout(pollTimer);
        if (!stopped && !inFlight) pollTimer = setTimeout(poll,active ? activeInterval : backgroundInterval);
    }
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
            if (response.categoryRevisions && onRevisions) await onRevisions(response.categoryRevisions);
        } catch (error) {
            if ([401,403,404].includes(error?.status)) stopped = true;
            onError(error);
        } finally {
            inFlight = false;
            schedulePoll();
        }
    }
    render(); void poll();
    return {receive};
};
