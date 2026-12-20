/* Browser-side progress. The Worker retains its existing endpoints and event IDs. */
window.createMapProgress = function ({ storage, userId, eventId, base, cloud, onStatus, getToken = () => storage.getItem('discord_access_token'), fetcher = fetch, interval = 1150, runWrite = task => task() }) {
    const prefix = `chrabstwo_progress_v2:${userId}:${eventId}`;
    const ownerKey = `chrabstwo_legacy_owner:${eventId}`;
    const parse = (key, fallback) => { try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; } };
    const normalize = raw => {
        const items=[...new Set((Array.isArray(raw?.items) ? raw.items : []).map(String))].sort();
        const known=new Set(items);
        const sharedItems=[...new Set((Array.isArray(raw?.sharedItems)?raw.sharedItems:[]).map(String))].filter(id=>known.has(id)).sort();
        const sharedTransfers=[...new Set((Array.isArray(raw?.sharedTransfers)?raw.sharedTransfers:[]).map(String))].filter(id=>/^[1-9]\d{0,11}$/.test(id)).sort();
        return {
        items, ...(sharedItems.length?{sharedItems}:{}), ...(sharedTransfers.length?{sharedTransfers}:{}),
        niemam: Object.fromEntries(Object.entries(raw?.niemam || {}).filter(([k, value]) => /^\d+$/.test(k) && value === true).sort(([a], [b]) => a.localeCompare(b))),
        updatedAt: typeof raw?.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : null
        };
    };
    const same = (a, b) => JSON.stringify([a.items, a.niemam, a.sharedItems, a.sharedTransfers]) === JSON.stringify([b.items, b.niemam, b.sharedItems, b.sharedTransfers]);
    const empty = () => normalize({});
    let local = parse(prefix, null);
    let state = normalize(local);
    let remote = null;
    let mode = cloud ? 'loading' : 'local';
    let currentWrite = null, timer = null, lastWrite = 0;
    const notify = (next, detail) => { mode = next; onStatus(next, state, remote, detail, local); };
    const sameContent = (a, b) => a === null || b === null ? a === b : same(a, b);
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
    function reconcile(fresh) {
        remote = fresh;
        if (!local && remote) persist(remote);
        if (remote && same(state, remote)) notify('synced');
        else if (!remote && same(state, empty())) notify('ready');
        else notify('conflict');
    }
    async function init() {
        if (!cloud) { notify('local'); return; }
        try { reconcile(await read()); }
        catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się odczytać chmury.'); }
    }
    function update(next) {
        persist({ sharedItems:state.sharedItems, sharedTransfers:state.sharedTransfers, ...next, updatedAt: new Date().toISOString() });
        if (!cloud) { notify('local'); return; }
        if (['ready', 'synced', 'pending', 'saving'].includes(mode)) {
            if (mode !== 'saving') notify('pending');
            if (!currentWrite) schedule();
        } else if (mode === 'conflict') { reconcile(remote); }
        else if (mode === 'error') { notify('error', 'Postęp zachowano na tym urządzeniu.'); }
    }
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => void write(), Math.max(450, lastWrite + interval - Date.now()));
    }
    async function write(reviewed = false) {
        clearTimeout(timer);
        if (currentWrite) return currentWrite;
        const snapshot = state;
        const operations = async () => {
            notify('saving');
            try {
                if (!reviewed) {
                    const beforeWrite = await read();
                    if (!sameContent(remote, beforeWrite) || (beforeWrite && same(state, beforeWrite))) {
                        reconcile(beforeWrite);
                        return mode !== 'conflict';
                    }
                    // Only the cloud timestamp changed. Use the newest revision for the POST.
                    remote = beforeWrite;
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
                if (error.status === 409) {
                    try {
                        const prior = remote;
                        const fresh = await read();
                        if (sameContent(prior, fresh) && !(fresh && same(state, fresh))) {
                            remote = fresh;
                            notify('error', 'Chmura nie przyjęła zapisu. Postęp zachowano lokalnie.');
                        } else reconcile(fresh);
                        return mode === 'synced' || mode === 'ready';
                    } catch (readError) { notify('error', readError.status === 401 ? readError.message : 'Nie udało się sprawdzić zapisu w chmurze.'); }
                } else notify('error', `Zapisano lokalnie; chmura: ${error.message}`);
                return false;
            } finally { currentWrite = null; }
        };
        currentWrite = runWrite(operations);
        return currentWrite;
    }
    async function review() {
        if (!cloud || !['conflict', 'error'].includes(mode)) return null;
        try {
            reconcile(await read());
            return mode === 'conflict' ? { local, remote } : null;
        } catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się odczytać chmury. Postęp lokalny jest zachowany.'); return null; }
    }
    async function chooseLocal(reviewed) {
        if (!cloud || mode !== 'conflict') return false;
        try {
            const fresh = await read();
            reconcile(fresh);
            if (mode !== 'conflict') return true;
            if (!sameContent(fresh, reviewed)) return false;
            return await write(true);
        } catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się sprawdzić aktualnej wersji w chmurze.'); return false; }
    }
    async function chooseRemote(reviewed) {
        if (!cloud || mode !== 'conflict' || !reviewed) return false;
        try {
            const fresh = await read();
            reconcile(fresh);
            if (mode !== 'conflict') return true;
            if (!sameContent(fresh, reviewed)) return false;
            if (local && !same(local, fresh)) storage.setItem(`${prefix}:backup:${Date.now()}`, JSON.stringify(local));
            persist(fresh);
            notify('synced');
            return true;
        } catch (error) { notify('error', error.status === 401 ? error.message : 'Nie udało się pobrać aktualnego zapisu z chmury.'); return false; }
    }
    function importLegacy() {
        const value = legacy();
        if (!value || busy()) return false;
        if (local && !same(local, value)) storage.setItem(`${prefix}:backup:${Date.now()}`, JSON.stringify(local));
        storage.setItem(ownerKey, String(userId));
        persist(value);
        if (cloud && mode !== 'error') reconcile(remote);
        else notify(cloud ? 'error' : 'local', cloud ? 'Dawny zapis wczytano lokalnie.' : undefined);
        return true;
    }
    function busy() { return ['loading', 'pending', 'saving'].includes(mode); }
    async function flush() {
        if (currentWrite) await currentWrite;
        if (mode === 'pending') await write();
    }
    return { init, update, flush, review, chooseLocal, chooseRemote, importLegacy, legacy, busy, current: () => state, canAutoTransfer: () => ['ready','synced'].includes(mode), canReview: () => cloud && ['conflict', 'error'].includes(mode), unsent: () => ['pending', 'saving', 'conflict', 'error'].includes(mode) };
};
