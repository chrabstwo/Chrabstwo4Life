/* Admin image validation and Worker transport. No GitHub credentials in the browser. */
window.mapAdminClient = (() => {
    const maxImage = 5 * 1024 * 1024;
    const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
    const guessType = bytes => {
        const at = (offset, pattern) => pattern.every((n, i) => bytes[offset + i] === n);
        if (at(0, [137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
        if (at(0, [255, 216, 255])) return 'image/jpeg';
        if (at(0, [82, 73, 70, 70]) && at(8, [87, 69, 66, 80])) return 'image/webp';
        return '';
    };
    async function checkFile(file) {
        if (!file?.size || file.size > maxImage) throw new Error('Zdjęcie musi mieć nie więcej niż 5 MiB.');
        const type = guessType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
        if (!type || (file.type && file.type !== type && file.type !== 'application/octet-stream')) {
            throw new Error('Wybierz prawidłowy plik PNG, JPEG lub WebP.');
        }
        const blob = file.slice(0, file.size, type);
        const url = URL.createObjectURL(blob);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
        } catch { throw new Error('Nie udało się odczytać obrazu.'); }
        finally { URL.revokeObjectURL(url); }
        return blob;
    }
    function safeImage(value, base = location.href) {
        if (typeof value !== 'string' || !value.trim()) return '';
        try {
            const url = new URL(value, base);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
            if (!/^https?:\/\//i.test(value) && (url.origin !== new URL(base).origin || !/\.(?:png|jpe?g|webp)$/i.test(url.pathname))) return '';
            return url.href;
        } catch { return ''; }
    }
    const hasRevision = value => (typeof value === 'string' && value.length > 0) || Number.isSafeInteger(value);
    const isHidden = group => group.status === 'hidden' || group.hidden === true;
    async function transport(base, path, token, { body, upload, fetcher = fetch, blob = false, signal } = {}) {
        const signIn = 'Sesja Discord wygasła. Zaloguj się ponownie.';
        if (!token) throw Object.assign(new Error(signIn), { status: 401 });
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, upload ? 180000 : body === undefined ? 15000 : 60000);
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const options = { cache: 'no-store', credentials: 'omit', redirect: 'error', headers, signal: controller.signal };
            if (upload) {
                headers['Content-Type'] = upload.type;
                options.method = 'POST';
                options.body = upload;
            } else if (body !== undefined) {
                headers['Content-Type'] = 'application/json';
                options.method = 'POST';
                options.body = JSON.stringify(body);
            }
            const response = await fetcher(`${base}${path}`, options);
            if (!response.ok) {
                if (response.status === 422 && path.startsWith('/map/admin/event/')) {
                    const problem = await response.json().catch(() => null);
                    if (problem?.code === 'LOCATION_CONFLICT' && Array.isArray(problem.conflicts) && problem.conflicts.length && problem.conflicts.length <= 50 && problem.conflicts.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === 'string' && /^[1-9]\d{0,11}$/.test(id)))) {
                        throw Object.assign(new Error('Konflikt lokalizacji znajdziek'), { status: 422, conflicts: problem.conflicts });
                    }
                }
                const messages = {
                    401: signIn,
                    403: 'Brak uprawnień do tej operacji.',
                    409: 'Stan w bazie zmienił się. Otwórz panel ponownie, aby pobrać aktualną wersję.',
                    413: upload ? 'Zdjęcie przekracza limit 5 MiB.' : 'Przekroczono dopuszczalny rozmiar listy punktów.',
                    429: 'Limit zapisu Cloudflare lub Discorda. Odczekaj chwilę i spróbuj ponownie.',
                    503: 'Baza chwilowo nie jest gotowa. Spróbuj ponownie za chwilę.'
                };
                throw Object.assign(new Error(messages[response.status] || `Nie udało się wykonać operacji (HTTP ${response.status}).`), { status: response.status });
            }
            return await (blob ? response.blob() : response.json());
        } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    }
    const invalid = () => new Error('Nieprawidłowa odpowiedź serwera. Sprawdź bieżącą wersję przed ponowną próbą.');
    function validateCatalog(data, admin) {
        if (!Array.isArray(data?.events) || (data.defaultCategory != null && typeof data.defaultCategory !== 'string') || data.events.some(group =>
            !group || typeof group.id !== 'string' || typeof group.title !== 'string' || !(['active', 'archive'].includes(group.status) || (admin && isHidden(group))) ||
            !Array.isArray(group.categories) || group.categories.some(category => !category || typeof category.id !== 'string' || typeof category.title !== 'string' ||
                !['collectible', 'npc', 'story'].includes(category.kind) || typeof category.cloud !== 'boolean'))) throw invalid();
        if (admin && !(data.needsImport === true && data.revision === null && !data.events.length) && !hasRevision(data.revision)) throw invalid();
        return data;
    }
    async function catalog(base, token, fetcher = fetch) {
        return validateCatalog(await transport(base, '/map/catalog', token, { fetcher }), false);
    }
    async function adminCatalog(base, token, body, fetcher = fetch) {
        return validateCatalog(await transport(base, '/map/admin/catalog', token, { body, fetcher }), true);
    }
    async function importCatalog(base, token, body, fetcher = fetch) {
        return validateCatalog(await transport(base, '/map/admin/import', token, { body, fetcher }), true);
    }
    function validatePoints(data, publishing = false) {
        if (!hasRevision(data?.revision) || (publishing && data.success !== true) || !Array.isArray(data.points) ||
            data.points.some(point => !point || !Number.isFinite(point.y) || !Number.isFinite(point.x)) ||
            (data.deletedIds !== undefined && (!Array.isArray(data.deletedIds) || data.deletedIds.some(id => typeof id !== 'string' || !/^[1-9]\d{0,11}$/.test(id))))) throw invalid();
        return data;
    }
    async function news(base, categoryId, token, since) {
        const query = new URLSearchParams();
        if (categoryId) query.set('category', categoryId);
        if (since) query.set('since', String(since));
        return transport(base, `/map/news?${query}`, token);
    }
    async function points(base, categoryId, token, fetcher = fetch) {
        return validatePoints(await transport(base, `/map/event/${encodeURIComponent(categoryId)}`, token, { fetcher }));
    }
    async function request(base, categoryId, token, body, fetcher = fetch) {
        return validatePoints(await transport(base, `/map/admin/event/${encodeURIComponent(categoryId)}`, token, { body, fetcher }), body !== undefined);
    }
    async function uploadImage(base, categoryId, token, upload, fetcher = fetch) {
        if (!upload || !imageTypes.includes(upload.type) || !upload.size || upload.size > maxImage) throw new Error('Wybierz plik PNG, JPG lub WebP do 5 MiB.');
        const result = await transport(base, `/map/admin/image/${encodeURIComponent(categoryId)}`, token, { upload, fetcher });
        const prefix = `images/${categoryId}/`;
        if (typeof result?.key !== 'string' || !result.key.startsWith(prefix) || !/^u\d{17,22}-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(result.key.slice(prefix.length))) throw invalid();
        return result.key;
    }
    async function image(base, key, token, signal, fetcher = fetch) {
        const result = await transport(base, `/map/image?key=${encodeURIComponent(key)}`, token, { blob: true, signal, fetcher });
        if (!imageTypes.includes(result.type) || !result.size) throw invalid();
        return result;
    }
    return { checkFile, uploadImage, safeImage, catalog, adminCatalog, importCatalog, news, points, request, image, isHidden, maxImage, imageTypes };
})();
