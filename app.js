window.openLightbox = function(url) {
            const lb = document.getElementById('imageLightbox');
            const img = document.getElementById('lightboxImage');
            if (lb && img) {
                img.src = url;
                lb.classList.remove('hidden');
                document.body.style.overflow = 'hidden';
            }
        };
        window.closeLightbox = function() {
            const lb = document.getElementById('imageLightbox');
            if (lb) {
                lb.classList.add('hidden');
                document.getElementById('lightboxImage').src = '';
                document.body.style.overflow = '';
            }
        };
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') {
                closeLightbox();
            }
        });

        function isActivityLogAdmin() {
            return String(sessionStorage.getItem('adminRole') || '').toLowerCase() === 'admin';
        }

        function isDispatcherMode() {
            return ['dispatcher', 'responder'].includes(String(window.safezoneAssignedRole || sessionStorage.getItem('adminRole') || '').toLowerCase());
        }

        function applyActivityLogNavigation() {
            const nav = document.getElementById('nav-activity-log');
            if (nav) nav.classList.toggle('hidden', window.safezoneRoleVerified !== true || !isActivityLogAdmin());
        }

        function applyRoleNavigation() {
            applyActivityLogNavigation();
            const dispatcher = window.safezoneRoleVerified !== true || isDispatcherMode();
            ['nav-dashboard', 'nav-agencies', 'nav-accounts'].forEach(id => {
                document.getElementById(id)?.classList.toggle('hidden', dispatcher);
            });
            document.getElementById('nav-accounts')?.classList.toggle('hidden', window.safezoneRoleVerified !== true || !isActivityLogAdmin());
            document.getElementById('createReportNavButton')?.classList.toggle('hidden', dispatcher);
        }

        function switchView(view) {
            const aliases = { analytics: 'dashboard', stations: 'agencies' };
            view = aliases[view] || view;

            applyRoleNavigation();
            if ((window.safezoneRoleVerified !== true || isDispatcherMode()) && !['map-monitoring', 'reports', 'calls'].includes(view)) {
                view = 'map-monitoring';
            }

            ['map-monitoring', 'dashboard', 'reports', 'calls', 'activity-log', 'accounts', 'agencies'].forEach((name) => {
                const page = document.getElementById('view-' + name);
                if (page) page.classList.add('hidden');
                const nav = document.getElementById('nav-' + name);
                if (nav) {
                    nav.classList.remove('bg-gray-600');
                    nav.classList.add('hover:bg-gray-400');
                }
            });

            if (!['map-monitoring', 'dashboard', 'reports', 'calls', 'activity-log', 'accounts', 'agencies'].includes(view)) view = 'map-monitoring';

            const target = document.getElementById('view-' + view);
            if (target) target.classList.remove('hidden');
            const activeNav = document.getElementById('nav-' + view);
            if (activeNav) {
                activeNav.classList.remove('hover:bg-gray-400');
                activeNav.classList.add('bg-gray-600');
            }

            if (view === 'reports') window.loadReportRecords?.({ showLoading: true });
            if (view === 'dashboard') loadAnalytics();
            if (view === 'calls') window.renderCallRecords?.().catch?.(error => console.error('[Call Records] Failed to render:', error));
            if (view === 'activity-log') loadActivityLogs({ resetPage: true });
            if (view === 'accounts' && isActivityLogAdmin()) loadDispatcherAccounts();
            if (view === 'agencies') loadStationAdminTable();
            if (view === 'map-monitoring') {
                window.requestAnimationFrame(() => {
                    window.initializeMap?.();
                    window.requestAnimationFrame(() => {
                        window.refreshMapSize?.();
                        window.initializeMap?.();
                    });
                });
                window.setTimeout(() => window.refreshMapSize?.(), 100);
                window.setTimeout(() => window.refreshMapSize?.(), 500);
            }

            document.body.classList.remove('mobile-sidebar-open');
            document.getElementById('mobileMenuButton')?.setAttribute('aria-expanded', 'false');
            if (window.location.hash !== '#' + view) window.history.replaceState(null, '', '#' + view);
        }

        window.addEventListener('safezone-role-verified', () => {
            applyRoleNavigation();
            switchView(window.location.hash.slice(1) || 'map-monitoring');
        });

        let stationAdminRecords = [];
        let stationAdminFetchSequence = 0;
        const stationAdminDeletedIds = new Set();

        function stationAdminEscape(value) {
            return String(value ?? '').replace(/[&<>"']/g, character => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
            })[character]);
        }

        function stationTypeLabel(type) {
            return String(type || '').charAt(0).toUpperCase() + String(type || '').slice(1);
        }

        function getStationTypeBadge(type) {
            const normalized = String(type || '').toLowerCase();
            const styles = {
                police: 'bg-blue-50 text-blue-700 ring-blue-600/20',
                fire: 'bg-red-50 text-red-700 ring-red-600/20',
                hospital: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
                medic: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
                default: 'bg-slate-100 text-slate-700 ring-slate-600/20'
            };
            const key = styles[normalized] ? normalized : 'default';
            const label = stationTypeLabel(type);
            return `<span class="inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${styles[key]}">${stationAdminEscape(label)}</span>`;
        }

        const stationLocationCache = new Map();
        const stationLocationRequests = new Map();

        function stationCoordinates(station) {
            const latitude = Number(station?.latitude);
            const longitude = Number(station?.longitude);
            return Number.isFinite(latitude) && Number.isFinite(longitude)
                ? { latitude, longitude }
                : null;
        }

        function stationCoordinateKey(station) {
            const coordinates = stationCoordinates(station);
            return coordinates ? `${coordinates.latitude.toFixed(7)},${coordinates.longitude.toFixed(7)}` : '';
        }

        function copyIconMarkup() {
            return '<svg aria-hidden="true" class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
        }

        function copyButtonMarkup(value, label) {
            if (!value) return '';
            return `<button type="button" data-copy-value="${stationAdminEscape(value)}" class="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700" title="Copy ${stationAdminEscape(label)}" aria-label="Copy ${stationAdminEscape(label)}">${copyIconMarkup()}<span data-copy-label>Copy</span></button>`;
        }

        async function copyStationValue(value, button) {
            const text = String(value || '').trim();
            if (!text || !button) return;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                } else {
                    const input = document.createElement('textarea');
                    input.value = text;
                    input.style.position = 'fixed';
                    input.style.opacity = '0';
                    document.body.appendChild(input);
                    input.focus();
                    input.select();
                    document.execCommand('copy');
                    input.remove();
                }
                const label = button.querySelector('[data-copy-label]');
                if (label) {
                    const original = label.textContent;
                    label.textContent = 'Copied!';
                    window.setTimeout(() => { label.textContent = original; }, 1400);
                }
            } catch (error) {
                console.warn('[Responders] Clipboard copy failed:', error);
            }
        }

        function bindStationCopyButtons() {
            document.querySelectorAll('#stationAdminRows [data-copy-value]').forEach(button => {
                if (button.dataset.copyBound === 'true') return;
                button.dataset.copyBound = 'true';
                button.addEventListener('click', event => {
                    event.stopPropagation();
                    copyStationValue(button.dataset.copyValue, button);
                });
            });
        }

        async function resolveStationExactLocation(station) {
            const savedLocation = String(station?.location_name || '').trim();
            if (savedLocation) return savedLocation;

            const key = stationCoordinateKey(station);
            if (!key) return '';
            if (stationLocationCache.has(key)) return stationLocationCache.get(key);
            if (stationLocationRequests.has(key)) return stationLocationRequests.get(key);

            const request = (async () => {
                try {
                    const resolver = window.reverseGeocodeCoordinates;
                    const value = resolver ? String(await resolver(Number(station.latitude), Number(station.longitude)) || '').trim() : '';
                    stationLocationCache.set(key, value);
                    return value;
                } catch (error) {
                    console.warn('[Responders] Exact location lookup failed:', { key, message: error?.message || String(error) });
                    stationLocationCache.set(key, '');
                    return '';
                } finally {
                    stationLocationRequests.delete(key);
                }
            })();

            stationLocationRequests.set(key, request);
            return request;
        }

        async function loadStationExactLocations(records) {
            for (const station of records) {
                const location = await resolveStationExactLocation(station);
                const cell = Array.from(document.querySelectorAll('#stationAdminRows [data-station-location-id]'))
                    .find(element => String(element.dataset.stationLocationId) === String(station.id));
                if (location) station.location_name = location;
                if (!cell) continue;
                cell.textContent = location || (stationCoordinates(station) ? 'Location unavailable' : 'No coordinates');
                cell.classList.toggle('text-slate-500', !location);
                cell.classList.toggle('text-slate-700', Boolean(location));
            }
        }

        function renderStationAdminRows() {
            const rows = document.getElementById('stationAdminRows');
            const status = document.getElementById('stationAdminStatus');
            const filter = document.getElementById('stationTypeFilter');
            if (!rows) return;

            const currentFilter = filter ? filter.value : 'all';
            const filteredRecords = currentFilter === 'all'
                ? stationAdminRecords
                : stationAdminRecords.filter((station) => String(station.station_type || '').toLowerCase() === String(currentFilter).toLowerCase());

            if (!filteredRecords.length) {
                rows.innerHTML = '<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-slate-500">No stations found.</td></tr>';
                if (status) {
                    const suffix = currentFilter === 'all' ? 'stations' : `${stationTypeLabel(currentFilter)} stations`;
                    status.textContent = `0 ${suffix}`;
                }
                return;
            }

            rows.innerHTML = filteredRecords.map((station) => `
                <tr class="hover:bg-slate-50">
                    <td class="px-4 py-3 text-sm font-semibold text-slate-800">${stationAdminEscape(station.station_name)}</td>
                    <td class="px-4 py-3 text-sm">${getStationTypeBadge(station.station_type)}</td>
                    <td class="px-4 py-3 text-sm text-slate-600"><div class="flex items-center gap-2"><span>${stationAdminEscape(station.phone_number || 'Not Available')}</span>${copyButtonMarkup(station.phone_number, 'phone number')}</div></td>
                    <td class="max-w-xs px-4 py-3 text-sm text-slate-700" data-station-location-id="${stationAdminEscape(station.id)}">${stationAdminEscape(station.location_name || (stationCoordinates(station) ? 'Resolving location…' : 'No coordinates'))}</td>
                    <td class="px-4 py-3 text-sm text-slate-600">${stationAdminEscape(station.latitude)}</td>
                    <td class="px-4 py-3 text-sm text-slate-600"><div class="flex items-center gap-2"><span>${stationAdminEscape(station.longitude)}</span>${copyButtonMarkup(stationCoordinates(station) ? `${stationCoordinates(station).latitude}, ${stationCoordinates(station).longitude}` : '', 'coordinates')}</div></td>
                    <td class="px-4 py-3 text-right text-sm">
                        <button type="button" data-station-action="edit" data-station-id="${stationAdminEscape(station.id)}" class="mr-3 font-semibold text-blue-600 hover:text-blue-800">Edit</button>
                        <button type="button" data-station-action="delete" data-station-id="${stationAdminEscape(station.id)}" class="font-semibold text-red-600 hover:text-red-800">Delete</button>
                    </td>
                </tr>
            `).join('');

            bindStationCopyButtons();
            loadStationExactLocations(filteredRecords);

            rows.querySelectorAll('[data-station-action]').forEach((button) => {
                button.addEventListener('click', () => {
                    const station = stationAdminRecords.find(item => String(item.id) === String(button.dataset.stationId));
                    if (!station) return;
                    if (button.dataset.stationAction === 'edit') openStationModal(station);
                    if (button.dataset.stationAction === 'delete') openDeleteStationModal(station);
                });
            });

            if (status) {
                const countLabel = currentFilter === 'all'
                    ? `${filteredRecords.length} station${filteredRecords.length === 1 ? '' : 's'}`
                    : `${filteredRecords.length} ${stationTypeLabel(currentFilter).toLowerCase()} station${filteredRecords.length === 1 ? '' : 's'}`;
                status.textContent = countLabel;
            }
        }

        async function loadStationAdminTable() {
            const rows = document.getElementById('stationAdminRows');
            const status = document.getElementById('stationAdminStatus');
            const filter = document.getElementById('stationTypeFilter');
            if (!rows || !status) return;

            const requestSequence = ++stationAdminFetchSequence;

            if (!window.supabaseClient) {
                if (requestSequence === stationAdminFetchSequence) {
                    status.textContent = 'Supabase is not available.';
                }
                return;
            }

            status.textContent = 'Loading stations...';
            rows.innerHTML = '<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-slate-500">Loading stations...</td></tr>';

            try {
                const { data, error } = await window.supabaseClient
                    .from('stations')
                    .select('*')
                    .order('station_type')
                    .order('station_name');

                if (requestSequence !== stationAdminFetchSequence) return;

                if (error) {
                    console.error('Error loading station management records:', error);
                    status.textContent = 'Unable to load stations.';
                    rows.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-red-500">${stationAdminEscape(error.message)}</td></tr>`;
                    return;
                }

                stationAdminRecords = (Array.isArray(data) ? data : [])
                    .filter(station => !stationAdminDeletedIds.has(String(station.id)));
                if (filter) filter.value = filter.value || 'all';
                renderStationAdminRows();
            } catch (error) {
                if (requestSequence !== stationAdminFetchSequence) return;
                console.error('Exception loading station management records:', error);
                status.textContent = 'Unable to load stations.';
                rows.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-red-500">${stationAdminEscape(error?.message || error)}</td></tr>`;
            }
        }

        function openStationModal(station = null) {
            const modal = document.getElementById('stationModal');
            const form = document.getElementById('stationForm');
            if (!modal || !form) return;

            document.getElementById('stationId').value = station?.id || '';
            document.getElementById('stationName').value = station?.station_name || '';
            document.getElementById('stationType').value = station?.station_type || 'police';
            document.getElementById('stationPhoneNumber').value = station?.phone_number || '';
            document.getElementById('stationLocationName').value = station?.location_name || '';
            document.getElementById('stationLocationError').classList.add('hidden');
            closeStationLocationSearchSuggestions();

            const coordinates = stationCoordinates(station);
            stationSelectedLatLng = coordinates
                ? { lat: coordinates.latitude, lng: coordinates.longitude }
                : null;

            document.getElementById('stationCoordinatesDisplay').textContent = coordinates
                ? `Latitude ${coordinates.latitude.toFixed(6)}, Longitude ${coordinates.longitude.toFixed(6)}`
                : 'Coordinates: not selected';
            document.getElementById('stationLocationStatus').textContent = station?.location_name
                ? 'Saved location name loaded. Move the pin or search to change the location.'
                : 'Search for a location or click and drag the map pin.';
            document.getElementById('stationModalTitle').textContent = station ? 'Edit Station' : 'Add Station';
            document.getElementById('stationSubmitButton').textContent = station ? 'Save Changes' : 'Save Station';
            modal.classList.remove('hidden');
            modal.classList.add('flex');

            window.setTimeout(() => {
                initializeStationLocationMap(
                    coordinates?.latitude || 10.7202,
                    coordinates?.longitude || 122.5525,
                    coordinates ? 16 : 14
                );
                updateStationLocationValidity();
                document.getElementById('stationName').focus();
            }, 60);
        }

        function closeStationModal() {
            const modal = document.getElementById('stationModal');
            const form = document.getElementById('stationForm');
            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
            if (stationLocationMap) {
                stationLocationMap.remove();
                stationLocationMap = null;
                stationLocationMarker = null;
            }
            stationSelectedLatLng = null;
            closeStationLocationSearchSuggestions();
            if (form) form.reset();
        }

        let stationPendingDelete = null;
        let stationDeleteInProgress = false;

        function openDeleteStationModal(station) {
            stationPendingDelete = station;
            stationDeleteInProgress = false;
            const modal = document.getElementById('deleteStationModal');
            const message = document.getElementById('deleteStationMessage');
            const error = document.getElementById('deleteStationError');
            const confirmButton = document.getElementById('confirmDeleteStationButton');
            if (!modal || !message) return;

            if (error) {
                error.textContent = '';
                error.classList.add('hidden');
            }
            if (confirmButton) {
                confirmButton.disabled = false;
                confirmButton.textContent = 'Delete Station';
            }

            const stationType = stationTypeLabel(station.station_type);
            message.textContent = `Are you sure you want to delete the ${stationType.toLowerCase()} station "${station.station_name}"? This action cannot be undone.`;
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }

        function closeDeleteStationModal(force = false) {
            if (stationDeleteInProgress && !force) return;
            const modal = document.getElementById('deleteStationModal');
            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
            stationPendingDelete = null;
        }

        async function refreshMapStationsAfterChange() {
            if (typeof window.reloadStationData === 'function') {
                await window.reloadStationData();
            }
        }

        async function handleStationFormSubmit(event) {
            event.preventDefault();
            const submitButton = document.getElementById('stationSubmitButton');
            const id = document.getElementById('stationId').value;
            const locationInput = document.getElementById('stationLocationName');
            const locationError = document.getElementById('stationLocationError');
            const locationStatus = document.getElementById('stationLocationStatus');
            const locationName = String(locationInput?.value || '').trim();
            const stationName = document.getElementById('stationName').value.trim();

            locationError?.classList.add('hidden');
            if (!stationName || !locationName) {
                if (locationError) {
                    locationError.textContent = 'Enter the station name and exact location before saving.';
                    locationError.classList.remove('hidden');
                }
                return;
            }

            if (!updateStationLocationValidity()) {
                if (locationError) {
                    locationError.textContent = 'Invalid location. Please select a location within the allowed area.';
                    locationError.classList.remove('hidden');
                }
                if (submitButton) submitButton.disabled = true;
                return;
            }

            if (submitButton) {
                submitButton.disabled = true;
                submitButton.textContent = 'Saving...';
            }

            try {
                if (locationStatus) locationStatus.textContent = 'Saving selected location...';

                const existingStation = id
                    ? stationAdminRecords.find(record => String(record.id) === String(id))
                    : null;

                let latitude;
                let longitude;

                if (stationSelectedLatLng
                    && Number.isFinite(Number(stationSelectedLatLng.lat))
                    && Number.isFinite(Number(stationSelectedLatLng.lng))) {
                    latitude = Number(stationSelectedLatLng.lat);
                    longitude = Number(stationSelectedLatLng.lng);
                } else {
                    const unchangedSavedLocation = existingStation
                        && String(existingStation.location_name || '').trim().toLowerCase() === locationName.toLowerCase()
                        && stationCoordinates(existingStation);
                    const geocoded = unchangedSavedLocation
                        ? { latitude: Number(existingStation.latitude), longitude: Number(existingStation.longitude) }
                        : await window.geocodeLocationName?.(locationName);

                    if (!geocoded || !Number.isFinite(Number(geocoded.latitude)) || !Number.isFinite(Number(geocoded.longitude))) {
                        throw new Error('Select the location on the map or enter an address that can be found.');
                    }
                    latitude = Number(geocoded.latitude);
                    longitude = Number(geocoded.longitude);
                }

                if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180
                    || typeof window.isPointInPolygon !== 'function'
                    || !window.isPointInPolygon(latitude, longitude)) {
                    throw new Error('Invalid location. Please select a location within the allowed area.');
                }

                const station = {
                    station_name: stationName,
                    station_type: document.getElementById('stationType').value,
                    phone_number: document.getElementById('stationPhoneNumber').value.trim(),
                    location_name: locationName,
                    latitude,
                    longitude
                };

                const result = id
                    ? await window.supabaseClient.from('stations').update(station).eq('id', id).select('*').maybeSingle()
                    : await window.supabaseClient.from('stations').insert([station]).select('*').maybeSingle();

                const { data, error } = result;
                if (error) throw error;
                if (!data) throw new Error(id ? 'The station could not be updated.' : 'The station could not be created.');

                await window.recordActivityLog?.({
                    action: id ? 'updated' : 'created',
                    category: 'stations',
                    description: `${id ? 'Updated' : 'Created'} station ${data.station_name || stationName}.`,
                    target_type: 'station',
                    target_id: data.id,
                    old_values: id ? { station_name: existingStation?.station_name, station_type: existingStation?.station_type, location_name: existingStation?.location_name } : null,
                    new_values: { station_name: data.station_name, station_type: data.station_type, location_name: data.location_name }
                });

                closeStationModal();
                const savedStationId = String(data.id);
                stationAdminDeletedIds.delete(savedStationId);
                const existingIndex = stationAdminRecords.findIndex(record => String(record.id) === savedStationId);
                if (existingIndex >= 0) {
                    stationAdminRecords[existingIndex] = data;
                } else {
                    stationAdminRecords.push(data);
                }
                stationAdminRecords.sort((a, b) => {
                    const typeComparison = String(a.station_type || '').localeCompare(String(b.station_type || ''));
                    return typeComparison || String(a.station_name || '').localeCompare(String(b.station_name || ''));
                });
                renderStationAdminRows();
                showToast(id ? 'Station updated successfully.' : 'Station added successfully.', 'success');
                await loadStationAdminTable();
                await refreshMapStationsAfterChange();
                if (window.location.hash === '#agencies') {
                    const filter = document.getElementById('stationTypeFilter');
                    if (filter) filter.dispatchEvent(new Event('change'));
                }
            } catch (error) {
                console.error('Error saving station:', error);
                if (locationError) {
                    locationError.textContent = error.message || 'Unable to resolve and save this location.';
                    locationError.classList.remove('hidden');
                }
                if (locationStatus) locationStatus.textContent = 'Location was not saved. Your entered information is still in the form.';
                showToast(error.message || 'Unable to save station.', 'error');
            } finally {
                if (submitButton) {
                    submitButton.disabled = !updateStationLocationValidity();
                    submitButton.textContent = id ? 'Save Changes' : 'Save Station';
                }
            }
        }

        async function deleteStation(station) {
            if (!station || stationDeleteInProgress) return false;

            const stationId = station?.id;
            if (stationId === null || stationId === undefined || String(stationId).trim() === '') {
                const error = 'This station is missing a valid ID and cannot be deleted.';
                const message = document.getElementById('deleteStationError');
                if (message) {
                    message.textContent = error;
                    message.classList.remove('hidden');
                }
                showToast(error, 'error');
                return false;
            }

            const confirmButton = document.getElementById('confirmDeleteStationButton');
            const errorMessage = document.getElementById('deleteStationError');
            stationDeleteInProgress = true;
            if (confirmButton) {
                confirmButton.disabled = true;
                confirmButton.textContent = 'Deleting...';
            }
            if (errorMessage) {
                errorMessage.textContent = '';
                errorMessage.classList.add('hidden');
            }

            try {
                if (!window.supabaseClient) throw new Error('Supabase is unavailable.');

                const { data, error } = await window.supabaseClient
                    .from('stations')
                    .delete()
                    .eq('id', stationId)
                    .select('id');

                if (error) throw error;
                if (!Array.isArray(data) || data.length !== 1) {
                    throw new Error('Supabase did not confirm deletion of the selected station. No record was removed.');
                }

                await window.recordActivityLog?.({
                    action: 'deleted',
                    category: 'stations',
                    description: `Deleted station ${station.station_name || stationId}.`,
                    target_type: 'station',
                    target_id: stationId,
                    old_values: { station_name: station.station_name, station_type: station.station_type, location_name: station.location_name }
                });

                const deletedStationId = String(stationId);
                stationAdminDeletedIds.add(deletedStationId);
                stationAdminRecords = stationAdminRecords.filter(record => String(record.id) !== deletedStationId);
                renderStationAdminRows();

                closeDeleteStationModal(true);
                showToast('Station deleted successfully.', 'success');
                await loadStationAdminTable();
                await refreshMapStationsAfterChange();
                if (window.location.hash === '#agencies') {
                    const filter = document.getElementById('stationTypeFilter');
                    if (filter) filter.dispatchEvent(new Event('change'));
                }
                return true;
            } catch (error) {
                const message = error?.message || String(error) || 'Unable to delete station.';
                console.error('Error deleting station:', error);
                if (errorMessage) {
                    errorMessage.textContent = message;
                    errorMessage.classList.remove('hidden');
                }
                showToast(message, 'error');
                return false;
            } finally {
                stationDeleteInProgress = false;
                if (confirmButton) {
                    confirmButton.disabled = false;
                    confirmButton.textContent = 'Delete Station';
                }
            }
        }

        function bindStationManagementEvents() {
            const stationForm = document.getElementById('stationForm');
            const stationTypeFilter = document.getElementById('stationTypeFilter');
            const confirmDeleteButton = document.getElementById('confirmDeleteStationButton');
            const locationInput = document.getElementById('stationLocationName');

            if (stationForm && stationForm.dataset.stationEventsBound !== 'true') {
                stationForm.dataset.stationEventsBound = 'true';
                stationForm.addEventListener('submit', handleStationFormSubmit);
            }
            if (stationTypeFilter && stationTypeFilter.dataset.stationEventsBound !== 'true') {
                stationTypeFilter.dataset.stationEventsBound = 'true';
                stationTypeFilter.addEventListener('change', renderStationAdminRows);
            }
            if (confirmDeleteButton && confirmDeleteButton.dataset.stationEventsBound !== 'true') {
                confirmDeleteButton.dataset.stationEventsBound = 'true';
                confirmDeleteButton.addEventListener('click', async () => {
                    if (!stationPendingDelete || stationDeleteInProgress) return;
                    await deleteStation(stationPendingDelete);
                });
            }
            if (locationInput && locationInput.dataset.stationEventsBound !== 'true') {
                locationInput.dataset.stationEventsBound = 'true';
                locationInput.addEventListener('input', () => {
                    document.getElementById('stationLocationError')?.classList.add('hidden');
                    if (stationLocationSearchTimer) window.clearTimeout(stationLocationSearchTimer);
                    stationLocationSearchTimer = window.setTimeout(() => {
                        searchStationLocations(locationInput.value);
                    }, 350);
                });
                locationInput.addEventListener('keydown', event => {
                    if (event.key === 'Escape') closeStationLocationSearchSuggestions();
                });
            }
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', bindStationManagementEvents, { once: true });
        } else {
            bindStationManagementEvents();
        }

        const analyticsPresentation = {
            Fire: ['bg-red-500', 'bg-red-50 text-red-700 ring-red-600/20', 'bg-red-50 text-red-600'],
            Medical: ['bg-emerald-500', 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', 'bg-emerald-50 text-emerald-600'],
            Police: ['bg-blue-600', 'bg-blue-50 text-blue-700 ring-blue-600/20', 'bg-blue-50 text-blue-600'],
            Other: ['bg-slate-500', 'bg-slate-100 text-slate-700 ring-slate-500/20', 'bg-slate-100 text-slate-600']
        };

        function analyticsCategory(value) {
            const category = String(value || 'Other').toLowerCase();
            if (category.includes('fire')) return 'Fire';
            if (category.includes('medic') || category.includes('medical') || category.includes('ambulance')) return 'Medical';
            if (category.includes('police')) return 'Police';
            return value ? String(value) : 'Other';
        }

        function analyticsStartDate(range) {
            if (range === 'all') return null;
            const date = new Date();
            date.setHours(0, 0, 0, 0);
            if (range === 'week') date.setDate(date.getDate() - 6);
            if (range === 'month') date.setDate(date.getDate() - 29);
            return date;
        }

        function isAnsweredCall(record) {
            const status = String(record?.status || '').toLowerCase().trim();
            if (status.includes('cancel') || status.includes('reject') || status.includes('declin')) return false;
            return status.includes('accept') || status.includes('answer') || status.includes('connect')
                || status.includes('resolv') || status.includes('complet') || status.includes('end')
                || Boolean(record?.accepted_at || record?.answered_by_admin_id || record?.handled_by_admin_id
                    || record?.answered_by_admin_fullname || record?.handled_by);
        }

        function isCancelledCall(record) {
            const status = String(record?.status || '').toLowerCase().trim();
            return status.includes('cancel') || status.includes('reject') || status.includes('declin');
        }

        function renderCallAnalytics(records, error = null) {
            const container = document.getElementById('callAnalyticsKpis');
            if (!container) return;
            if (error) {
                container.innerHTML = '<p class="col-span-3 py-3 text-center text-xs text-red-500">Unable to load call analytics.</p>';
                return;
            }
            const stats = [
                ['Total Calls', records.length, 'text-blue-700'],
                ['Answered Calls', records.filter(isAnsweredCall).length, 'text-emerald-700'],
                ['Cancelled Calls', records.filter(isCancelledCall).length, 'text-rose-700']
            ];
            container.innerHTML = stats.map(([label, value, color]) => `
                <article class="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    <p class="text-[10px] font-semibold uppercase leading-tight tracking-wide text-slate-500">${escapeHtml(label)}</p>
                    <p class="mt-1 text-xl font-bold ${color}">${Number(value).toLocaleString()}</p>
                </article>
            `).join('');
        }

        function renderAnalyticsRows(records) {
            const counts = records.reduce((result, record) => {
                const category = analyticsCategory(record.category);
                result[category] = (result[category] || 0) + 1;
                return result;
            }, {});
            const total = records.length;
            const types = Object.entries(counts).map(([name, count]) => ({ name, count, percent: total ? count / total * 100 : 0, style: analyticsPresentation[name] || analyticsPresentation.Other })).sort((a, b) => b.count - a.count);
            const top = types[0];
            const hours = records.reduce((buckets, record) => {
                const date = parseReportTimestamp(record.created_at);
                if (!Number.isNaN(date.getTime())) buckets[Math.floor(date.getHours() / 4)]++;
                return buckets;
            }, [0, 0, 0, 0, 0, 0]);
            const peak = hours.indexOf(Math.max(...hours));
            const peakWindow = total && hours.some(Boolean) ? `${String(peak * 4).padStart(2, '0')}:00 - ${String((peak * 4 + 4) % 24).padStart(2, '0')}:00` : '—';
            const stats = [['Most Frequent Incident', top ? top.name : '—', top ? `${top.count} reports received` : 'No reports found'], ['Total Reports Received', total.toLocaleString(), 'Across all categories'], ['Peak Reporting Window', peakWindow, 'Highest report volume']];
            document.getElementById('analyticsSummary').textContent = `${total.toLocaleString()} reports received across all categories`;
            document.getElementById('analyticsKpis').innerHTML = stats.map(([label, value, note]) => `<article class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"><p class="text-xs font-semibold uppercase tracking-wide text-slate-500">${escapeHtml(label)}</p><p class="mt-1 truncate text-xl font-bold text-slate-900">${escapeHtml(value)}</p><p class="mt-1 text-xs text-slate-500">${escapeHtml(note)}</p></article>`).join('');
            document.getElementById('analyticsRows').innerHTML = types.length ? types.map(type => `<tr class="cursor-pointer transition hover:bg-blue-50/50" data-category="${escapeHtml(type.name)}" onclick="openAnalyticsDrillDownFromEvent(event)"><td class="whitespace-nowrap px-3 py-2 text-xs font-semibold text-slate-800">${escapeHtml(type.name)}</td><td class="whitespace-nowrap px-3 py-2 text-xs"><span class="inline-flex min-w-14 justify-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${type.style[1]}">${type.count}</span></td><td class="px-3 py-2 text-xs"><div class="h-2 w-full overflow-hidden rounded-full bg-slate-100"><div class="h-2 rounded-full ${type.style[0]}" style="width:${type.percent}%"></div></div></td><td class="whitespace-nowrap px-3 py-2 text-right text-xs font-bold text-slate-700">${type.percent.toFixed(1)}%</td></tr>`).join('') : '<tr><td colspan="4" class="px-4 py-10 text-center text-sm text-slate-500">No reports found for the selected filters.</td></tr>';
        }

        function renderAnalyticsDashboard(records, rangeRecords) {
            const total = records.length;
            const rangeTotal = rangeRecords.length;
            const counts = records.reduce((result, record) => {
                const category = analyticsCategory(record.category);
                result[category] = (result[category] || 0) + 1;
                return result;
            }, {});
            const types = Object.entries(counts)
                .map(([name, count]) => ({ name, count, percent: total ? count / total * 100 : 0, style: analyticsPresentation[name] || analyticsPresentation.Other }))
                .sort((a, b) => b.count - a.count);

            const statusCounts = rangeRecords.reduce((result, record) => {
                const status = normalizeReportStatus(record.status);
                result[status] = (result[status] || 0) + 1;
                return result;
            }, { ACTIVE: 0, RESPONDING: 0, SETTLED: 0, CANCELLED: 0 });
            const selectedStatus = getAnalyticsStatusFilter();
            document.getElementById('analyticsSummary').textContent = selectedStatus === 'all'
                ? `${rangeTotal.toLocaleString()} reports · selected period`
                : `${total.toLocaleString()} ${selectedStatus} reports · selected period`;

            const resolutionDates = rangeRecords
                .filter(record => normalizeReportStatus(record.status) === 'SETTLED' && record.resolved_at)
                .map(record => ({
                    created: getReportDate(record),
                    resolved: parseReportTimestamp(record.resolved_at)
                }))
                .filter(item => item.created && item.resolved && !Number.isNaN(item.resolved.getTime()) && item.resolved >= item.created);
            const avgResponse = resolutionDates.length
                ? Math.round(resolutionDates.reduce((sum, item) => sum + (item.resolved - item.created), 0) / resolutionDates.length / 60000)
                : null;
            const responseLabel = avgResponse === null ? '—' : avgResponse < 60 ? `${avgResponse}m` : `${Math.floor(avgResponse / 60)}h ${avgResponse % 60}m`;
            const top = types[0];

            const kpis = [
                ['Total Reports', rangeTotal, `${rangeTotal ? 100 : 0}%`, 'bg-blue-50 text-blue-700'],
                ['Active', statusCounts.ACTIVE, `${rangeTotal ? Math.round(statusCounts.ACTIVE / rangeTotal * 100) : 0}%`, 'bg-sky-50 text-sky-700'],
                ['Settled', statusCounts.SETTLED, `${rangeTotal ? Math.round(statusCounts.SETTLED / rangeTotal * 100) : 0}%`, 'bg-emerald-50 text-emerald-700'],
                ['Avg. Response', responseLabel, resolutionDates.length ? 'Settled records' : 'No timing data', 'bg-amber-50 text-amber-700']
            ];
            document.getElementById('analyticsKpis').innerHTML = kpis.map(([label, value, note, color]) => `
                <article class="flex min-h-24 items-center justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div class="min-w-0">
                        <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500">${escapeHtml(label)}</p>
                        <p class="mt-2 text-2xl font-bold text-slate-900">${escapeHtml(String(value))}</p>
                        <p class="mt-1 truncate text-[11px] text-slate-500">${escapeHtml(note)}</p>
                    </div>
                    <span class="ml-3 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${color}" aria-hidden="true">
                        <span class="h-2.5 w-2.5 rounded-full bg-current"></span>
                    </span>
                </article>`).join('');

            document.getElementById('analyticsCategoryTotal').textContent = total.toLocaleString();
            const categoryChart = document.getElementById('analyticsCategoryChart');
            if (categoryChart) categoryChart.innerHTML = types.length ? types.map(type => `
                <button type="button" data-category="${escapeHtml(type.name)}" onclick="openAnalyticsDrillDownFromEvent(event)"
                    class="mb-4 block w-full text-left" aria-label="View ${escapeHtml(type.name)} reports">
                    <span class="mb-1.5 flex items-center justify-between text-xs">
                        <span class="font-semibold text-slate-700">${escapeHtml(type.name)}</span>
                        <span class="font-bold text-slate-900">${type.count}</span>
                    </span>
                    <span class="block h-3 overflow-hidden rounded-full bg-slate-100">
                        <span class="block h-3 rounded-full ${type.style[0]} transition-all" style="width:${Math.max(type.percent, type.count ? 3 : 0)}%"></span>
                    </span>
                </button>`).join('') : '<p class="py-12 text-center text-sm text-slate-400">No incidents</p>';

            const statusEntries = Object.entries(statusCounts).filter(([, count]) => count > 0);
            document.getElementById('analyticsStatusChart').innerHTML = statusEntries.length ? statusEntries.map(([status, count]) => {
                const style = analyticsStatusStyle(status);
                const percent = rangeTotal ? Math.round(count / rangeTotal * 100) : 0;
                return `<div class="mb-3 flex items-center gap-3">
                    <span class="h-10 w-1 rounded-full ${style[0]}"></span>
                    <div class="min-w-0 flex-1"><p class="text-xs font-bold text-slate-700">${status.charAt(0) + status.slice(1).toLowerCase()}</p><div class="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div class="h-1.5 rounded-full ${style[0]}" style="width:${percent}%"></div></div></div>
                    <p class="text-right"><span class="block text-lg font-bold ${style[1]}">${count}</span><span class="text-[10px] text-slate-400">${percent}%</span></p>
                </div>`;
            }).join('') : '<p class="py-12 text-center text-sm text-slate-400">No status data</p>';

            const buckets = [0, 0, 0, 0, 0, 0, 0];
            const bucketDates = [];
            for (let i = 6; i >= 0; i--) {
                const date = new Date();
                date.setHours(date.getHours() - i * 4, 0, 0, 0);
                bucketDates.push(date);
            }
            records.forEach(record => {
                const date = getReportDate(record);
                if (!date) return;
                let nearest = 0;
                let smallestDiff = Infinity;
                bucketDates.forEach((bucket, index) => {
                    const diff = Math.abs(date - bucket);
                    if (diff < smallestDiff) { smallestDiff = diff; nearest = index; }
                });
                buckets[nearest]++;
            });
            const maxBucket = Math.max(...buckets, 1);
            document.getElementById('analyticsTrendChart').innerHTML = `
                <div class="flex h-44 items-end gap-2" aria-label="Incident report trend">



                    ${buckets.map((count, index) => `<div class="flex h-full flex-1 flex-col justify-end gap-1">
                        <span class="text-center text-xs font-bold text-slate-600">${count}</span>
                        <span class="block w-full rounded-t-md bg-blue-500/80" style="height:${Math.max(count / maxBucket * 78, count ? 8 : 2)}%"></span>
                        <span class="text-center text-[9px] font-semibold text-slate-400">${bucketDates[index].toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>`).join('')}
                </div>`;

            const locationCounts = records.reduce((result, record) => {
                const lat = Number(record.latitude ?? record.lat);
                const lng = Number(record.longitude ?? record.long ?? record.lng);
                const label = getAppReportLocationDisplay(record);
                const key = label && label !== 'Location unavailable'
                    ? String(label).trim()
                    : (Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(3)}, ${lng.toFixed(3)}` : 'Unknown location');
                if (key) result[key] = (result[key] || 0) + 1;
                return result;
            }, {});
            const locations = Object.entries(locationCounts).sort((a, b) => b[1] - a[1]).slice(0, 4);
            document.getElementById('analyticsLocationSummary').innerHTML = locations.length ? locations.map(([location, count], index) => `
                <article class="p-4">
                    <div class="flex items-center justify-between"><p class="min-w-0 truncate text-xs font-bold text-slate-700" title="${escapeHtml(location)}">${escapeHtml(location)}</p><span class="ml-2 rounded-full ${index === 0 ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600'} px-2 py-1 text-xs font-bold">${count}</span></div>
                </article>`).join('') : '<p class="col-span-full p-6 text-center text-sm text-slate-400">No location data</p>';

            document.getElementById('analyticsRows').innerHTML = types.map(type => `<tr data-category="${escapeHtml(type.name)}"></tr>`).join('');
        }

        function getAnalyticsStatusFilter() {
            const el = document.getElementById('analyticsStatus');
            return el ? String(el.value || 'all').toLowerCase() : 'all';
        }

        async function loadAnalytics() {
            const summary = document.getElementById('analyticsSummary');
            if (!window.supabaseClient) return;
            if (summary) summary.textContent = 'Loading analytics...';

            const callAnalytics = document.getElementById('callAnalyticsKpis');
            if (callAnalytics) callAnalytics.innerHTML = '<p class="col-span-3 py-3 text-center text-xs text-slate-400">Loading...</p>';

            const range = document.getElementById('analyticsRange')?.value || 'all';
            const start = analyticsStartDate(range);
            let incidentQuery = window.supabaseClient.from('incidents').select('*');
            if (start) {
                incidentQuery = incidentQuery.gte('created_at', start.toISOString());
            }

            const [{ data, error }, callResult] = await Promise.all([incidentQuery, fetchCallRecords({ start })]);
            renderCallAnalytics(Array.isArray(callResult.data) ? callResult.data : [], callResult.error);

            if (error) {
                if (summary) summary.textContent = 'Unable to load analytics.';
                document.getElementById('analyticsCategoryChart').innerHTML = '<p class="py-12 text-center text-sm text-red-500">Unable to load reports</p>';
                return;
            }

            const rangeRecords = Array.isArray(data) ? data : [];
            const selectedStatus = getAnalyticsStatusFilter();
            const filteredRecords = selectedStatus === 'all'
                ? rangeRecords
                : rangeRecords.filter(record => normalizeReportStatus(record.status).toLowerCase() === selectedStatus);
            renderAnalyticsDashboard(filteredRecords, rangeRecords);
        }

        document.getElementById('analyticsRange')?.addEventListener('change', loadAnalytics);
        document.getElementById('analyticsStatus')?.addEventListener('change', loadAnalytics);

        window.addEventListener('hashchange', () => {
            switchView(window.location.hash.slice(1) || 'map-monitoring');
        });

        function escapeHtml(value) {
            return String(value ?? '').replace(/[&<>"']/g, character => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
            })[character]);
        }

        const activityLogState = {
            page: 1,
            pageSize: 15,
            total: 0,
            totalPages: 1,
            records: [],
            loading: false,
            searchTimer: null,
            eventsBound: false,
            realtimeChannel: null
        };

        function activityLogFunctionUrl() {
            const baseUrl = typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : '';
            return baseUrl ? `${baseUrl.replace(/\/$/, '')}/functions/v1/activity-log` : '';
        }

        function activityLogDateBounds() {
            const filter = document.getElementById('activityLogDateFilter')?.value || 'all';
            if (filter === 'all') return {};

            const end = new Date();
            const start = new Date(end);
            if (filter === 'today') {
                start.setHours(0, 0, 0, 0);
            } else if (filter === 'week') {
                start.setDate(start.getDate() - 7);
            } else if (filter === 'month') {
                start.setDate(start.getDate() - 30);
            } else if (filter === 'custom') {
                const from = document.getElementById('activityLogFrom')?.value;
                const to = document.getElementById('activityLogTo')?.value;
                const bounds = {};
                if (from) {
                    const parsedFrom = new Date(`${from}T00:00:00`);
                    if (!Number.isNaN(parsedFrom.getTime())) bounds.from = parsedFrom.toISOString();
                }
                if (to) {
                    const parsedTo = new Date(`${to}T23:59:59.999`);
                    if (!Number.isNaN(parsedTo.getTime())) bounds.to = parsedTo.toISOString();
                }
                return bounds;
            }
            return { from: start.toISOString(), to: end.toISOString() };
        }

        async function activityLogAccessToken() {
            const client = window.supabaseClient;
            if (!client?.auth?.getSession) return null;
            const { data, error } = await client.auth.getSession();
            if (error) throw error;
            return data?.session?.access_token || null;
        }

        async function recordActivityLog(eventData) {
            const endpoint = activityLogFunctionUrl();
            if (!endpoint) return false;
            try {
                const token = await activityLogAccessToken();
                if (!token) return false;
                const response = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json'
                    },
                    body: JSON.stringify(eventData || {})
                });
                if (!response.ok) {
                    const payload = await response.json().catch(() => null);
                    throw new Error(payload?.error || `Activity log write failed (${response.status})`);
                }
                if (window.location.hash === '#activity-log') loadActivityLogs();
                return true;
            } catch (error) {
                // Logging must not block the primary report or station action.
                console.error('[Activity Log] Failed to record activity:', error);
                return false;
            }
        }

        function activityLogDate(value, includeSeconds = false) {
            if (!value) return '—';
            const date = typeof parseSupabaseTimestamp === 'function' ? parseSupabaseTimestamp(value) : new Date(value);
            if (Number.isNaN(date.getTime())) return 'Invalid date';
            return new Intl.DateTimeFormat('en-US', {
                dateStyle: 'medium',
                timeStyle: includeSeconds ? 'medium' : 'short',
                timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila'
            }).format(date);
        }

        function activityLogRoleLabel(value) {
            const role = String(value || '').trim();
            return role ? role.charAt(0).toUpperCase() + role.slice(1).toLowerCase() : 'Unknown';
        }

        function activityLogBadge(value, tone = 'slate') {
            const tones = {
                blue: 'bg-blue-50 text-blue-700 ring-blue-600/20',
                amber: 'bg-amber-50 text-amber-700 ring-amber-600/20',
                emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
                violet: 'bg-violet-50 text-violet-700 ring-violet-600/20',
                slate: 'bg-slate-100 text-slate-700 ring-slate-600/20'
            };
            return `<span class="inline-flex rounded-full px-2 py-1 text-[11px] font-semibold ring-1 ring-inset ${tones[tone] || tones.slate}">${escapeHtml(value || '—')}</span>`;
        }

        function activityLogRoleTone(role) {
            const normalized = String(role || '').toLowerCase();
            return normalized === 'admin' ? 'blue' : normalized === 'dispatcher' ? 'amber' : normalized === 'responder' ? 'emerald' : 'slate';
        }

        function activityLogCategoryTone(category) {
            const normalized = String(category || '').toLowerCase();
            return normalized.includes('auth') ? 'violet' : normalized.includes('report') ? 'blue' : normalized.includes('station') || normalized.includes('responder') ? 'emerald' : 'slate';
        }

        function renderActivityLogRows(records) {
            const body = document.getElementById('activityLogBody');
            if (!body) return;
            const uniqueRecords = [];
            const seen = new Set();
            (Array.isArray(records) ? records : []).forEach(record => {
                const key = String(record?.id || `${record?.created_at || ''}-${record?.action || ''}-${record?.actor_id || ''}`);
                if (seen.has(key)) return;
                seen.add(key);
                uniqueRecords.push(record);
            });
            activityLogState.records = uniqueRecords;

            if (!uniqueRecords.length) {
                body.innerHTML = '<tr><td colspan="7" class="px-4 py-12 text-center text-sm text-slate-400">No activity matches the selected filters.</td></tr>';
                return;
            }

            body.innerHTML = uniqueRecords.map((record, index) => {
                const actor = record.actor_name || record.user_name || record.actor_id || 'Unknown user';
                const description = record.description || record.activity || 'No description recorded';
                const action = record.action || '—';
                const category = record.category || '—';
                return `<tr class="align-top transition hover:bg-slate-50" data-activity-index="${index}">
                    <td class="whitespace-nowrap px-4 py-4 text-sm text-slate-700">${escapeHtml(activityLogDate(record.created_at))}</td>
                    <td class="max-w-[180px] px-4 py-4"><p class="truncate text-sm font-semibold text-slate-800" title="${escapeHtml(actor)}">${escapeHtml(actor)}</p><p class="mt-1 truncate text-[11px] text-slate-400" title="${escapeHtml(record.actor_id || '')}">${escapeHtml(record.actor_id || 'No actor ID')}</p></td>
                    <td class="whitespace-nowrap px-4 py-4">${activityLogBadge(activityLogRoleLabel(record.actor_role || record.role), activityLogRoleTone(record.actor_role || record.role))}</td>
                    <td class="whitespace-nowrap px-4 py-4 text-sm font-semibold text-slate-700">${escapeHtml(action)}</td>
                    <td class="whitespace-nowrap px-4 py-4">${activityLogBadge(category, activityLogCategoryTone(category))}</td>
                    <td class="max-w-[340px] px-4 py-4 text-sm text-slate-600"><p class="line-clamp-2" title="${escapeHtml(description)}">${escapeHtml(description)}</p></td>
                    <td class="whitespace-nowrap px-4 py-4 text-right"><button type="button" data-activity-details-index="${index}" class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-blue-700 transition hover:border-blue-300 hover:bg-blue-50">Details</button></td>
                </tr>`;
            }).join('');

            body.querySelectorAll('[data-activity-details-index]').forEach(button => {
                button.addEventListener('click', event => {
                    event.stopPropagation();
                    openActivityDetails(activityLogState.records[Number(button.dataset.activityDetailsIndex)]);
                });
            });
        }

        function updateActivityLogPagination() {
            const label = document.getElementById('activityLogPageLabel');
            const previous = document.getElementById('activityLogPrev');
            const next = document.getElementById('activityLogNext');
            const summary = document.getElementById('activityLogSummary');
            const totalPages = Math.max(1, Number(activityLogState.totalPages) || 1);
            if (label) label.textContent = `Page ${activityLogState.page} of ${totalPages}`;
            if (previous) previous.disabled = activityLogState.loading || activityLogState.page <= 1;
            if (next) next.disabled = activityLogState.loading || activityLogState.page >= totalPages;
            if (summary) summary.textContent = activityLogState.total ? `${activityLogState.total} entr${activityLogState.total === 1 ? 'y' : 'ies'}` : 'No activity entries';
        }

        async function loadActivityLogs({ resetPage = false } = {}) {
            const body = document.getElementById('activityLogBody');
            if (!body || !isActivityLogAdmin()) return;
            if (resetPage) activityLogState.page = 1;
            const errorBox = document.getElementById('activityLogError');
            const endpoint = activityLogFunctionUrl();
            if (!endpoint) return;

            activityLogState.loading = true;
            if (errorBox) errorBox.classList.add('hidden');
            body.innerHTML = '<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-slate-400">Loading activity...</td></tr>';
            updateActivityLogPagination();
            try {
                const token = await activityLogAccessToken();
                if (!token) throw new Error('Your secure session is unavailable. Please sign in again.');
                const params = new URLSearchParams({ page: String(activityLogState.page), pageSize: String(activityLogState.pageSize) });
                const search = document.getElementById('activityLogSearch')?.value.trim();
                const role = document.getElementById('activityLogRoleFilter')?.value;
                const category = document.getElementById('activityLogCategoryFilter')?.value;
                if (search) params.set('search', search);
                if (role && role !== 'all') params.set('actorRole', role);
                if (category && category !== 'all') params.set('category', category);
                const dates = activityLogDateBounds();
                if (dates.from) params.set('from', dates.from);
                if (dates.to) params.set('to', dates.to);

                const response = await fetch(`${endpoint}?${params.toString()}`, {
                    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
                });
                let payload = null;
                try { payload = await response.json(); } catch (_) { payload = null; }
                if (!response.ok) throw new Error(payload?.error || `Activity log request failed (${response.status})`);

                activityLogState.total = Number(payload?.total) || 0;
                activityLogState.totalPages = Math.max(1, Number(payload?.totalPages) || Math.ceil(activityLogState.total / activityLogState.pageSize) || 1);
                renderActivityLogRows(payload?.activities || payload?.data || []);
            } catch (error) {
                console.error('[Activity Log] Failed to load:', error);
                activityLogState.total = 0;
                activityLogState.totalPages = 1;
                body.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-sm text-red-600">${escapeHtml(error.message || 'Unable to load activity log.')}</td></tr>`;
                if (errorBox) {
                    errorBox.textContent = error.message || 'Unable to load activity log.';
                    errorBox.classList.remove('hidden');
                }
            } finally {
                activityLogState.loading = false;
                updateActivityLogPagination();
            }
        }

        function bindActivityLogEvents() {
            if (activityLogState.eventsBound || !document.getElementById('activityLogBody')) return;
            activityLogState.eventsBound = true;
            const search = document.getElementById('activityLogSearch');
            const role = document.getElementById('activityLogRoleFilter');
            const category = document.getElementById('activityLogCategoryFilter');
            const date = document.getElementById('activityLogDateFilter');
            const customDates = document.getElementById('activityLogCustomDates');
            const refresh = () => loadActivityLogs({ resetPage: true });
            search?.addEventListener('input', () => {
                window.clearTimeout(activityLogState.searchTimer);
                activityLogState.searchTimer = window.setTimeout(refresh, 250);
            });
            [role, category].forEach(element => element?.addEventListener('change', refresh));
            date?.addEventListener('change', () => {
                const custom = date.value === 'custom';
                customDates?.classList.toggle('hidden', !custom);
                customDates?.classList.toggle('flex', custom);
                if (!custom) refresh();
            });
            ['activityLogFrom', 'activityLogTo'].forEach(id => document.getElementById(id)?.addEventListener('change', refresh));
            document.getElementById('activityLogPrev')?.addEventListener('click', () => {
                if (activityLogState.page > 1) { activityLogState.page -= 1; loadActivityLogs(); }
            });
            document.getElementById('activityLogNext')?.addEventListener('click', () => {
                if (activityLogState.page < activityLogState.totalPages) { activityLogState.page += 1; loadActivityLogs(); }
            });
            document.getElementById('activityLogBody')?.addEventListener('click', event => {
                const row = event.target.closest('tr[data-activity-index]');
                if (row && !event.target.closest('button')) openActivityDetails(activityLogState.records[Number(row.dataset.activityIndex)]);
            });
        }

        function subscribeToActivityLogChanges() {
            if (activityLogState.realtimeChannel || !window.supabaseClient?.channel) return;
            activityLogState.realtimeChannel = window.supabaseClient
                .channel('safezone-activity-log-page')
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_logs' }, () => {
                    if (window.location.hash === '#activity-log' && isActivityLogAdmin()) loadActivityLogs();
                })
                .subscribe();
        }

        function activityDetailValue(value, emptyText = 'No value recorded.') {
            if (value === null || value === undefined || value === '') return `<span class="text-slate-400">${escapeHtml(emptyText)}</span>`;
            if (typeof value === 'object') {
                const serialized = JSON.stringify(value, null, 2);
                return `<pre class="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-700">${escapeHtml(serialized)}</pre>`;
            }
            return `<p class="whitespace-pre-wrap break-words text-sm text-slate-700">${escapeHtml(value)}</p>`;
        }

        function openActivityDetails(record) {
            if (!record) return;
            const modal = document.getElementById('activityDetailsModal');
            const title = document.getElementById('activityDetailsTitle');
            const content = document.getElementById('activityDetailsContent');
            if (!modal || !content) return;
            if (title) title.textContent = record.action || 'Activity Details';
            const actor = record.actor_name || record.user_name || 'Unknown user';
            content.innerHTML = `<div class="space-y-5">
                <div class="grid gap-4 sm:grid-cols-2">
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Actor</p><p class="mt-1 text-sm font-semibold text-slate-800">${escapeHtml(actor)}</p></div>
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Actor ID</p><p class="mt-1 break-all text-sm text-slate-700">${escapeHtml(record.actor_id || '—')}</p></div>
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Role</p><div class="mt-1">${activityLogBadge(activityLogRoleLabel(record.actor_role || record.role), activityLogRoleTone(record.actor_role || record.role))}</div></div>
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Created at</p><p class="mt-1 text-sm text-slate-700">${escapeHtml(activityLogDate(record.created_at, true))}</p><p class="mt-1 break-all text-[11px] text-slate-400">Exact value: ${escapeHtml(record.created_at || '—')}</p></div>
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Action</p><p class="mt-1 text-sm font-semibold text-slate-700">${escapeHtml(record.action || '—')}</p></div>
                    <div><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Category</p><div class="mt-1">${activityLogBadge(record.category || '—', activityLogCategoryTone(record.category))}</div></div>
                    <div class="sm:col-span-2"><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Target</p><p class="mt-1 text-sm text-slate-700">${escapeHtml(record.target_type || '—')} ${(record.target_id || record.metadata?.target_id || record.metadata?.report_id) ? `· ${escapeHtml(record.target_id || record.metadata?.target_id || record.metadata?.report_id)}` : ''}</p></div>
                </div>
                <div class="border-t border-slate-200 pt-4"><p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Description</p><div class="mt-2">${activityDetailValue(record.description || record.activity)}</div></div>
            </div>`;
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';
        }

        function closeActivityDetailsModal() {
            const modal = document.getElementById('activityDetailsModal');
            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
            document.body.style.overflow = '';
        }

        const dispatcherAccountState = {
            records: [],
            eventsBound: false,
            saving: false
        };

        function dispatcherAccountsFunctionUrl() {
            const baseUrl = typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : '';
            return baseUrl ? `${baseUrl.replace(/\/$/, '')}/functions/v1/admin-dispatchers` : '';
        }

        function dispatcherAccountStatusBadge(isActive) {
            return isActive
                ? '<span class="inline-flex rounded-full bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">Active</span>'
                : '<span class="inline-flex rounded-full bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-600/20">Inactive</span>';
        }

        function renderDispatcherAccounts(records) {
            const body = document.getElementById('dispatcherAccountsBody');
            const status = document.getElementById('dispatcherAccountsStatus');
            if (!body) return;
            dispatcherAccountState.records = Array.isArray(records) ? records : [];
            if (!dispatcherAccountState.records.length) {
                body.innerHTML = '<tr><td colspan="5" class="px-4 py-12 text-center text-sm text-slate-400">No staff accounts found.</td></tr>';
                if (status) status.textContent = '0 staff accounts';
                return;
            }
            body.innerHTML = dispatcherAccountState.records.map((account, index) => `<tr class="align-top transition hover:bg-slate-50">
                <td class="px-4 py-4 text-sm font-semibold text-slate-800">${escapeHtml(account.fullname || '—')}</td>
                <td class="px-4 py-4"><p class="text-sm font-semibold text-slate-700">${escapeHtml(account.username || '—')}</p><p class="mt-1 text-xs text-slate-500">${escapeHtml(account.email || '—')}</p></td>
                <td class="px-4 py-4">${activityLogBadge(activityLogRoleLabel(account.role), activityLogRoleTone(account.role))}</td>
                <td class="px-4 py-4">${dispatcherAccountStatusBadge(account.is_active !== false)}</td>
                <td class="px-4 py-4 text-right"><button type="button" data-dispatcher-edit-index="${index}" class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-blue-700 transition hover:border-blue-300 hover:bg-blue-50">Edit</button></td>
            </tr>`).join('');
            if (status) status.textContent = `${dispatcherAccountState.records.length} staff account${dispatcherAccountState.records.length === 1 ? '' : 's'}`;
        }

        async function loadDispatcherAccounts() {
            const body = document.getElementById('dispatcherAccountsBody');
            const status = document.getElementById('dispatcherAccountsStatus');
            const errorBox = document.getElementById('dispatcherAccountsError');
            if (!body || !isActivityLogAdmin()) return;
            body.innerHTML = '<tr><td colspan="5" class="px-4 py-10 text-center text-sm text-slate-400">Loading staff accounts...</td></tr>';
            if (errorBox) errorBox.classList.add('hidden');
            try {
                const token = await activityLogAccessToken();
                if (!token) throw new Error('Your secure session is unavailable. Please sign in again.');
                const response = await fetch(dispatcherAccountsFunctionUrl(), { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
                const payload = await response.json().catch(() => null);
                if (!response.ok) throw new Error(payload?.error || `Unable to load accounts (${response.status})`);
                renderDispatcherAccounts(payload?.accounts || []);
            } catch (error) {
                console.error('[Accounts] Failed to load dispatcher accounts:', error);
                body.innerHTML = `<tr><td colspan="5" class="px-4 py-10 text-center text-sm text-red-600">${escapeHtml(error.message || 'Unable to load staff accounts.')}</td></tr>`;
                if (status) status.textContent = 'Unable to load accounts';
                if (errorBox) { errorBox.textContent = error.message || 'Unable to load staff accounts.'; errorBox.classList.remove('hidden'); }
            }
        }

        function openDispatcherAccountModal(account = null) {
            if (!isActivityLogAdmin()) return;
            const modal = document.getElementById('dispatcherAccountModal');
            const title = document.getElementById('dispatcherAccountModalTitle');
            const id = document.getElementById('dispatcherAccountId');
            const password = document.getElementById('dispatcherPassword');
            const passwordLabel = document.getElementById('dispatcherPasswordLabel');
            const role = document.getElementById('dispatcherRole');
            const active = document.getElementById('dispatcherIsActive');
            const error = document.getElementById('dispatcherAccountFormError');
            if (!modal) return;
            document.getElementById('dispatcherFullName').value = account?.fullname || '';
            document.getElementById('dispatcherEmail').value = account?.email || '';
            document.getElementById('dispatcherUsername').value = account?.username || '';
            id.value = account?.id || '';
            role.value = account?.role === 'responder' ? 'responder' : 'dispatcher';
            password.value = '';
            document.getElementById('dispatcherConfirmPassword').value = '';
            active.checked = account ? account.is_active !== false : true;
            title.textContent = account ? 'Edit Account' : 'Create Account';
            password.required = !account;
            passwordLabel.textContent = account ? 'New Password (optional)' : 'Password';
            error.classList.add('hidden');
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';
        }

        function closeDispatcherAccountModal() {
            const modal = document.getElementById('dispatcherAccountModal');
            if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
            document.body.style.overflow = '';
        }

        async function saveDispatcherAccount(event) {
            event.preventDefault();
            if (dispatcherAccountState.saving || !isActivityLogAdmin()) return;
            const id = document.getElementById('dispatcherAccountId').value;
            const password = document.getElementById('dispatcherPassword').value;
            const confirmPassword = document.getElementById('dispatcherConfirmPassword').value;
            const role = document.getElementById('dispatcherRole').value;
            const errorBox = document.getElementById('dispatcherAccountFormError');
            const button = document.getElementById('dispatcherAccountSubmit');
            if (password !== confirmPassword) {
                errorBox.textContent = 'Passwords do not match.';
                errorBox.classList.remove('hidden');
                return;
            }
            if (!['dispatcher', 'responder'].includes(role)) {
                errorBox.textContent = 'Select Dispatcher or Responder as the account role.';
                errorBox.classList.remove('hidden');
                return;
            }
            dispatcherAccountState.saving = true;
            button.disabled = true;
            button.textContent = 'Saving...';
            errorBox.classList.add('hidden');
            try {
                const token = await activityLogAccessToken();
                if (!token) throw new Error('Your secure session is unavailable. Please sign in again.');
                const payload = {
                    action: id ? 'update' : 'create',
                    id: id ? Number(id) : undefined,
                    fullname: document.getElementById('dispatcherFullName').value.trim(),
                    email: document.getElementById('dispatcherEmail').value.trim(),
                    username: document.getElementById('dispatcherUsername').value.trim(),
                    role,
                    password: password || undefined,
                    confirmPassword: confirmPassword || undefined,
                    is_active: document.getElementById('dispatcherIsActive').checked
                };
                const response = await fetch(dispatcherAccountsFunctionUrl(), {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify(payload)
                });
                const result = await response.json().catch(() => null);
                if (!response.ok) throw new Error(result?.error || `Unable to save account (${response.status})`);
                const savedRole = String(result?.account?.role || '').trim().toLowerCase();
                if (savedRole !== role) {
                    throw new Error('The selected role was not persisted. Apply the SAFEZONE role migration and redeploy the account function.');
                }
                closeDispatcherAccountModal();
                await loadDispatcherAccounts();
            } catch (error) {
                console.error('[Accounts] Failed to save dispatcher account:', error);
                errorBox.textContent = error.message || 'Unable to save dispatcher account.';
                errorBox.classList.remove('hidden');
            } finally {
                dispatcherAccountState.saving = false;
                button.disabled = false;
                button.textContent = 'Save Account';
            }
        }

        function bindDispatcherAccountEvents() {
            if (dispatcherAccountState.eventsBound) return;
            dispatcherAccountState.eventsBound = true;
            document.getElementById('createDispatcherButton')?.addEventListener('click', () => openDispatcherAccountModal());
            document.getElementById('refreshDispatcherAccounts')?.addEventListener('click', loadDispatcherAccounts);
            document.getElementById('dispatcherAccountForm')?.addEventListener('submit', saveDispatcherAccount);
            document.getElementById('dispatcherAccountsBody')?.addEventListener('click', event => {
                const button = event.target.closest('[data-dispatcher-edit-index]');
                if (button) openDispatcherAccountModal(dispatcherAccountState.records[Number(button.dataset.dispatcherEditIndex)]);
            });
        }

        window.loadActivityLogs = loadActivityLogs;
        window.recordActivityLog = recordActivityLog;
        window.openActivityDetails = openActivityDetails;
        window.closeActivityDetailsModal = closeActivityDetailsModal;
        window.loadDispatcherAccounts = loadDispatcherAccounts;
        window.openDispatcherAccountModal = openDispatcherAccountModal;
        window.closeDispatcherAccountModal = closeDispatcherAccountModal;

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                applyRoleNavigation();
                bindActivityLogEvents();
                bindDispatcherAccountEvents();
                subscribeToActivityLogChanges();
            }, { once: true });
        } else {
            applyRoleNavigation();
            bindActivityLogEvents();
            bindDispatcherAccountEvents();
            subscribeToActivityLogChanges();
        }

        function callRecordTimestamp(record) {
            const value = record?.initiated_at
                || record?.call_started_at
                || record?.call_initiated_at
                || record?.received_at
                || record?.created_at
                || record?.timestamp;
            if (!value) return null;
            const date = typeof parseSupabaseTimestamp === 'function' ? parseSupabaseTimestamp(value) : new Date(value);
            return Number.isNaN(date.getTime()) ? null : date;
        }

        function callRecordStatus(record) {
            const status = String(record?.call_status || record?.status || '').toLowerCase().trim();
            if (status.includes('declin') || status.includes('cancel') || status.includes('reject')) return 'Declined';
            if (status.includes('miss')) return 'Missed';
            if (status.includes('fail') || status.includes('error')) return 'Failed';
            if (status.includes('active') || status.includes('ongoing') || status.includes('connect') || status.includes('answer') || status.includes('accept')) return 'Active';
            if (status.includes('complet') || status.includes('resolv') || status.includes('end')) return 'Completed';
            return 'Ringing';
        }

        function normalizeCallRecord(record) {
            if (!record) return record;
            return {
                ...record,
                id: record.call_id || record.id,
                initiated_at: record.initiated_at || record.call_started_at || record.call_initiated_at || record.received_at || record.created_at,
                status: record.call_status || record.status,
                caller_name: record.caller_name || record.caller_phone || record.device_id || record.caller_fullname || 'External caller',
                caller_role: record.caller_role || (record.caller_account_id ? 'admin' : 'external'),
                recipient_name: record.recipient_name || record.answered_by_admin_fullname || record.handled_by_admin_name || record.handled_by || 'Not assigned',
                recipient_role: record.recipient_role || (record.recipient_account_id ? 'admin' : null),
                duration_seconds: Number(record.duration_seconds ?? record.call_duration_seconds ?? 0) || 0
            };
        }

        async function fetchCallRecords({ limit = 500, start = null } = {}) {
            let query = window.supabaseClient
                .from('emergency_alerts')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(limit);
            if (start) query = query.gte('created_at', start.toISOString());
            const result = await query;
            if (result.error) {
                console.error('[CALL DEBUG] emergency_alerts call retrieval failed:', result.error);
                console.error('[CALL DEBUG] Database access details:', {
                    code: result.error.code,
                    message: result.error.message,
                    details: result.error.details,
                    hint: result.error.hint
                });
            } else {
                console.log('[CALL DEBUG] emergency_alerts call retrieval succeeded:', (result.data || []).length);
            }
            return { data: (result.data || []).map(normalizeCallRecord), error: result.error };
        }

        let callRecordsChannel = null;
        function subscribeToCallRecordChanges() {
            if (!window.supabaseClient || callRecordsChannel) return;
            callRecordsChannel = window.supabaseClient
                .channel(`safezone-emergency-alerts-calls-${sessionStorage.getItem('adminUserID') || 'session'}`)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'emergency_alerts' }, () => {
                    if (document.getElementById('view-calls')?.classList.contains('hidden')) return;
                    window.renderCallRecords?.().catch(error => console.error('[Call Records] Realtime refresh failed:', error));
                })
                .subscribe((status, error) => {
                    if (error) console.warn('[Call Records] Realtime subscription failed:', error);
                    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') callRecordsChannel = null;
                });
        }

        async function renderCallRecords() {
            const body = document.getElementById('callRecordsBody');
            const count = document.getElementById('callRecordCount');
            if (!body) return;
            subscribeToCallRecordChanges();

            body.innerHTML = '<tr><td colspan="3" class="px-5 py-10 text-center text-sm text-slate-400">Loading calls...</td></tr>';
            if (count) count.textContent = 'Loading calls...';

            if (!window.supabaseClient) {
                body.innerHTML = '<tr><td colspan="3" class="px-5 py-10 text-center text-sm text-red-500">Call database is unavailable.</td></tr>';
                if (count) count.textContent = 'Unavailable';
                return;
            }

            const { data, error } = await fetchCallRecords();

            if (error) {
                body.innerHTML = `<tr><td colspan="3" class="px-5 py-10 text-center text-sm text-red-500">${escapeHtml(error.message)}</td></tr>`;
                if (count) count.textContent = 'Unable to load calls';
                return;
            }

            const records = Array.isArray(data) ? data : [];
            if (count) count.textContent = `${records.length} ${records.length === 1 ? 'call' : 'calls'}`;

            if (!records.length) {
                body.innerHTML = '<tr><td colspan="3" class="px-5 py-12 text-center text-sm text-slate-500">No call records found.</td></tr>';
                return;
            }

            body.innerHTML = records.map((record, index) => {
                const date = callRecordTimestamp(record);
                const status = callRecordStatus(record);
                const statusStyle = status === 'Active' || status === 'Completed'
                    ? 'bg-emerald-100 text-emerald-700 ring-emerald-600/20'
                    : status === 'Declined' || status === 'Failed'
                        ? 'bg-slate-100 text-slate-700 ring-slate-500/20'
                        : 'bg-amber-100 text-amber-700 ring-amber-600/20';
                return `<tr class="cursor-pointer hover:bg-slate-50" data-call-index="${index}" role="button" tabindex="0">
                    <td class="whitespace-nowrap px-5 py-4 text-sm font-semibold text-slate-800">${date ? escapeHtml(formatDate(date)) : '-'}</td>
                    <td class="whitespace-nowrap px-5 py-4 text-sm text-slate-600">${date ? escapeHtml(formatTime(date)) : '-'}</td>
                    <td class="whitespace-nowrap px-5 py-4"><span class="inline-flex rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${statusStyle}">${escapeHtml(status)}</span></td>
                </tr>`;
            }).join('');

            body.querySelectorAll('[data-call-index]').forEach((row) => {
                const openRow = () => openCallDetailsModal(records[Number(row.dataset.callIndex)]);
                row.addEventListener('click', openRow);
                row.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openRow();
                    }
                });
            });
        }

        window.renderCallRecords = renderCallRecords;

        function parseSupabaseTimestamp(value) {
            if (value instanceof Date) return value;
            if (!value) return new Date(NaN);
            const text = String(value).trim();
            if (/^\d{4}-\d{2}-\d{2} \d{2}:/.test(text)) {
                return new Date(text.replace(' ', 'T'));
            }
            return new Date(text);
        }

        function formatDate(date) {
            if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '-';
            return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
        }

        function formatTime(date) {
            if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '-';
            return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        }

        let allReports = [];
        let refreshTimer = null;

        window.addEventListener('safezone:report-location-updated', event => {
            const resolvedReport = event.detail?.report;
            const reportId = String(resolvedReport?.id || '');
            if (!reportId) return;

            allReports = allReports.map(report => String(report?.id) === reportId ? resolvedReport : report);
            renderReports();

            const detailsModal = document.getElementById('detailsModal');
            if (detailsModal?.dataset.reportId === reportId) {
                const locationElement = document.getElementById('reportLocationName');
                if (locationElement) locationElement.textContent = getAppReportLocationDisplay(resolvedReport);
            }
        });

        function getAppReportLocationDisplay(report) {
            if (typeof window.getReportLocationDisplay === 'function') return window.getReportLocationDisplay(report);

            const savedLocation = report?.location_name || report?.address || report?.location;
            if (savedLocation) return String(savedLocation).trim();
            const latitude = Number(report?.latitude ?? report?.lat);
            const longitude = Number(report?.longitude ?? report?.long ?? report?.lng ?? report?.longtitude);
            return Number.isFinite(latitude) && Number.isFinite(longitude)
                ? `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`
                : 'Location unavailable';
        }

        function getReportImageSource(report) {
            const candidates = [
                report?.image_url,
                report?.image_path,
                report?.photo_url,
                report?.photo_path,
                report?.image_storage_path,
                report?.storage_path,
                report?.file_path,
                report?.attachment_url,
                report?.attachment_path,
                report?.image,
                report?.photo
            ];
            const candidate = candidates.find(value => {
                if (value && typeof value === 'object') return value.url || value.path;
                return String(value || '').trim();
            });
            if (candidate && typeof candidate === 'object') return candidate.url || candidate.path || '';
            return String(candidate || '').trim();
        }

        function getImageUrl(source) {
            if (!source) return null;
            const path = String(source).trim();
            if (!path) return null;
            if (/^https?:\/\//i.test(path)) return path;

            const bucket = 'report-images';
            const publicPrefix = `/storage/v1/object/public/${bucket}/`;
            const normalizedPath = path
                .replace(/^\/+/g, '')
                .replace(new RegExp(`^storage/v1/object/public/${bucket}/`, 'i'), '')
                .replace(new RegExp(`^${bucket}/`, 'i'), '');
            const encodedPath = normalizedPath.split('/').map(segment => encodeURIComponent(segment)).join('/');
            const baseUrl = typeof SUPABASE_URL !== 'undefined'
                ? SUPABASE_URL
                : 'https://zjedyulcrxcttbukbynh.supabase.co';
            return `${baseUrl}${publicPrefix}${encodedPath}`;
        }

        function normalizeReportStatus(status) {
            const value = String(status || '').toLowerCase().trim();
            if (value === 'en_route' || value === 'en route' || value === 'en-route' || value === 'assigned') return 'RESPONDING';
            if (value.includes('respond')) return 'RESPONDING';
            if (value.includes('settle') || value.includes('resolve') || value === 'completed') return 'SETTLED';
            if (value.includes('cancel')) return 'CANCELLED';
            if (value.includes('assign')) return 'EN ROUTE';
            if (value === 'active' || value === 'pending' || value === 'ringing' || value === 'new') return 'ACTIVE';
            return 'ACTIVE';
        }

        function getReportStatusBadge(status) {
            const styles = {
                ACTIVE: 'bg-sky-500 text-sky-700',
                'EN ROUTE': 'bg-amber-500 text-amber-700',
                RESPONDING: 'bg-amber-500 text-amber-700',
                SETTLED: 'bg-emerald-500 text-emerald-700',
                CANCELLED: 'bg-slate-500 text-slate-700'
            };
            const normalized = normalizeReportStatus(status);
            return `<span class="inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${styles[normalized]}">${normalized.charAt(0) + normalized.slice(1).toLowerCase()}</span>`;
        }

        function getReportDate(report) {
            const date = parseSupabaseTimestamp(report.created_at || report.timestamp);
            return Number.isNaN(date.getTime()) ? null : date;
        }

        function getReportDateKey(report) {
            const date = getReportDate(report);
            if (!date) return '';
            const parts = new Intl.DateTimeFormat('en-US', {
                year: 'numeric', month: '2-digit', day: '2-digit',
                timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila'
            }).formatToParts(date).reduce((result, part) => {
                if (part.type !== 'literal') result[part.type] = part.value;
                return result;
            }, {});
            return `${parts.year}-${parts.month}-${parts.day}`;
        }

        function shiftDateKey(dateKey, offset) {
            const [year, month, day] = String(dateKey).split('-').map(Number);
            if (![year, month, day].every(Number.isFinite)) return '';
            const date = new Date(Date.UTC(year, month - 1, day));
            date.setUTCDate(date.getUTCDate() + offset);
            return date.toISOString().slice(0, 10);
        }

        function renderReports() {
            const output = document.getElementById('output');
            const count = document.getElementById('recordCount');
            if (!output) return;

            const dateFilter = document.getElementById('dateFilter')?.value || 'all';
            const statusFilter = document.getElementById('statusFilter')?.value || 'all';
            const typeFilter = document.getElementById('typeFilter')?.value || 'all';
            const search = String(document.getElementById('searchInput')?.value || '').trim().toLowerCase();
            const todayKey = getReportDateKey({ created_at: new Date().toISOString() });
            let startDateKey = '';
            let endDateKey = '';
            if (dateFilter === 'today') {
                startDateKey = todayKey;
                endDateKey = todayKey;
            } else if (dateFilter === 'week') {
                startDateKey = shiftDateKey(todayKey, -6);
                endDateKey = todayKey;
            } else if (dateFilter === 'month') {
                startDateKey = shiftDateKey(todayKey, -29);
                endDateKey = todayKey;
            } else if (dateFilter === 'custom') {
                startDateKey = document.getElementById('dateFromFilter')?.value || '';
                endDateKey = document.getElementById('dateToFilter')?.value || '';
            }

            const dateRangeIsInvalid = Boolean(startDateKey && endDateKey && startDateKey > endDateKey);
            const dateHint = document.getElementById('dateFilterHint');
            if (dateHint) {
                dateHint.textContent = dateRangeIsInvalid
                    ? 'The start date must be before the end date.'
                    : dateFilter === 'custom'
                        ? 'Reports received between From and To, inclusive.'
                        : 'Uses the report received date.';
                dateHint.classList.toggle('text-red-600', dateRangeIsInvalid);
                dateHint.classList.toggle('text-slate-500', !dateRangeIsInvalid);
            }

            const filtered = allReports.filter(report => {
                const reportDateKey = getReportDateKey(report);
                if (dateRangeIsInvalid) return false;
                if (startDateKey && (!reportDateKey || reportDateKey < startDateKey)) return false;
                if (endDateKey && (!reportDateKey || reportDateKey > endDateKey)) return false;
                if (statusFilter !== 'all' && normalizeReportStatus(report.status) !== statusFilter) return false;
                if (typeFilter !== 'all') {
                    const category = analyticsCategory(report.category);
                    if (category.toLowerCase() !== typeFilter.toLowerCase()) return false;
                }
                if (search) {
                    const haystack = `${report.description || ''} ${report.category || ''} ${report.location_name || ''} ${report.location || ''} ${report.address || ''}`.toLowerCase();
                    if (!haystack.includes(search)) return false;
                }
                return true;
            });

            if (count) count.textContent = `${filtered.length} ${filtered.length === 1 ? 'report' : 'reports'}`;
            if (!filtered.length) {
                output.innerHTML = '<div class="p-8 text-center text-sm text-slate-500">No reports match the selected filters.</div>';
                return;
            }

            output.innerHTML = `<div class="divide-y divide-slate-100">${filtered.map((report, index) => {
                const date = getReportDate(report);
                const category = analyticsCategory(report.category);
                const presentation = analyticsPresentation[category] || analyticsPresentation.Other;
                const image = getImageUrl(getReportImageSource(report));
                const location = getAppReportLocationDisplay(report);
                return `<article class="p-4 cursor-pointer transition hover:bg-slate-50" data-report-index="${index}" role="button" tabindex="0">
                    <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <div class="mb-2 flex flex-wrap items-center gap-2">
                                <span class="inline-flex rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${presentation[1]}">${escapeHtml(category)}</span>
                                ${getReportStatusBadge(report.status)}
                                <span class="text-xs text-slate-500">${date ? escapeHtml(formatDate(date) + ' ' + formatTime(date)) : '-'}</span>
                            </div>
                            <p class="line-clamp-2 text-sm text-slate-800">${escapeHtml(report.description || 'No description provided')}</p>
                            <p class="mt-2 line-clamp-2 text-xs text-slate-500"><span class="font-semibold text-slate-600">Location:</span> ${escapeHtml(location)}</p>
                        </div>
                        ${image ? `<button type="button" data-preview-src="${escapeHtml(image)}" class="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100"><img src="${escapeHtml(image)}" alt="Report" class="h-full w-full object-cover"></button>` : ''}
                    </div>
                </article>`;
            }).join('')}</div>`;

            output.querySelectorAll('[data-report-index]').forEach((article) => {
                const openArticle = (event) => {
                    const index = Number(article.dataset.reportIndex);
                    openReportDetailsModal(filtered[index]);
                };
                article.addEventListener('click', openArticle);
                article.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openArticle(event);
                    }
                });
            });

            output.querySelectorAll('[data-preview-src]').forEach((button) => {
                button.addEventListener('click', (event) => {
                    event.stopPropagation();
                    window.openLightbox(button.dataset.previewSrc);
                });
            });
        }

        async function loadReportRecords({ showLoading = false } = {}) {
            const output = document.getElementById('output');
            const count = document.getElementById('recordCount');
            if (showLoading && output) output.innerHTML = '<div class="p-8 text-center text-slate-400">Loading...</div>';
            if (!window.supabaseClient) return;

            const { data, error } = await window.supabaseClient
                .from('incidents')
                .select('*')
                .order('created_at', { ascending: false, nullsFirst: false });

            if (error) {
                if (count) count.textContent = 'Unable to load reports';
                if (output) output.innerHTML = `<div class="p-8 text-center text-sm text-red-500">${escapeHtml(error.message)}</div>`;
                return;
            }
            allReports = Array.isArray(data) ? data : [];
            renderReports();
            window.processReportLocationBackfill?.(allReports)?.catch?.(error => {
                console.warn('[Reports] Report address backfill failed:', error);
            });
        }

        function updateCustomDateRangeVisibility() {
            const dateFilter = document.getElementById('dateFilter');
            const dateRange = document.getElementById('customDateRange');
            const isCustom = dateFilter?.value === 'custom';
            dateRange?.classList.toggle('hidden', !isCustom);
        }

        function bindReportFilters() {
            const controls = ['dateFilter', 'dateFromFilter', 'dateToFilter', 'statusFilter', 'typeFilter'];
            controls.forEach(id => {
                const element = document.getElementById(id);
                if (!element || element.dataset.reportFilterBound === 'true') return;
                element.dataset.reportFilterBound = 'true';
                element.addEventListener('change', () => {
                    if (id === 'dateFilter') updateCustomDateRangeVisibility();
                    renderReports();
                });
            });

            const searchInput = document.getElementById('searchInput');
            if (searchInput && searchInput.dataset.reportFilterBound !== 'true') {
                searchInput.dataset.reportFilterBound = 'true';
                searchInput.addEventListener('input', renderReports);
            }
            updateCustomDateRangeVisibility();
        }

        let reportRecordsChannel = null;
        function subscribeToReportRecordChanges() {
            if (reportRecordsChannel || !window.supabaseClient?.channel) return;
            reportRecordsChannel = window.supabaseClient
                .channel('reports-page-updates')
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'incidents' }, payload => {
                    const incoming = payload.new;
                    if (!incoming?.id) return;
                    allReports = [incoming, ...allReports.filter(report => String(report.id) !== String(incoming.id))];
                    renderReports();
                    window.processReportLocationBackfill?.([incoming])?.catch?.(error => console.warn('[Reports] Incoming address lookup failed:', error));
                })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'incidents' }, payload => {
                    const incoming = payload.new;
                    if (!incoming?.id) return;
                    const exists = allReports.some(report => String(report.id) === String(incoming.id));
                    allReports = exists
                        ? allReports.map(report => String(report.id) === String(incoming.id) ? incoming : report)
                        : [incoming, ...allReports];
                    renderReports();
                    window.processReportLocationBackfill?.([incoming])?.catch?.(error => console.warn('[Reports] Updated address lookup failed:', error));
                })
                .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'incidents' }, payload => {
                    const removedId = payload.old?.id;
                    allReports = allReports.filter(report => String(report.id) !== String(removedId));
                    renderReports();
                })
                .subscribe(status => console.log('[Reports] Realtime status:', status));
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', bindReportFilters, { once: true });
        } else {
            bindReportFilters();
        }
        subscribeToReportRecordChanges();
        window.loadReportRecords = loadReportRecords;

        let _createReportMap = null;
        let _createReportTempMarker = null;
        let _selectedIncidentType = null;
        let _selectedLatLng = null;
        let _selectedLocationAddress = '';
        let _locationSearchTimer = null;
        let _locationSearchAbort = null;

        function _formatDateTimeLabel(value) {
            const date = value instanceof Date ? value : parseSupabaseTimestamp(value);
            if (Number.isNaN(date.getTime())) return '';
            return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }).format(date);
        }

        function openCreateReportModal() {
            bindCreateReportForm();
            _selectedIncidentType = null;
            _selectedLatLng = null;
            _selectedLocationAddress = '';
            const form = document.getElementById('createReportForm');
            form?.reset();
            ['incidentTypeError', 'descriptionError', 'locationError', 'boundaryError', 'createReportError'].forEach(id => document.getElementById(id)?.classList.add('hidden'));
            const location = document.getElementById('selectedLocationDisplay');
            if (location) { location.textContent = 'No location selected yet.'; location.className = 'text-xs text-slate-600'; }
            document.querySelectorAll('.incident-type-btn').forEach(button => {
                button.classList.remove('bg-blue-600', 'text-white', 'border-blue-600');
                button.classList.add('bg-white', 'text-slate-700', 'border-slate-300');
            });
            const dateTime = document.getElementById('reportDateTime');
            if (dateTime) dateTime.value = _formatDateTimeLabel(new Date());

            const modal = document.getElementById('createReportModal');
            if (!modal) return;
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';

            window.setTimeout(() => {
                try {
                    if (_createReportMap) _createReportMap.remove();
                    const mapElement = document.getElementById('createReportMap');
                    if (!mapElement || !window.L) return;
                    _createReportMap = L.map(mapElement, { center: [10.7202, 122.5525], zoom: 14, zoomControl: true });
                    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(_createReportMap);
                    _createReportMap.on('click', event => {
                        const accepted = setSelectedReportLocation(event.latlng.lat, event.latlng.lng, '');
                        if (!accepted) {
                            if (_createReportTempMarker) _createReportMap.removeLayer(_createReportTempMarker);
                            _createReportTempMarker = null;
                            const searchInput = document.getElementById('locationSearchInput');
                            if (searchInput) searchInput.value = '';
                            return;
                        }

                        document.getElementById('locationSuggestions')?.classList.add('hidden');
                        reverseGeocodeReportLocation(event.latlng.lat, event.latlng.lng);
                    });
                    window.setTimeout(() => _createReportMap?.invalidateSize(), 100);
                } catch (error) {
                    console.error('[CreateReport] Failed to initialize modal map:', error);
                }
            }, 60);
        }

        function closeCreateReportModal() {
            const modal = document.getElementById('createReportModal');
            modal?.classList.add('hidden');
            modal?.classList.remove('flex');
            document.body.style.overflow = '';
            if (_createReportTempMarker && _createReportMap) _createReportMap.removeLayer(_createReportTempMarker);
            _createReportTempMarker = null;
            if (_createReportMap) _createReportMap.remove();
            _createReportMap = null;
        }

        function selectIncidentType(type) {
            _selectedIncidentType = type;
            document.querySelectorAll('.incident-type-btn').forEach(button => {
                const selected = button.dataset.type === type;
                button.setAttribute('aria-pressed', selected ? 'true' : 'false');
                button.classList.toggle('bg-blue-600', selected);
                button.classList.toggle('text-white', selected);
                button.classList.toggle('border-blue-600', selected);
                button.classList.toggle('bg-white', !selected);
                button.classList.toggle('text-slate-700', !selected);
                button.classList.toggle('border-slate-300', !selected);
            });
            document.getElementById('incidentTypeError')?.classList.add('hidden');
        }

        function bindCreateReportForm() {
            document.querySelectorAll('.incident-type-btn').forEach(button => {
                button.type = 'button';
                button.onclick = (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    selectIncidentType(button.dataset.type);
                };
            });

            const searchInput = document.getElementById('locationSearchInput');
            if (searchInput) {
                searchInput.oninput = () => {
                    window.clearTimeout(_locationSearchTimer);
                    _locationSearchTimer = window.setTimeout(() => searchReportLocations(searchInput.value), 300);
                };
                searchInput.onkeydown = (event) => {
                    if (event.key === 'Escape') document.getElementById('locationSuggestions')?.classList.add('hidden');
                };
            }

            const form = document.getElementById('createReportForm');
            if (form) form.onsubmit = handleCreateReportSubmit;

            const submitButton = document.getElementById('submitReportBtn');
            if (submitButton) submitButton.onclick = (event) => {
                event.preventDefault();
                form?.requestSubmit();
            };
        }

        bindCreateReportForm();
        window.selectIncidentType = selectIncidentType;

        async function handleCreateReportSubmit(event) {
            event?.preventDefault();
            const errorElement = document.getElementById('createReportError');
            errorElement?.classList.add('hidden');

            const description = String(document.getElementById('reportDescription')?.value || '').trim();
            const incidentTypeError = document.getElementById('incidentTypeError');
            const descriptionError = document.getElementById('descriptionError');
            const locationError = document.getElementById('locationError');

            incidentTypeError?.classList.toggle('hidden', Boolean(_selectedIncidentType));
            descriptionError?.classList.toggle('hidden', Boolean(description));
            locationError?.classList.toggle('hidden', Boolean(_selectedLatLng));

            if (!_selectedIncidentType || !_selectedLatLng || !description) {
                if (errorElement) {
                    errorElement.textContent = 'Please select an emergency type, provide a description, and choose a location.';
                    errorElement.classList.remove('hidden');
                }
                return;
            }

            const submitButton = document.getElementById('submitReportBtn');
            if (submitButton) { submitButton.disabled = true; submitButton.textContent = 'Submitting...'; }
            const record = {
                category: _selectedIncidentType,
                description,
                latitude: _selectedLatLng.lat,
                longitude: _selectedLatLng.lng,
                location_name: _selectedLocationAddress || null,
                address: _selectedLocationAddress || null,
                device_id: 'ADMIN',
                created_at: new Date().toISOString(),
                // New reports must wait for an explicit admin confirmation.
                // Keep this value aligned with the map workflow and the
                // incidents table status contract.
                status: 'active'
            };
            try {
                let result = await window.supabaseClient
                    .from('incidents')
                    .insert([record])
                    .select('*')
                    .maybeSingle();

                if (result.error && /(location_name|address).*schema cache|column.*(location_name|address)/i.test(result.error.message || '')) {
                    const { location_name, address, ...compatibleRecord } = record;
                    result = await window.supabaseClient
                        .from('incidents')
                        .insert([compatibleRecord])
                        .select('*')
                        .maybeSingle();
                }

                const { data, error } = result;
                               if (error) throw error;
                if (!data) throw new Error('The report could not be submitted.');
                if (String(data.status || '').toLowerCase().trim() !== 'active') {
                    throw new Error(`The database saved incident status "${data.status || '-'}" instead of "active".`);
                }

                await window.recordActivityLog?.({
                    action: 'created',
                    category: 'reports',
                    description: `Created a ${data.category || record.category || 'incident'} report.`,
                    target_type: 'incident',
                    target_id: data.id,
                    new_values: { category: data.category, status: data.status, description: data.description }
                });

                closeCreateReportModal();
                await loadReportRecords();

                if (typeof window.loadReports === 'function') {
                    await window.loadReports();
                } else if (typeof window.addIncidentMarker === 'function' && data) {
                    window.addIncidentMarker(data);
                }

                showToast('Report submitted successfully.', 'success');
                if (typeof window.refreshMapSize === 'function') window.refreshMapSize();
            } catch (error) {
                if (errorElement) {
                    errorElement.textContent = error.message || 'Failed to submit report.';
                    errorElement.classList.remove('hidden');
                }
            } finally {
                if (submitButton) {
                    submitButton.disabled = false;
                    submitButton.textContent = 'Confirm Report';
                }
            }
        }

        window.handleCreateReportSubmit = handleCreateReportSubmit;

        function openCallDetailsModal(record) {
            const modal = document.getElementById('detailsModal');
            const content = document.getElementById('detailsContent');
            const title = document.getElementById('detailsTitle');
            if (!modal || !content || !record) return;

            const date = callRecordTimestamp(record);
            const status = callRecordStatus(record);
            const statusStyles = status === 'Active' || status === 'Completed'
                ? 'bg-emerald-100 text-emerald-700'
                : status === 'Declined' || status === 'Failed'
                    ? 'bg-slate-100 text-slate-700'
                    : 'bg-amber-100 text-amber-700';
            const caller = `${record.caller_name || 'Unknown'}${record.caller_role ? ` (${record.caller_role})` : ''}`;
            const recipient = `${record.recipient_name || 'Not assigned'}${record.recipient_role ? ` (${record.recipient_role})` : ''}`;
            const startedAt = record.started_at || record.call_started_at;
            const startedDate = startedAt ? parseSupabaseTimestamp(startedAt) : null;
            const endedAt = record.ended_at || record.call_ended_at;
            const endedDate = endedAt ? parseSupabaseTimestamp(endedAt) : null;
            const durationSeconds = Number(record.duration_seconds ?? record.call_duration_seconds ?? 0) || 0;
            const duration = `${Math.floor(durationSeconds / 60)}:${String(durationSeconds % 60).padStart(2, '0')}`;

            if (title) title.textContent = `Call Information - ${date ? formatDate(date) + ' ' + formatTime(date) : '-'}`;
            content.innerHTML = `
                <dl class="grid gap-3 sm:grid-cols-2">
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Call ID</dt><dd class="mt-1 break-words text-sm text-slate-800">${escapeHtml(record.id || record.call_id || '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate500">Status</dt><dd class="mt-1"><span class="rounded-full px-2 py-0.5 text-xs font-semibold ${statusStyles}">${escapeHtml(status)}</span></dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Date</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(date ? formatDate(date) : '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Time</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(date ? formatTime(date) : '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Caller</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(caller)}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Recipient</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(recipient)}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Started</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(startedDate && !Number.isNaN(startedDate.getTime()) ? `${formatDate(startedDate)} ${formatTime(startedDate)}` : '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Ended</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(endedDate && !Number.isNaN(endedDate.getTime()) ? `${formatDate(endedDate)} ${formatTime(endedDate)}` : '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Duration</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(duration)}</dd></div>
                    ${record.device_id ? `<div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Device ID</dt><dd class="mt-1 break-words text-sm text-slate-800">${escapeHtml(record.device_id)}</dd></div>` : ''}
                    ${record.latitude != null || record.lat != null ? `<div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Latitude</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(record.latitude ?? record.lat)}</dd></div>` : ''}
                    ${record.longitude != null || record.long != null ? `<div class="rounded-lg border border-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Longitude</dt><dd class="mt-1 text-sm text-slate-800">${escapeHtml(record.longitude ?? record.long)}</dd></div>` : ''}
                    ${record.description ? `<div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</dt><dd class="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeHtml(record.description)}</dd></div>` : ''}
                </dl>`;
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';
        }

        async function openReportDetailsModal(report) {

            const modal = document.getElementById('detailsModal');
            const content = document.getElementById('detailsContent');
            const title = document.getElementById('detailsTitle');
            if (!modal || !content || !report) return;

            // Always render the latest database state when a details modal is opened.
            if (report.id && window.supabaseClient) {
                try {
                    const { data: latestReport, error } = await window.supabaseClient
                        .from('incidents')
                        .select('*')
                        .eq('id', report.id)
                        .maybeSingle();
                    if (!error && latestReport) report = latestReport;
                } catch (error) {
                    console.warn('[Report Details] Unable to refresh latest status:', error);
                }
            }

            modal.dataset.reportId = String(report.id || '');

            const date = getReportDate(report);
            const category = analyticsCategory(report.category);
            const status = normalizeReportStatus(report.status);
            const statusStyles = {
                ACTIVE: 'bg-sky-500 text-sky-700',
                'EN ROUTE': 'bg-amber-500 text-amber-700',
                RESPONDING: 'bg-amber-500 text-amber-700',
                SETTLED: 'bg-emerald-500 text-emerald-700',
                CANCELLED: 'bg-slate-500 text-slate-700'
            };
            const deviceId = report.device_id || report.deviceId || report.reporter_device_id || '-';
            const image = getImageUrl(getReportImageSource(report));
            const latitude = Number(report.latitude ?? report.lat);
            const longitude = Number(report.longitude ?? report.long ?? report.lng ?? report.longtitude);
            const location = await resolveReportAddress(report);

            const workflowAction = typeof window.getReportWorkflowAction === 'function'
                ? window.getReportWorkflowAction(report)
                : null;

            if (title) title.textContent = `${category} report - ${date ? formatDate(date) + ' ' + formatTime(date) : '-'}`;
            content.innerHTML = `
                <dl class="grid gap-3 sm:grid-cols-2">
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Report ID</dt><dd class="mt-1 break-words text-sm text-slate-800">${escapeHtml(report.id || '-')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Category</dt><dd class="mt-1 text-sm font-semibold text-slate-800">${escapeHtml(category)}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Status</dt><dd class="mt-1"><span class="rounded-full px-2 py-0.5 text-xs font-semibold ${statusStyles[status] || statusStyles.ACTIVE}">${escapeHtml(status.charAt(0) + status.slice(1).toLowerCase())}</span></dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Reporter Device ID</dt><dd class="mt-1 break-words text-sm text-slate-800">${escapeHtml(deviceId)}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</dt><dd class="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeHtml(report.description || 'No description provided')}</dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Attached Image</dt><dd class="mt-2">
                        ${image
                            ? `<button type="button" data-report-image-preview data-preview-src="${escapeHtml(image)}" class="block w-full max-w-xl overflow-hidden rounded-lg border border-slate-200 bg-slate-100 text-left"><img src="${escapeHtml(image)}" alt="Attached report image" class="report-modal-image" onerror="this.classList.add('hidden'); this.parentElement.querySelector('[data-image-fallback]').classList.remove('hidden')"><span data-image-fallback class="hidden p-4 text-sm text-slate-500">The attached image could not be loaded.</span><span class="block border-t border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">Click image to enlarge</span></button>`
                            : '<div class="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">No image attached to this report.</div>'}
                    </dd></div>
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2"><dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Location Information</dt><dd class="mt-2 space-y-2 text-sm text-slate-800">
                            <div><span class="block text-xs font-semibold text-slate-500">Location Name</span><span class="mt-1 block break-words font-medium text-slate-800" id="reportLocationName">${escapeHtml(location)}</span></div>
                            <div class="flex flex-wrap gap-2" id="reportLocationCoords">
                                ${latitude ? `<span class="inline-flex items-center rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold ring-1 ring-inset text-slate-700"><svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 flex-shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M3 14h18M3 18h18M3 6h18" /></svg> ${escapeHtml(latitude.toFixed(6))}</span>` : ''}
                                ${longitude ? `<span class="inline-flex items-center rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold ring-1 ring-inset text-slate-700"><svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 flex-shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M3 14h18M3 18h18M3 6h18" /></svg> ${escapeHtml(longitude.toFixed(6))}</span>` : ''}
                            </div>
                        </dd></div>
                </dl>
                ${workflowAction ? `
                    <div class="mt-5 flex justify-end border-t border-slate-200 pt-4">
                        <button type="button" data-report-workflow-id="${escapeHtml(report.id)}" ${workflowAction.disabled ? 'disabled aria-disabled="true" title="This report is already confirmed"' : `onclick="window.advanceReportWorkflow('${escapeHtml(report.id)}')"`} class="rounded-lg ${workflowAction.disabled ? 'bg-slate-500' : 'bg-emerald-600 hover:bg-emerald-500'} px-4 py-2 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60">${escapeHtml(workflowAction.label)}</button>
                    </div>
                ` : ''}`;

            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';

            content.querySelector('[data-report-image-preview]')?.addEventListener('click', event => {
                event.preventDefault();
                const source = event.currentTarget.dataset.previewSrc;
                if (source) window.openLightbox(source);
            });

            const nameElement = document.getElementById('reportLocationName');
            const coordsElement = document.getElementById('reportLocationCoords');
            if (nameElement && coordsElement) {
                nameElement.textContent = location;
                coordsElement.innerHTML = `
                    ${latitude ? `<span class="inline-flex items-center rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold ring-1 ring-inset text-slate-700"><svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 flex-shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M3 14h18M3 18h18M3 6h18" /></svg> ${escapeHtml(latitude.toFixed(6))}</span>` : ''}
                    ${longitude ? `<span class="inline-flex items-center rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold ring-1 ring-inset text-slate-700"><svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4 flex-shrink-0 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M3 14h18M3 18h18M3 6h18" /></svg> ${escapeHtml(longitude.toFixed(6))}</span>` : ''}
                `;
            }
        }

        window.openReportDetailsModal = openReportDetailsModal;

        function closeModal() {
            const modal = document.getElementById('modal');
            if (modal) modal.classList.add('hidden');
            document.body.style.overflow = '';
        }

        function closeDetailsModal() {
            const modal = document.getElementById('detailsModal');
            if (modal) modal.classList.add('hidden');
            document.body.style.overflow = '';
        }

        function closeAnalyticsDrillDown() {
            const modal = document.getElementById('analyticsDrillDownModal');
            if (modal) modal.classList.add('hidden');
            document.body.style.overflow = '';
        }

        window.closeModal = closeModal;
        window.closeDetailsModal = closeDetailsModal;
        window.closeAnalyticsDrillDown = closeAnalyticsDrillDown;

        function analyticsStatusStyle(status) {
            if (status === 'SETTLED') return ['bg-emerald-500', 'text-emerald-700'];
            if (status === 'RESPONDING') return ['bg-amber-500', 'text-amber-700'];
            if (status === 'CANCELLED') return ['bg-slate-500', 'text-slate-700'];
            return ['bg-sky-500', 'text-sky-700'];
        }

        window.switchView = switchView;
        window.loadAnalytics = loadAnalytics;
        window.openStationModal = openStationModal;
        window.closeStationModal = closeStationModal;
        window.openDeleteStationModal = openDeleteStationModal;
        window.closeDeleteStationModal = closeDeleteStationModal;
        window.loadStationAdminTable = loadStationAdminTable;

        function openAnalyticsDrillDown(category) {
            const modal = document.getElementById('analyticsDrillDownModal');
            const title = document.getElementById('analyticsDrillDownTitle');
            const content = document.getElementById('analyticsDrillDownContent');
            if (!modal || !content) return;
            const records = allReports.filter(record => analyticsCategory(record.category) === category);
            if (title) title.textContent = `${category} reports`;
            content.innerHTML = records.length
                ? records.map(report => `<article class="mb-3 rounded-lg border border-slate-200 p-4"><p class="text-sm font-semibold text-slate-800">${escapeHtml(report.description || 'No description provided')}</p><p class="mt-2 text-xs text-slate-500">${escapeHtml(getReportStatusBadge(report.status).replace(/<[^>]*>/g, ''))} · ${escapeHtml(formatDate(getReportDate(report)))} ${escapeHtml(formatTime(getReportDate(report)))}</p></article>`).join('')
                : '<p class="py-8 text-center text-sm text-slate-500">No matching reports found.</p>';
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            document.body.style.overflow = 'hidden';
        }

        function openAnalyticsDrillDownFromEvent(event) {
            const category = event.currentTarget?.dataset?.category;
            if (category) openAnalyticsDrillDown(category);
        }

        window.openAnalyticsDrillDown = openAnalyticsDrillDown;
        window.openAnalyticsDrillDownFromEvent = openAnalyticsDrillDownFromEvent;

        async function resolveReportAddress(report) {
            if (typeof window.ensureReportLocationName === 'function') {
                try {
                    await window.ensureReportLocationName(report);
                } catch (error) {
                    console.warn('[Report Details] Address lookup failed:', error);
                }
            }
            return getAppReportLocationDisplay(report);
        }

        let stationLocationMap = null;
        let stationLocationMarker = null;
        let stationSelectedLatLng = null;
        let stationLocationSearchTimer = null;
        let stationLocationValid = false;

        function updateStationLocationValidity() {
            const submitButton = document.getElementById('stationSubmitButton');
            const warning = document.getElementById('stationLocationError');
            const coordinates = stationSelectedLatLng;
            const valid = Boolean(coordinates
                && typeof window.isPointInPolygon === 'function'
                && window.isPointInPolygon(coordinates.lat, coordinates.lng));

            stationLocationValid = valid;
            if (coordinates && !valid) {
                if (warning) {
                    warning.textContent = 'Invalid location. Please select a location within the allowed area.';
                    warning.classList.remove('hidden');
                }
            } else if (warning) {
                warning.classList.add('hidden');
            }

            if (submitButton) {
                submitButton.disabled = !valid;
            }
            return valid;
        }

        function stationCoordinateKeyFromLatLng(lat, lng) {
            return `${Number(lat).toFixed(7)},${Number(lng).toFixed(7)}`;
        }

        function setStationCoordinates(lat, lng) {
            const latitude = Number(lat);
            const longitude = Number(lng);
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;

            stationSelectedLatLng = { lat: latitude, lng: longitude };
            const display = document.getElementById('stationCoordinatesDisplay');
            if (display) display.textContent = `Latitude ${latitude.toFixed(6)}, Longitude ${longitude.toFixed(6)}`;

            if (stationLocationMap) {
                stationLocationMap.flyTo([latitude, longitude], Math.max(stationLocationMap.getZoom(), 16), { animate: true });
                if (stationLocationMarker) {
                    stationLocationMarker.setLatLng([latitude, longitude]);
                } else {
                    stationLocationMarker = L.marker([latitude, longitude], { draggable: true }).addTo(stationLocationMap);
                    stationLocationMarker.on('dragend', event => {
                        const point = event.target.getLatLng();
                        const lat = point.lat;
                        const lng = point.lng;
                        selectStationMapLocation(lat, lng, true);
                    });
                }
            }
            updateStationLocationValidity();
            return true;
        }

        async function selectStationMapLocation(lat, lng, reverseGeocode = true) {
            if (!setStationCoordinates(lat, lng)) return;
            document.getElementById('stationLocationSuggestions')?.classList.add('hidden');
            const status = document.getElementById('stationLocationStatus');

            if (!reverseGeocode) return;
            if (status) status.textContent = 'Finding the address for the selected map pin...';
            try {
                const address = String(await window.reverseGeocodeCoordinates?.(lat, lng) || '').trim();
                if (address) {
                    document.getElementById('stationLocationName').value = address;
                    if (status) status.textContent = 'Address updated from the map pin. You can edit it if needed.';
                } else if (status) {
                    status.textContent = 'Pin selected. Address lookup unavailable; coordinates will still be saved.';
                }
            } catch (_) {
                if (status) status.textContent = 'Pin selected. Address lookup unavailable; coordinates will still be saved.';
            }
        }

        function initializeStationLocationMap(latitude = 10.7202, longitude = 122.5525, zoom = 14) {
            if (!window.L) return;
            const mapElement = document.getElementById('stationLocationMap');
            if (!mapElement) return;

            if (stationLocationMap) stationLocationMap.remove();
            stationLocationMap = L.map(mapElement, { center: [latitude, longitude], zoom, zoomControl: true });
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                attribution: '© OpenStreetMap contributors'
            }).addTo(stationLocationMap);

            stationLocationMap.on('click', event => selectStationMapLocation(event.latlng.lat, event.latlng.lng, true));
            window.setTimeout(() => stationLocationMap?.invalidateSize(), 100);

            if (stationSelectedLatLng) {
                setStationCoordinates(stationSelectedLatLng.lat, stationSelectedLatLng.lng);
            }
        }

        function closeStationLocationSearchSuggestions() {
            const suggestions = document.getElementById('stationLocationSuggestions');
            if (suggestions) {
                suggestions.innerHTML = '';
                suggestions.classList.add('hidden');
            }
        }

        async function searchStationLocations(query) {
            const searchText = String(query || '').trim();
            const suggestions = document.getElementById('stationLocationSuggestions');
            const status = document.getElementById('stationLocationStatus');
            if (!suggestions) return;

            if (searchText.length < 3) {
                closeStationLocationSearchSuggestions();
                return;
            }

            if (status) status.textContent = 'Searching locations...';
            try {
                const results = await window.searchLocationSuggestions?.(searchText) || [];
                const permitted = results.filter(result => typeof window.isPointInPolygon !== 'function'
                    || window.isPointInPolygon(result.latitude, result.longitude));
                const prioritized = permitted.slice().sort((a, b) => {
                    const textA = `${a.displayName} ${a.rawName}`.toLowerCase();
                    const textB = `${b.displayName} ${b.rawName}`.toLowerCase();
                    const scoreA = /iloilo city|iloilo province|iloilo/.test(textA) ? 1 : 0;
                    const scoreB = /iloilo city|iloilo province|iloilo/.test(textB) ? 1 : 0;
                    return scoreB - scoreA;
                });

                if (!prioritized.length) {
                    suggestions.innerHTML = '<p class="px-3 py-3 text-xs text-slate-500">No matching locations found. You can move the map pin instead.</p>';
                    suggestions.classList.remove('hidden');
                    if (status) status.textContent = 'No autocomplete matches. The map pin can still be used.';
                    return;
                }

                suggestions.innerHTML = prioritized.map((result, index) => `
                    <button type="button" data-station-location-index="${index}" class="block w-full border-b border-slate-100 px-3 py-2 text-left text-xs text-slate-700 last:border-b-0 hover:bg-blue-50">
                        <span class="block font-semibold">${stationAdminEscape(result.displayName)}</span>
                    </button>
                `).join('');
                suggestions.classList.remove('hidden');

                suggestions.querySelectorAll('[data-station-location-index]').forEach(button => {
                    button.addEventListener('mousedown', event => event.preventDefault());
                    button.addEventListener('click', () => {
                        const result = prioritized[Number(button.dataset.stationLocationIndex)];
                        if (!result) return;
                        document.getElementById('stationLocationName').value = result.displayName;
                        closeStationLocationSearchSuggestions();
                        selectStationMapLocation(result.latitude, result.longitude, false);
                        selectStationMapLocation(result.latitude, result.longitude, true);
                        if (status) status.textContent = 'Location selected. You can edit the address or adjust the pin.';
                    });
                });
            } catch (_) {
                suggestions.innerHTML = '<p class="px-3 py-3 text-xs text-red-600">Location search is unavailable. Use the map pin instead.</p>';
                suggestions.classList.remove('hidden');
                if (status) status.textContent = 'Autocomplete unavailable. The map pin can still be used.';
            }
        }

        function setSelectedReportLocation(latitude, longitude, address = '') {
            const lat = Number(latitude);
            const lng = Number(longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;

            if (typeof window.isPointInPolygon === 'function' && !window.isPointInPolygon(lat, lng)) {
                _selectedLatLng = null;
                _selectedLocationAddress = '';
                document.getElementById('boundaryError')?.classList.remove('hidden');
                document.getElementById('locationError')?.classList.add('hidden');
                const display = document.getElementById('selectedLocationDisplay');
                if (display) {
                    display.textContent = 'Selected location is outside Iloilo City.';
                    display.className = 'text-xs text-red-600';
                }
                return false;
            }

            _selectedLatLng = { lat, lng };
            _selectedLocationAddress = String(address || '').trim();

            document.getElementById('boundaryError')?.classList.add('hidden');
            document.getElementById('locationError')?.classList.add('hidden');
            const display = document.getElementById('selectedLocationDisplay');
            if (display) {
                display.textContent = _selectedLocationAddress
                    ? `${_selectedLocationAddress} (${lat.toFixed(6)}, ${lng.toFixed(6)})`
                    : `Pinned location: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
                display.className = 'text-xs text-slate-600';
            }

            if (_createReportMap) {
                _createReportMap.flyTo([lat, lng], Math.max(_createReportMap.getZoom(), 16), { animate: true });
                if (_createReportTempMarker) {
                    _createReportTempMarker.setLatLng([lat, lng]);
                } else {
                    _createReportTempMarker = L.marker([lat, lng], { draggable: true }).addTo(_createReportMap);
                    _createReportTempMarker.on('dragend', event => {
                        const point = event.target.getLatLng();
                        setSelectedReportLocation(point.lat, point.lng, '');
                        reverseGeocodeReportLocation(point.lat, point.lng);
                    });
                }
            }

            return true;
        }
