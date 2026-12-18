/* Browser-side progress. The Worker retains its existing endpoints and event IDs. */
window.createMapProgress = function ({ storage, userId, eventId, base, cloud, onStatus, getToken = () => storage.getItem('discord_access_token'), fetcher = fetch, interval = 1150 }) {
    const prefix = `chrabstwo_progress_v2:${userId}:${eventId}`;
    const ownerKey = `chrabstwo_legacy_owner:${eventId}`;
    const parse = (key, fallback) => { try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; } };
    const normalize = raw => ({
        items: [...new Set((Array.isArray(raw?.items) ? raw.items : []).map(String))].sort(),
        niemam: Object.fromEntries(Object.entries(raw?.niemam || {}).filter(([k, value]) => /^\d+$/.test(k) && value === true).sort(([a], [b]) => a.localeCompare(b))),
        updatedAt: typeof raw?.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : null
    });
    const same = (a, b) => JSON.stringify([a.items, a.niemam]) === JSON.stringify([b.items, b.niemam]);
    const empty = () => normalize({});
    let local = parse(prefix, null);
    let state = normalize(local);
    let remote = null;
    let mode = cloud ? 'loading' : 'local';
    let currentWrite = null, timer = null, lastWrite = 0;
    const notify = (next, detail) => { mode = next; onStatus(next, state, remote, detail); };
    function persist(next) {
        const normalized = normalize(next);
        storage.setItem(prefix, JSON.stringify(normalized));
        local = normalized;
        state = normalized;
    }
    function legacy() {
        const owner = storage.getItem(ownerKey);
        if (!['dynie2026', 'cukierki2026'].includes(eventId) || owner) return null;
        const oldKeys = eventId === 'dynie2026' ? ['chrabstwo_zebrane_dynie_dynie2026', 'chrabstwo_zebrane_dynie'] : ['chrabstwo_zebrane_dynie_cukierki2026', 'zebrane_cukierki_2026'];
        const key = `chrabstwo_zebrane_${eventId}`;
        const selected = [key, ...oldKeys].find(k => storage.getItem(k) !== null);
        const value = normalize({ items: selected ? parse(selected, []) : [], niemam: parse(`chrabstwo_niemam_${eventId}`, {}), updatedAt: storage.getItem(`chrabstwo_meta_${eventId}`) });
        return (value.items.length || Object.keys(value.niemam).length) ? value : null;
    }
    const endpoint = action => `${base}/members/event/${encodeURIComponent(eventId)}/${action}`;
    const signInError = 'Sesja Discord wygasła. Zaloguj się ponownie.';
    const conflictError = '⚠ Chmura ma inną wersję · porównaj zapisy';
    async function request(url, options) {
        const token = getToken();
        if (!token) throw Object.assign(new Error(signInError), { status: 401 });
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetcher(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', ...options,
                headers: { ...options?.headers, Authorization: `Bearer ${token}` }, signal: controller.signal });
            if (!response.ok) throw Object.assign(new Error(response.status === 401 ? signInError : `HTTP ${response.status}`), { status: response.status });
            return await response.json();
        } finally { clearTimeout(deadline); }
    }
    async function read() {
        const data = await request(endpoint('read'));
        if (data?.exists === false) return null;
        if (data?.exists !== true || !Array.isArray(data.items)) throw new Error('Nieprawidłowa odpowiedź chmury');
        return normalize(data);
    }
    async function init() {
        if (!cloud) { notify('local'); return; }
        try {
            remote = await read();
            if (!local && remote) { persist(remote); notify('synced'); }
            else if (remote && same(state, remote)) { notify('synced'); }
            else if (!remote && same(state, empty())) { notify('ready'); }
            else { notify('conflict'); }
        } catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się odczytać chmury'); }
    }
    function update(next) {
        persist({ ...next, updatedAt: new Date().toISOString() });
        if (!cloud) { notify('local'); return; }
        if (['ready', 'synced', 'pending', 'saving'].includes(mode)) {
            if (mode !== 'saving') notify('pending');
            if (!currentWrite) schedule();
        } else { notify('conflict'); }
    }
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => void write(), Math.max(450, lastWrite + interval - Date.now()));
    }
    const remoteMatches = (a, b) => a === null || b === null ? a === b : same(a, b) && a.updatedAt === b.updatedAt;
    async function write(reviewed = false) {
        clearTimeout(timer);
        if (currentWrite) return currentWrite;
        const snapshot = state;
        const operations = async () => {
            notify('saving');
            try {
                if (!reviewed) {
                    const beforeWrite = await read();
                    if (!remoteMatches(remote, beforeWrite)) {
                        remote = beforeWrite;
                        notify('conflict', conflictError);
                        return false;
                    }
                }
                lastWrite = Date.now();
                const result = await request(endpoint('write'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...snapshot, expectedUpdatedAt: remote?.updatedAt ?? null }) });
                if (result?.success !== true || !Array.isArray(result.items)) throw new Error('Nieprawidłowa odpowiedź chmury');
                remote = normalize(result);
                if (state === snapshot) { persist(remote); notify('synced'); }
                else { notify('pending'); schedule(); }
                return true;
            } catch (error) {
                if (error.status === 409) notify('conflict', conflictError);
                else notify('error', `Zapisano lokalnie; chmura: ${error.message}`);
                return false;
            } finally { currentWrite = null; }
        };
        currentWrite = operations();
        return currentWrite;
    }
    async function refresh() { return read(); }
    async function chooseLocal(reviewed) {
        if (!cloud || busy()) return false;
        try {
            remote = await read();
            if ((remote === null) !== (reviewed === null) || (remote && (!same(remote, reviewed) || remote.updatedAt !== reviewed.updatedAt))) {
                notify('conflict', 'Zapis chmurowy zmienił się. Sprawdź ponownie obie wersje.');
                return false;
            }
            return await write(true);
        } catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się sprawdzić aktualnej wersji w chmurze'); return false; }
    }
    function chooseRemote(reviewed) {
        if (!cloud || busy() || !reviewed) return false;
        if (local && !same(local, reviewed)) storage.setItem(`${prefix}:backup:${Date.now()}`, JSON.stringify(local));
        persist(reviewed);
        remote = reviewed;
        notify('synced');
        return true;
    }
    function importLegacy() {
        const value = legacy();
        if (!value || busy()) return false;
        if (local && !same(local, value)) storage.setItem(`${prefix}:backup:${Date.now()}`, JSON.stringify(local));
        storage.setItem(ownerKey, String(userId));
        persist(value);
        notify(cloud ? 'conflict' : 'local');
        return true;
    }
    function busy() { return ['loading', 'pending', 'saving'].includes(mode); }
    return { init, update, refresh, chooseLocal, chooseRemote, importLegacy, legacy, busy, current: () => state, unsent: () => ['pending', 'saving', 'conflict', 'error'].includes(mode) };
};
