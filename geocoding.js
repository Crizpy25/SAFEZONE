/*
 * Shared report reverse-geocoding service.
 *
 * A Google Geocoding proxy can be configured by setting
 * window.SAFEZONE_GEOCODING_ENDPOINT to a server-side endpoint that accepts
 * ?lat=<latitude>&lng=<longitude>. The endpoint must keep the Google API key
 * server-side and return either a Google-like response or { address: ... }.
 * When it is not configured or does not return a result, Nominatim is used.
 */
(function () {
    const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
    const CACHE_STORAGE_KEY = 'safezone-report-geocode-cache-v1';
    const FORWARD_CACHE_STORAGE_KEY = 'safezone-location-name-geocode-cache-v1';
    const SUCCESS_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
    const FAILURE_CACHE_TTL = 15 * 60 * 1000;
    const NOMINATIM_MIN_INTERVAL = 1100;

    const inFlightByCoordinate = new Map();
    const inFlightByLocationName = new Map();
    const inFlightByLocationSearch = new Map();
    const locationSuggestionCache = new Map();
    const inFlightByReport = new Map();
    const resolvedReportLocationById = new Map();
    let locationSearchAbort = null;
    let geocodeQueue = Promise.resolve();
    let lastNominatimRequestAt = 0;
    let backfillPromise = null;

    function readCache() {
        try {
            const parsed = JSON.parse(localStorage.getItem(CACHE_STORAGE_KEY) || '{}');
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function writeCache(cache) {
        try {
            const entries = Object.entries(cache)
                .sort(([, a], [, b]) => Number(b?.cachedAt || 0) - Number(a?.cachedAt || 0))
                .slice(0, 200);
            localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
        } catch (_) {
            // A private browsing session or a full storage quota should not
            // prevent a report from being displayed or saved.
        }
    }

    function readForwardCache() {
        try {
            const parsed = JSON.parse(localStorage.getItem(FORWARD_CACHE_STORAGE_KEY) || '{}');
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function writeForwardCache(cache) {
        try {
            const entries = Object.entries(cache)
                .sort(([, a], [, b]) => Number(b?.cachedAt || 0) - Number(a?.cachedAt || 0))
                .slice(0, 100);
            localStorage.setItem(FORWARD_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
        } catch (_) {
            // A private browsing session or a full storage quota must not block saving.
        }
    }

    function coordinateKey(latitude, longitude) {
        return `${Number(latitude).toFixed(7)},${Number(longitude).toFixed(7)}`;
    }

    function coordinatesFromText(value) {
        const match = String(value || '').trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
        if (!match) return null;

        const latitude = Number(match[1]);
        const longitude = Number(match[2]);
        return Number.isFinite(latitude) && Number.isFinite(longitude)
            ? { latitude, longitude }
            : null;
    }

    function validCoordinates(report) {
        const textCoordinates = coordinatesFromText(report?.location_name)
            || coordinatesFromText(report?.address)
            || coordinatesFromText(report?.location);
        const latitude = Number(report?.latitude ?? report?.lat ?? textCoordinates?.latitude);
        const longitude = Number(report?.longitude ?? report?.long ?? report?.lng ?? report?.longtitude ?? textCoordinates?.longitude);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
        if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
        return { latitude, longitude };
    }

    function isCoordinateOnly(value) {
        return Boolean(coordinatesFromText(value));
    }

    function getReadableReportLocation(report) {
        const candidates = [report?.location_name, report?.address, report?.location];
        const readable = candidates.find(value => {
            const text = String(value || '').trim();
            return text && !isCoordinateOnly(text);
        });
        if (readable) {
            const value = String(readable).trim();
            if (report?.id) resolvedReportLocationById.set(String(report.id), value);
            return value;
        }

        return report?.id ? (resolvedReportLocationById.get(String(report.id)) || '') : '';
    }

    function getReportLocationDisplay(report) {
        const readable = getReadableReportLocation(report);
        if (readable) return readable;

        const coordinates = validCoordinates(report);
        return coordinates
            ? `${coordinates.latitude.toFixed(6)}, ${coordinates.longitude.toFixed(6)}`
            : 'Location unavailable';
    }

    function uniqueParts(parts) {
        const seen = new Set();
        return parts.map(part => String(part || '').trim()).filter(part => {
            const key = part.toLowerCase();
            if (!part || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function firstAddressValue(address, keys) {
        for (const key of keys) {
            if (address?.[key]) return String(address[key]).trim();
        }
        return '';
    }

    function formatAddress(result) {
        const address = result?.address || {};
        const establishment = firstAddressValue(address, [
            'amenity', 'building', 'shop', 'office', 'tourism', 'historic',
            'hospital', 'school', 'public_building', 'commercial', 'house'
        ]) || String(result?.name || '').trim();
        const street = [
            address.house_number,
            address.road || address.street
        ].filter(Boolean).join(' ').trim();
        const barangay = firstAddressValue(address, [
            'barangay', 'suburb', 'village', 'neighbourhood', 'quarter', 'city_district'
        ]);
        const city = firstAddressValue(address, [
            'city', 'municipality', 'town', 'locality'
        ]);
        const province = firstAddressValue(address, [
            'province', 'state_district', 'state', 'region'
        ]);
        const postalCode = firstAddressValue(address, ['postcode', 'postal_code']);
        const country = firstAddressValue(address, ['country']);

        const formatted = uniqueParts([
            establishment,
            street,
            barangay,
            city,
            province,
            postalCode,
            country
        ]).join(', ');

        return formatted || String(
            result?.display_name ||
            result?.formatted_address ||
            (typeof result?.address === 'string' ? result.address : '') ||
            ''
        ).trim();
    }

    function normalizeGoogleResult(payload) {
        if (payload?.address || payload?.display_name) return payload;

        const result = payload?.result || payload?.results?.[0];
        if (!result) return null;
        const address = {};
        (result.address_components || []).forEach(component => {
            const type = component.types?.[0];
            const value = component.long_name || component.short_name;
            const mapping = {
                premise: 'building',
                subpremise: 'building',
                point_of_interest: 'amenity',
                establishment: 'amenity',
                street_number: 'house_number',
                route: 'road',
                neighborhood: 'barangay',
                sublocality: 'barangay',
                sublocality_level_1: 'barangay',
                locality: 'city',
                administrative_area_level_2: 'province',
                administrative_area_level_1: 'state',
                postal_code: 'postcode',
                country: 'country'
            };
            if (type && value && mapping[type] && !address[mapping[type]]) address[mapping[type]] = value;
        });
        return {
            address,
            formatted_address: result.formatted_address || payload.formatted_address || ''
        };
    }

    async function fetchConfiguredGeocoder(latitude, longitude) {
        const endpoint = String(window.SAFEZONE_GEOCODING_ENDPOINT || '').trim();
        if (!endpoint) return '';

        const params = new URLSearchParams({ lat: String(latitude), lng: String(longitude) });
        const response = await fetch(`${endpoint}${endpoint.includes('?') ? '&' : '?'}${params}`, {
            headers: { Accept: 'application/json' }
        });
        if (!response.ok) throw new Error(`Configured geocoder failed (${response.status})`);
        const result = normalizeGoogleResult(await response.json());
        return formatAddress(result);
    }

    function enqueueNominatim(task) {
        const run = geocodeQueue.then(async () => {
            const wait = Math.max(0, NOMINATIM_MIN_INTERVAL - (Date.now() - lastNominatimRequestAt));
            if (wait) await new Promise(resolve => setTimeout(resolve, wait));
            try {
                return await task();
            } finally {
                lastNominatimRequestAt = Date.now();
            }
        });
        geocodeQueue = run.catch(() => '');
        return run;
    }

    async function fetchNominatim(latitude, longitude) {
        return enqueueNominatim(async () => {
            const params = new URLSearchParams({
                format: 'jsonv2',
                lat: String(latitude),
                lon: String(longitude),
                addressdetails: '1',
                zoom: '18',
                'accept-language': 'en'
            });
            const response = await fetch(`${NOMINATIM_REVERSE_URL}?${params}`, {
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`Nominatim reverse geocoding failed (${response.status})`);
            return formatAddress(await response.json());
        });
    }

    async function reverseGeocode(latitude, longitude) {
        const key = coordinateKey(latitude, longitude);
        const cache = readCache();
        const cached = cache[key];
        if (cached && Date.now() - Number(cached.cachedAt || 0) < (cached.value ? SUCCESS_CACHE_TTL : FAILURE_CACHE_TTL)) {
            return String(cached.value || '');
        }
        if (inFlightByCoordinate.has(key)) return inFlightByCoordinate.get(key);

        const request = (async () => {
            let value = '';
            try {
                value = await fetchConfiguredGeocoder(latitude, longitude);
            } catch (error) {
                console.warn('[Geocoding] Configured provider unavailable; using Nominatim.', error);
            }
            if (!value) {
                try {
                    value = await fetchNominatim(latitude, longitude);
                } catch (error) {
                    console.warn('[Geocoding] Reverse geocoding failed.', error);
                }
            }

            const nextCache = readCache();
            nextCache[key] = { value, cachedAt: Date.now() };
            writeCache(nextCache);
            return value;
        })();

        inFlightByCoordinate.set(key, request);
        try {
            return await request;
        } finally {
            inFlightByCoordinate.delete(key);
        }
    }

    async function geocodeLocationName(locationName) {
        const searchText = String(locationName || '').trim();
        if (!searchText) return null;

        const key = searchText.toLowerCase().replace(/\s+/g, ' ');
        const forwardCache = readForwardCache();
        const cached = forwardCache[key];
        if (cached && Date.now() - Number(cached.cachedAt || 0) < SUCCESS_CACHE_TTL) {
            return cached.value || null;
        }
        if (inFlightByLocationName.has(key)) return inFlightByLocationName.get(key);

        const request = enqueueNominatim(async () => {
            const params = new URLSearchParams({
                format: 'jsonv2',
                q: searchText,
                limit: '5',
                addressdetails: '1',
                countrycodes: 'ph',
                'accept-language': 'en'
            });
            const response = await fetch(`${NOMINATIM_REVERSE_URL.replace('/reverse', '/search')}?${params}`, {
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`Location geocoding failed (${response.status})`);

            const results = await response.json();
            const result = (Array.isArray(results) ? results : []).find(item => {
                const latitude = Number(item?.lat);
                const longitude = Number(item?.lon);
                return Number.isFinite(latitude) && Number.isFinite(longitude);
            });
            if (!result) return null;

            return {
                latitude: Number(result.lat),
                longitude: Number(result.lon),
                displayName: formatAddress(result) || String(result.display_name || '').trim()
            };
        });

        inFlightByLocationName.set(key, request);
        try {
            const value = await request;
            const nextCache = readForwardCache();
            if (value) {
                nextCache[key] = { value, cachedAt: Date.now() };
                writeForwardCache(nextCache);
            }
            return value;
        } finally {
            inFlightByLocationName.delete(key);
        }
    }

    async function searchLocationSuggestions(query) {
        const searchText = String(query || '').trim();
        if (searchText.length < 3) return [];

        const key = searchText.toLowerCase().replace(/\s+/g, ' ');
        if (locationSuggestionCache.has(key)) return locationSuggestionCache.get(key);
        if (inFlightByLocationSearch.has(key)) return inFlightByLocationSearch.get(key);

        const request = enqueueNominatim(async () => {
            const params = new URLSearchParams({
                format: 'jsonv2',
                q: searchText,
                limit: '8',
                addressdetails: '1',
                viewbox: '122.4700,10.8100,122.6300,10.6500',
                bounded: '0',
                'accept-language': 'en'
            });
            const response = await fetch(`${NOMINATIM_REVERSE_URL.replace('/reverse', '/search')}?${params}`, {
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`Location search failed (${response.status})`);

            const results = await response.json();
            return (Array.isArray(results) ? results : []).map(result => ({
                latitude: Number(result?.lat),
                longitude: Number(result?.lon),
                displayName: formatAddress(result) || String(result?.display_name || '').trim(),
                rawName: String(result?.display_name || '').trim()
            })).filter(result => Number.isFinite(result.latitude) && Number.isFinite(result.longitude) && result.displayName);
        });

        inFlightByLocationSearch.set(key, request);
        try {
            const results = await request;
            locationSuggestionCache.set(key, results);
            return results;
        } finally {
            inFlightByLocationSearch.delete(key);
        }
    }

    function escapeGeocodingHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        })[character]);
    }

    async function searchReportLocations(query) {
        const suggestions = document.getElementById('locationSuggestions');
        const status = document.getElementById('locationSearchStatus');
        const searchText = String(query || '').trim();

        if (searchText.length < 3) {
            suggestions?.classList.add('hidden');
            if (suggestions) suggestions.innerHTML = '';
            status?.classList.add('hidden');
            return;
        }

        if (locationSearchAbort) locationSearchAbort.abort();
        locationSearchAbort = new AbortController();

        if (status) {
            status.textContent = 'Searching locations...';
            status.classList.remove('hidden');
        }

        try {
            const params = new URLSearchParams({
                format: 'jsonv2',
                q: `${searchText}, Iloilo City, Iloilo, Western Visayas, Philippines`,
                limit: '8',
                addressdetails: '1',
                countrycodes: 'ph',
                viewbox: '122.4700,10.8100,122.6300,10.6500',
                bounded: '1'
            });

            const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
                headers: { Accept: 'application/json' },
                signal: locationSearchAbort.signal
            });
            if (!response.ok) throw new Error(`Location search failed (${response.status})`);

            const results = await response.json();
            const filtered = results.filter(result => {
                const latitude = Number(result.lat);
                const longitude = Number(result.lon);
                const text = `${result.display_name || ''} ${result.address?.city || ''} ${result.address?.municipality || ''}`.toLowerCase();
                const insideBoundary = typeof window.isPointInPolygon === 'function'
                    ? window.isPointInPolygon(latitude, longitude)
                    : true;
                return Number.isFinite(latitude) && Number.isFinite(longitude)
                    && insideBoundary
                    && text.includes('iloilo');
            });

            if (!suggestions) return;

            if (!filtered.length) {
                suggestions.innerHTML = '<p class="px-3 py-3 text-xs text-slate-500">No locations found within Iloilo City.</p>';
                suggestions.classList.remove('hidden');
                if (status) status.textContent = 'No matching location in Iloilo City.';
                return;
            }

            suggestions.innerHTML = filtered.map((result, index) => `
                <button type="button" data-location-index="${index}" class="block w-full border-b border-slate-100 px-3 py-2 text-left text-xs text-slate-700 last:border-b-0 hover:bg-blue-50">
                    <span class="block font-semibold">${escapeGeocodingHtml(result.name || result.display_name)}</span>
                    <span class="mt-0.5 block text-slate-500">${escapeGeocodingHtml(result.display_name)}</span>
                </button>
            `).join('');
            suggestions.classList.remove('hidden');
            if (status) status.textContent = `${filtered.length} location${filtered.length === 1 ? '' : 's'} found.`;

            suggestions.querySelectorAll('[data-location-index]').forEach(button => {
                button.addEventListener('mousedown', event => event.preventDefault());
                button.addEventListener('click', () => {
                    const result = filtered[Number(button.dataset.locationIndex)];
                    if (!window.setSelectedReportLocation?.(result.lat, result.lon, result.display_name)) return;
                    const input = document.getElementById('locationSearchInput');
                    if (input) input.value = result.display_name;
                    suggestions.innerHTML = '';
                    suggestions.classList.add('hidden');
                    if (status) status.textContent = 'Location selected.';
                });
            });
        } catch (error) {
            if (error.name === 'AbortError') return;
            if (suggestions) {
                suggestions.innerHTML = '<p class="px-3 py-3 text-xs text-red-600">Location search is unavailable. Please try again or select on the map.</p>';
                suggestions.classList.remove('hidden');
            }
            if (status) status.textContent = 'Unable to search locations.';
        }
    }

    async function reverseGeocodeReportLocation(latitude, longitude) {
        const searchInput = document.getElementById('locationSearchInput');
        const status = document.getElementById('locationSearchStatus');
        if (status) {
            status.textContent = 'Finding selected address...';
            status.classList.remove('hidden');
        }

        try {
            const address = String(await reverseGeocode(latitude, longitude) || '').trim();
            if (address) {
                window.setSelectedReportLocation?.(latitude, longitude, address);
                if (searchInput) searchInput.value = address;
                if (status) status.textContent = 'Address found for the selected map location.';
            }
        } catch (_) {
            if (status) status.textContent = 'Coordinates selected. Address lookup unavailable.';
        }
    }

    async function saveLocationName(report, locationName) {
        const id = report?.id;
        if (!id || !window.supabaseClient || !locationName) return '';

        try {
            // Read the current value first so a late geocoder response cannot
            // replace a valid address written by the mobile app or an admin.
            const { data: current, error: readError } = await window.supabaseClient
                .from('incidents')
                .select('location_name')
                .eq('id', id)
                .maybeSingle();

            if (readError) throw readError;
            const currentLocation = String(current?.location_name || '').trim();
            if (currentLocation && !isCoordinateOnly(currentLocation)) return currentLocation;

            let updateQuery = window.supabaseClient
                .from('incidents')
                .update({ location_name: locationName })
                .eq('id', id);
            updateQuery = current?.location_name == null
                ? updateQuery.is('location_name', null)
                : updateQuery.eq('location_name', current.location_name);

            const { data, error } = await updateQuery
                .select('id, location_name')
                .maybeSingle();

            if (error) throw error;
            if (data?.location_name) return String(data.location_name).trim();
        } catch (error) {
            console.warn('[Geocoding] Could not save location_name for report:', id, error);
        }

        return '';
    }

    async function ensureReportLocationName(report) {
        if (!report) return report;
        const existing = getReadableReportLocation(report);
        if (existing) {
            report.location_name = existing;
            if (report.id) resolvedReportLocationById.set(String(report.id), existing);
            return report;
        }

        const coordinates = validCoordinates(report);
        if (!coordinates) return report;
        const reportKey = report.id ? String(report.id) : coordinateKey(coordinates.latitude, coordinates.longitude);
        if (inFlightByReport.has(reportKey)) return inFlightByReport.get(reportKey);

        const request = (async () => {
            const locationName = await reverseGeocode(coordinates.latitude, coordinates.longitude);
            if (!locationName) return report;
            const savedLocationName = await saveLocationName(report, locationName);
            // Keep the resolved value available in the current UI even when
            // RLS or an older schema prevents the optional backfill update.
            report.location_name = savedLocationName || locationName;
            if (report.id) resolvedReportLocationById.set(String(report.id), report.location_name);
            window.dispatchEvent(new CustomEvent('safezone:report-location-updated', { detail: { report } }));
            return report;
        })();

        inFlightByReport.set(reportKey, request);
        try {
            return await request;
        } finally {
            inFlightByReport.delete(reportKey);
        }
    }

    function processReportLocationBackfill(reports) {
        if (backfillPromise || !Array.isArray(reports)) return backfillPromise;
        const candidates = reports.filter(report => !getReadableReportLocation(report) && validCoordinates(report));
        if (!candidates.length) return Promise.resolve();

        backfillPromise = (async () => {
            for (const report of candidates) {
                await ensureReportLocationName(report);
            }
        })().finally(() => {
            backfillPromise = null;
        });
        return backfillPromise;
    }

    window.ensureReportLocationName = ensureReportLocationName;
    window.processReportLocationBackfill = processReportLocationBackfill;
    window.getReportLocationDisplay = getReportLocationDisplay;
    window.getReadableReportLocation = getReadableReportLocation;
    window.reverseGeocodeCoordinates = reverseGeocode;
    window.geocodeLocationName = geocodeLocationName;
    window.searchLocationSuggestions = searchLocationSuggestions;
    window.searchReportLocations = searchReportLocations;
    window.reverseGeocodeReportLocation = reverseGeocodeReportLocation;
})();
