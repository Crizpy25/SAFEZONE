let mapInitializationTimer = null;
let mapResizeObserver = null;
let mapResizeListenerAttached = false;
let mapRetryAttempt = 0;
let leafletLoadAttempt = null;
let mapTileLayer = null;
let mapTileRetryTimer = null;
let mapFirstTileLoaded = false;

function setMapStatus(status, message) {
    const overlay = document.getElementById('mapStatusOverlay');
    if (!overlay) return;

    overlay.dataset.status = status;
    overlay.classList.toggle('hidden', status === 'ready');

    const text = overlay.querySelector('[data-map-status-text]');
    if (text && message) text.textContent = message;

    const retry = overlay.querySelector('[data-map-status-retry]');
    if (retry) retry.classList.toggle('hidden', status !== 'error');
}

function ensureLeafletLibrary() {
    if (window.L) return true;
    if (leafletLoadAttempt) return false;

    leafletLoadAttempt = document.createElement('script');
    leafletLoadAttempt.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';
    leafletLoadAttempt.async = true;
    leafletLoadAttempt.onload = () => {
        leafletLoadAttempt = null;
        scheduleMapInitialization(true);
    };
    leafletLoadAttempt.onerror = () => {
        leafletLoadAttempt = null;
        setMapStatus('error', 'The map library could not be loaded. Retrying automatically...');
        scheduleMapInitialization(true);
    };
    document.head.appendChild(leafletLoadAttempt);
    setMapStatus('loading', 'Loading map...');
    return false;
}

function getVisibleMapContainer() {
    const mapEl = document.getElementById('map');
    if (!mapEl) return null;

    const view = document.getElementById('view-map-monitoring');
    if (view?.classList.contains('hidden')) return null;

    const rect = mapEl.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) return null;

    return mapEl;
}

const ILOILO_CITY_POLYGON = [
    // Extended lower boundary, kept in the exact order supplied.
    [10.67979804442259, 122.48128285897558],
    [10.67465108955533, 122.50691597129897],
    [10.679048596766622, 122.55725269739914],
    [10.698613308442365, 122.60211377188878],
    [10.727930660503974, 122.6051605520083],
    [10.767630805320705, 122.6143492904407],
    // Existing upper/western boundary preserved.
    [10.78341690543084, 122.56550180260652],
    [10.760570904305848, 122.54115700985388],
    [10.73921342221657, 122.51279715388304],
    [10.694886448077998, 122.49859467332405],
    [10.681785655878944, 122.49474249009371]
];

let map = null;
let callerLocationLayer = null;
const activeCallerMarkers = new Map();
const activeCallerAlerts = new Map();
const dismissedCallerAlerts = new Set();
let callerLocationChannel = null;
const pendingRealtimeIncomingAlerts = new Map();
let selectedNotificationId = null;
let notificationFilter = 'All';
let notificationPanelOpen = false;
const reportWorkflowUpdatesInProgress = new Set();
const incomingReportQueue = [];
let activeIncomingReportId = null;
if (!window.allIncidents) window.allIncidents = [];
if (!window.allIncidentRecords) window.allIncidentRecords = [];

window.addEventListener('safezone:report-location-updated', event => {
    const resolvedReport = event.detail?.report;
    const reportId = String(resolvedReport?.id || '');
    if (!reportId) return;

    window.allIncidentRecords = Array.isArray(window.allIncidentRecords)
        ? window.allIncidentRecords.map(report => String(report?.id) === reportId ? resolvedReport : report)
        : window.allIncidentRecords;
    window.allIncidents = Array.isArray(window.allIncidents)
        ? window.allIncidents.map(report => String(report?.id) === reportId ? resolvedReport : report)
        : window.allIncidents;

    const marker = window.incidentLayer?.getLayers?.().find(layer => String(layer?.incidentId || '') === reportId);
    if (marker) {
        marker._report = resolvedReport;
        marker.setPopupContent(getIncidentPopupHtml(resolvedReport, reportId));
    }

    const detailsModal = document.getElementById('detailsModal');
    if (detailsModal?.dataset.reportId === reportId) {
        const locationElement = document.getElementById('mapReportLocationName');
        if (locationElement) locationElement.textContent = getNotificationLocation(resolvedReport);
    }
    const notificationModal = document.getElementById('notificationDetailsModal');
    if (notificationModal?.dataset.reportId === reportId) {
        const locationElement = document.getElementById('notificationReportLocationName');
        if (locationElement) locationElement.textContent = getNotificationReadableLocation(resolvedReport);
    }

    refreshIncomingReportToastLocation(resolvedReport);
    renderNotificationPanel();
    if (typeof window.loadAnalytics === 'function') window.loadAnalytics();
});

function getCurrentAdminInfo() {
    const adminId = sessionStorage.getItem('adminUserID');
    const adminName = sessionStorage.getItem('adminFullName') || sessionStorage.getItem('adminUser') || 'Admin';
    return adminId ? { id: adminId, name: adminName } : null;
}

async function claimReport(reportId) {
    const adminId = sessionStorage.getItem('adminUserID');
    if (!adminId) throw new Error('The administrator session is unavailable. Please sign in again.');
    if (!window.supabaseClient) throw new Error('The incident update service is unavailable.');
    try {
        const { data: adminData, error: adminError } = await window.supabaseClient
            .from('admins')
            .select('fullname')
            .eq('id', adminId)
            .maybeSingle();

        if (adminError) throw adminError;

        const adminName = adminData?.fullname || null;
        const updateData = { status: 'responding' };
        if (adminName) updateData.handled_by = adminName;

        const { data, error } = await window.supabaseClient
            .from('incidents')
            .update(updateData)
            .eq('id', reportId)
            .eq('status', 'active')
            .select('*')
            .maybeSingle();

        if (error) throw error;
        if (!data) return false;
        if (String(data.status || '').toLowerCase().trim() !== 'responding') {
            throw new Error(`The database saved incident status "${data.status || '-'}" instead of "responding".`);
        }
        return data;
    } catch (e) {
        console.error('Failed to claim report:', e);
        throw e;
    }
}

async function acceptReport(reportId) {
    try {
        const claimed = await claimReport(reportId);
        if (!claimed) {
            alert('This incident is already being handled by another administrator.');
            return false;
        }
        await loadReports();
        renderNotificationPanel();
        updateActiveCounters();
        return true;
    } catch (error) {
        alert(error?.message || 'Failed to confirm the incident. Please try again.');
        return false;
    }
}

function isPointInPolygon(lat, lng) {
    const ptLat = Number(lat);
    const ptLng = Number(lng);
    if (!Number.isFinite(ptLat) || !Number.isFinite(ptLng)) return false;

    let inside = false;
    for (let i = 0, j = ILOILO_CITY_POLYGON.length - 1; i < ILOILO_CITY_POLYGON.length; j = i++) {
        const lat_i = ILOILO_CITY_POLYGON[i][0];
        const lat_j = ILOILO_CITY_POLYGON[j][0];
        const lng_i = ILOILO_CITY_POLYGON[i][1];
        const lng_j = ILOILO_CITY_POLYGON[j][1];

        // Treat points on the actual boundary as valid locations. This is
        // important for exact supplied boundary coordinates and map pins.
        const cross = (ptLng - lng_i) * (lat_j - lat_i) - (ptLat - lat_i) * (lng_j - lng_i);
        const onSegment = Math.abs(cross) < 1e-12
            && ptLng >= Math.min(lng_i, lng_j) - 1e-12
            && ptLng <= Math.max(lng_i, lng_j) + 1e-12
            && ptLat >= Math.min(lat_i, lat_j) - 1e-12
            && ptLat <= Math.max(lat_i, lat_j) + 1e-12;
        if (onSegment) return true;

        if (((lat_i > ptLat) !== (lat_j > ptLat)) && (ptLng < (lng_j - lng_i) * (ptLat - lat_i) / (lat_j - lat_i) + lng_i)) {
            inside = !inside;
        }
    }
    return inside;
}

function initializeMap() {
    if (map) {
        refreshMapSize();
        setMapStatus('ready');
        return true;
    }

    if (!ensureLeafletLibrary()) {
        return false;
    }

    const mapEl = getVisibleMapContainer();
    if (!mapEl) {
        setMapStatus('loading', 'Preparing map display...');
        scheduleMapInitialization();
        return false;
    }

    if (mapEl._leaflet_id) {
        if (!map) {
            try {
                delete mapEl._leaflet_id;
                mapEl.classList.remove('leaflet-container');
                mapEl.querySelectorAll(':scope > .leaflet-pane, :scope > .leaflet-control-container, :scope > .leaflet-map-pane, :scope > .leaflet-tile-pane').forEach(element => element.remove());
            } catch (_) {}
        } else {
            refreshMapSize();
            setMapStatus('ready');
            return true;
        }
    }

    try {
        map = L.map(mapEl, {
            minZoom: 13,
            maxZoom: 18,
            maxBounds: L.latLngBounds(ILOILO_CITY_POLYGON),
            maxBoundsViscosity: 0.8
        }).setView([10.7202, 122.5525], 13);
        window._mapInitialized = true;
        mapRetryAttempt = 0;
    } catch (e) {
        console.error('Failed to create Leaflet map:', e);
        map = null;
        setMapStatus('error', 'The map could not be initialized. Retrying automatically...');
        scheduleMapInitialization();
        return false;
    }

    try {
        mapTileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 18,
            crossOrigin: true
        }).addTo(map);

        mapTileLayer.once('tileload', () => {
            mapFirstTileLoaded = true;
            setMapStatus('ready');
            refreshMapSize();
        });

        mapTileLayer.on('tileerror', () => {
            if (mapTileRetryTimer || mapFirstTileLoaded) return;
            setMapStatus('loading', 'Map tiles are loading slowly. Retrying...');
            mapTileRetryTimer = window.setTimeout(() => {
                mapTileRetryTimer = null;
                if (mapTileLayer && map) {
                    mapTileLayer.redraw();
                    refreshMapSize();
                }
            }, 3000);
        });
    } catch (e) {
        console.error('Failed to add tile layer:', e);
        setMapStatus('error', 'Map tiles are unavailable. Retrying automatically...');
    }

    // Station layers start hidden; the existing Police/Fire/Hospital controls
    // let each user choose which reference markers to show.
    window.policeLayer = L.layerGroup();
    window.fireLayer = L.layerGroup();
    window.hospitalLayer = L.layerGroup();
    window.incidentLayer = L.layerGroup().addTo(map);
    callerLocationLayer = L.layerGroup().addTo(map);

    const policeIcon = L.icon({
        iconUrl: 'images/police.png',
        iconSize: [36, 36],
        iconAnchor: [20, 40],
        popupAnchor: [0, -40]
    });
    const fireIcons = L.icon({
        iconUrl: 'images/fire.png',
        iconSize: [30, 30],
        iconAnchor: [17, 35],
        popupAnchor: [0, -35]
    });
    const hospitalIcon = L.icon({
        iconUrl: 'images/hospital.png',
        iconSize: [30, 30],
        iconAnchor: [17, 35],
        popupAnchor: [0, -35]
    });
    const markerIcon = (url) => L.icon({
        iconUrl: url,
        shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
        iconSize: [30, 55],
        iconAnchor: [20, 66],
        popupAnchor: [1, -34],

    });
    window.redIcon = markerIcon('https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png');
    window.blueIcon = markerIcon('https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-blue.png');
    window.greenIcon = markerIcon('https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-green.png');
    window.orangeIcon = markerIcon('images/marker-icon-orange.png');

    async function loadStations() {
        if (!window.supabaseClient) {
            console.error('Supabase client is not initialized');
            return;
        }

        const { data: stations, error } = await window.supabaseClient
            .from('stations')
            .select('*')
            .order('station_type')
            .order('station_name');

        if (error) {
            console.error('Error loading stations:', error);
            return;
        }

        // Clear existing station markers so refreshing does not create duplicates.
        window.policeLayer.clearLayers();
        window.fireLayer.clearLayers();
        window.hospitalLayer.clearLayers();

        const emergencyAgencyData = {
            Police: [],
            Fire: [],
            Medic: []
        };

        (stations || []).forEach(station => {
            const lat = Number(station.latitude);
            const lng = Number(station.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || !isPointInPolygon(lat, lng)) return;

            let icon;
            let layer;
            let agencyType;

            switch (station.station_type) {
                case 'police':
                    icon = policeIcon;
                    layer = window.policeLayer;
                    agencyType = 'Police';
                    break;

                case 'fire':
                    icon = fireIcons;
                    layer = window.fireLayer;
                    agencyType = 'Fire';
                    break;

                case 'hospital':
                    icon = hospitalIcon;
                    layer = window.hospitalLayer;
                    agencyType = 'Medic';
                    break;

                default:
                    console.warn('Unknown station type:', station.station_type);
                    return;
            }

            const contactText = station.phone_number || getStationContact(station.station_name) || 'Not Available';
            const popupHtml = `<div style="font-size:13px; color:#0f172a; font-weight:700; margin-bottom:4px;">${escapeMapHtml(station.station_name)}</div>
                               <div style="font-size:12px; color:#334155;">Contact Number: <span style="font-weight:700; color:#000000;">${escapeMapHtml(contactText)}</span></div>`;
            const marker = L.marker([lat, lng], { icon });
            marker.addTo(layer);
            marker.bindPopup(popupHtml);
            emergencyAgencyData[agencyType].push([station.station_name, lat, lng, station.phone_number || null]);
        });

        window.emergencyAgencyData = emergencyAgencyData;
        window.validAgencies = {};
        for (const [type, agencies] of Object.entries(window.emergencyAgencyData)) {
            window.validAgencies[type] = agencies.filter(([, agencyLat, agencyLng]) => isPointInPolygon(agencyLat, agencyLng));
        }
    }

    window.reloadStationData = async function reloadStationData() {
        await loadStations();
        await loadReports();
        renderActiveCallerMarkers();
    };

    loadStations()
        .then(() => {
            loadReports();
            renderActiveCallerMarkers();
        })
        .catch(error => console.error('Exception loading stations:', error));

    setTimeout(() => {
        try { map.invalidateSize(); } catch (e) { /* ignore */ }
    }, 100);

    setTimeout(() => {
        try { map.invalidateSize(); } catch (e) { /* ignore */ }
    }, 500);

    setTimeout(refreshToggleState, 50);

    setupMapResizeHandling();

    requestAnimationFrame(() => refreshMapSize());

    setTimeout(() => {
        refreshMapSize();
        map.setView([10.7202, 122.5525], 13, { animate: false });
    }, 100);

    setTimeout(() => refreshMapSize(), 500);

    return true;
}

function getCallerAlertCoordinates(alert) {
    const lat = Number(alert?.latitude ?? alert?.lat);
    const lng = Number(alert?.longitude ?? alert?.long ?? alert?.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && isPointInPolygon(lat, lng)
        ? { lat, lng }
        : null;
}

function isEndedCallerAlert(alert) {
    const status = String(alert?.status || '').toLowerCase().trim();
    return ['ended', 'cancelled', 'canceled', 'failed', 'missed', 'expired', 'completed', 'resolved', 'closed'].includes(status);
}

function showCallerLocationPing(alertId, alert, { recenter = false } = {}) {
    const coordinates = getCallerAlertCoordinates(alert);
    const id = String(alertId || alert?.id || 'unknown-caller');
    if (dismissedCallerAlerts.has(id)) return false;
    const lat = coordinates?.lat;
    const lng = coordinates?.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        console.warn('[Caller Location] Invalid coordinates:', { alertId: id, latitude: alert?.latitude ?? alert?.lat, longitude: alert?.longitude ?? alert?.long ?? alert?.lng });
        return false;
    }
    if (!map) initializeMap();
    if (!map || !window.L) {
        console.warn('[Caller Location] Dashboard map is not ready for caller ping');
        return false;
    }
    let marker = activeCallerMarkers.get(id);
    if (marker) {
        marker.setLatLng([lat, lng]);
        console.log('[Caller Location] Position updated:', { alertId: id, latitude: lat, longitude: lng });
    } else {
        const callerLocationIcon = L.icon({
            iconUrl: 'images/location.png',
            iconSize: [40, 40],
            iconAnchor: [20, 40],
            popupAnchor: [0, -40]
        });
        console.log('[Caller Location] Creating marker:', id);
        console.log('[Caller Location] location.png loaded');
        marker = L.marker([lat, lng], { icon: callerLocationIcon }).addTo(callerLocationLayer);
        activeCallerMarkers.set(id, marker);
    const popupContent = `<div style="font-size:12px;color:#334155"><strong style="display:block;margin-bottom:4px;font-size:13px;color:#0f172a">Incoming Emergency Call</strong><span>Caller location</span>${alert?.created_at ? `<span style="display:block;margin-top:2px;color:#64748b">${escapeMapHtml(parseSupabaseTimestamp(alert.created_at).toLocaleString('en-US', { timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }))}</span>` : ''}<button type="button" onclick="dismissCallerLocationPing('${escapeMapHtml(id)}')" style="width:100%;margin-top:8px;padding:6px 8px;border:0;border-radius:6px;background:#e2e8f0;color:#334155;font-size:12px;font-weight:700;cursor:pointer">Close ping</button></div>`;
        marker.bindPopup(popupContent, {
            className: 'caller-location-popup',
            minWidth: 150,
            maxWidth: 180,
            autoPanPadding: [24, 24]
        }).openPopup();
        console.log('[Caller Location] Marker added to Dashboard:', id);
    }
    if (recenter) map.setView([lat, lng], 16);
    return true;
}

function clearCallerLocationPing(alertId) {
    const id = String(alertId || '');
    const marker = activeCallerMarkers.get(id);
    if (marker && callerLocationLayer) callerLocationLayer.removeLayer(marker);
    activeCallerMarkers.delete(id);
    activeCallerAlerts.delete(id);
    dismissedCallerAlerts.delete(id);
    console.log('[Caller Location] Call ended - removing marker:', id);
}

function dismissCallerLocationPing(alertId) {
    const id = String(alertId || '');
    const marker = activeCallerMarkers.get(id);
    if (marker && callerLocationLayer) callerLocationLayer.removeLayer(marker);
    activeCallerMarkers.delete(id);
    dismissedCallerAlerts.add(id);
    console.log('[Caller Location] Ping dismissed by dispatcher:', id);
}

function syncCallerLocationAlert(alert, { notifyIncoming = false, eventType = null } = {}) {
    const alertId = alert?.id;
    if (!alertId) return;
    const coordinates = getCallerAlertCoordinates(alert);
    if (notifyIncoming) {
        console.log('[Incoming Call] Realtime alert:', { id: alertId, eventType, status: alert?.status, coordinates });
    }
    if (notifyIncoming && typeof window.handleEmergencyAlertIncomingCall === 'function') {
        window.handleEmergencyAlertIncomingCall(alert, { source: 'realtime', eventType });
        pendingRealtimeIncomingAlerts.delete(String(alertId));
    } else if (notifyIncoming) {
        if (eventType === 'INSERT') pendingRealtimeIncomingAlerts.set(String(alertId), alert);
        else if (isEndedCallerAlert(alert) || alert?.answered_by_admin_id) pendingRealtimeIncomingAlerts.delete(String(alertId));
        console.warn('[Call Init] Realtime call queued until PeerJS is ready:', alertId);
    }
    if (isEndedCallerAlert(alert)) {
        clearCallerLocationPing(alertId);
        return;
    }
    activeCallerAlerts.set(String(alertId), alert);
    // Location is retained during ringing, but is deliberately not rendered
    // until this admin has successfully answered the call.
    if (activeCallerMarkers.has(String(alertId))) showCallerLocationPing(alertId, alert);
}

function renderActiveCallerMarkers() {
    // Existing alert history is cached for location lookup only. It must not
    // replace the side panel's default "Waiting for call..." state.
}

function cacheCallerLocationAlert(alert) {
    if (alert?.id) activeCallerAlerts.set(String(alert.id), alert);
}

function drainPendingRealtimeIncomingAlerts() {
    if (typeof window.handleEmergencyAlertIncomingCall !== 'function') return;
    const queued = [...pendingRealtimeIncomingAlerts.values()];
    pendingRealtimeIncomingAlerts.clear();
    queued.forEach(alert => window.handleEmergencyAlertIncomingCall(alert, { source: 'realtime', eventType: 'INSERT' }));
}

async function showClaimedCallerLocation(alertId) {
    const id = String(alertId || '');
    let alert = activeCallerAlerts.get(id);
    if (!alert && window.supabaseClient && id) {
        const { data, error } = await window.supabaseClient.from('emergency_alerts').select('*').eq('id', id).maybeSingle();
        if (error) {
            console.error('[Caller Location] Failed to read claimed alert:', error);
            return false;
        }
        alert = data;
        if (alert) activeCallerAlerts.set(id, alert);
    }
    if (!alert) {
        console.warn('[Caller Location] No alert data available for claimed call:', id);
        return false;
    }
    return showCallerLocationPing(id, alert, { recenter: true });
}

async function loadActiveCallerLocations() {
    if (!window.supabaseClient) return;
    const { data, error } = await window.supabaseClient.from('emergency_alerts').select('*').order('created_at', { ascending: false });
    if (error) {
        console.error('[Caller Location] Failed to load emergency alerts:', error);
        return;
    }
    // Historical rows are location lookup data only. Fetching them must never
    // manufacture an incoming call during page initialization.
    (data || []).forEach(alert => syncCallerLocationAlert(alert, { notifyIncoming: false }));
}

function subscribeToCallerLocations() {
    if (!window.supabaseClient || callerLocationChannel) return;
    callerLocationChannel = window.supabaseClient.channel('caller-location-emergency-alerts')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'emergency_alerts' }, payload => {
            console.log('[Emergency Alerts Realtime]', { eventType: payload.eventType, newRecord: payload.new, oldRecord: payload.old });
            console.log('[Call Debug] emergency_alerts realtime event received');
            console.log('[Call Debug] Event type:', payload.eventType);
            const alert = payload.new || payload.old;
            if (payload.eventType === 'DELETE') clearCallerLocationPing(alert?.id);
            else syncCallerLocationAlert(alert, { notifyIncoming: true, eventType: payload.eventType });
        })
        .subscribe((status, error) => console.log('[Caller Location] Supabase subscription:', status, error || ''));
    loadActiveCallerLocations().catch(error => console.error('[Caller Location] Initial load failed:', error));
}

function centerMap() {
    if (!map) return;
    map.setView([10.7202, 122.5525], 13, { animate: true });
}

function toggleAll() {
    if (!map) return;
    const allVisible = map.hasLayer(window.policeLayer) && map.hasLayer(window.fireLayer) && map.hasLayer(window.hospitalLayer);
    [window.policeLayer, window.fireLayer, window.hospitalLayer].forEach(l => allVisible ? map.removeLayer(l) : l.addTo(map));
    refreshToggleState();
}
function togglePolice() {
    if (!map) return;
    map.hasLayer(window.policeLayer) ? map.removeLayer(window.policeLayer) : window.policeLayer.addTo(map);
    refreshToggleState();
}
function toggleFire() {
    if (!map) return;
    map.hasLayer(window.fireLayer) ? map.removeLayer(window.fireLayer) : window.fireLayer.addTo(map);
    refreshToggleState();
}
function toggleHospital() {
    if (!map) return;
    map.hasLayer(window.hospitalLayer) ? map.removeLayer(window.hospitalLayer) : window.hospitalLayer.addTo(map);
    refreshToggleState();
}
function refreshToggleState() {
    if (!map) return;
    const allVisible = map.hasLayer(window.policeLayer) && map.hasLayer(window.fireLayer) && map.hasLayer(window.hospitalLayer);
    ['btnPolice', 'btnFire', 'btnHospital'].forEach((btnId) => {
        const layerMap = { btnPolice: window.policeLayer, btnFire: window.fireLayer, btnHospital: window.hospitalLayer };
        const btn = document.getElementById(btnId);
        if (!btn) return;
        btn.style.opacity = map.hasLayer(layerMap[btnId]) ? '1' : '0.45';
    });
    const allBtn = document.getElementById('btnAll');
    if (allBtn) allBtn.textContent = allVisible ? 'Hide All Stations' : 'Show All Stations';
}

function normalizeEmergencyCategory(category) {
    const value = String(category || '').toLowerCase().trim();
    if (value === 'police') return 'Police';
    if (value === 'fire') return 'Fire';
    if (value === 'medic' || value === 'medical' || value === 'hospital') return 'Medic';
    if (value.includes('obstruction') || value.includes('blocked') || value.includes('road')) return 'Police';
    return null;
}

function escapeMapHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function calculateDistanceKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(distanceKm) {
    if (!Number.isFinite(distanceKm)) return '';
    return distanceKm < 1 ? `${Math.round(distanceKm * 1000)} m away` : `${distanceKm.toFixed(2)} km away`;
}

function getAvailableStationCount(category) {
    const agencyType = normalizeEmergencyCategory(category);
    if (!agencyType) return 0;
    return Array.isArray(window.validAgencies?.[agencyType]) ? window.validAgencies[agencyType].length : 0;
}

function getNearestAgencies(category, lat, lng, limit = 3) {
    const agencyType = normalizeEmergencyCategory(category);
    const agencies = window.validAgencies?.[agencyType] || [];
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (!agencyType || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];

    return agencies
        .map(([name, aLat, aLng, hotline]) => ({
            name,
            type: agencyType,
            hotline: hotline || getStationContact(name),
            distanceKm: calculateDistanceKm(latitude, longitude, aLat, aLng)
        }))
        .sort((a, b) => a.distanceKm - b.distanceKm)
        .slice(0, limit);
}

const POLICE_HOTLINES = Object.freeze({
    'PS1 City Proper': '0998-598-6242',
    'PS2 La Paz': '0998-598-6244',
    'PS3 Jaro': '0998-598-6246',
    'PS4 Molo': '0998-598-6248',
    'PS5 Mandurriao': '0998-598-6250',
    'PS6 Arevalo': '0998-598-6252',
    'PS7 City Proper': '0947-996-6568',
    'PS8 Brgy. Obrero': '0908-689-6098',
    'ICPO Police Station 9': '0908-322-8457',
    'ICPO Police Station 10': '0908-308-0940'
});

const HOSPITAL_CONTACT = '0919-066-1554';

const FIRE_HOTLINES = Object.freeze({
    'Arevalo Fire Sub-Station': '(033) 321 1096',
    'Sto. Niño Sur Fire Sub-Station': '(033) 314 7631',
    'BFP JARO FIRE SUB STATION': '(033) 500 0217',
    'ICARE Fire station': '0919-066-2333',
    'La Paz Fire Sub-Station': '(033) 320 6963',
    'Mandurriao Fire Sub-Station': '(033) 321 0779',
    'Old Molo Fire Station': '(033) 336 0639',
    'Bo. Obrero Fire Sub-Station': '(033) 335 1965',
    'San Isidro Fire Sub-Station': '(033) 330 1507',
    'Alta Tierra Fire Sub-station': '(033) 323 5139',
    'Federation Iloilo Fire Station': '(033) 337 9760',
    'BFP Iloilo': '500-5026'
});

const stationContactMap = {};
for (const [name, contact] of Object.entries(POLICE_HOTLINES)) {
    stationContactMap[name.trim()] = contact;
}
for (const [name, contact] of Object.entries(FIRE_HOTLINES)) {
    stationContactMap[name.trim()] = contact;
}
for (const [name, contact] of Object.entries({
    'Western Visayas Medical Center (Public)': HOSPITAL_CONTACT,
    'Iloilo Mission Hospital': HOSPITAL_CONTACT,
    "St. Paul's Hospital Iloilo": HOSPITAL_CONTACT,
    "Iloilo Doctors' Hospital": HOSPITAL_CONTACT,
    'The Medical City Iloilo': HOSPITAL_CONTACT,
    'West Visayas State University Medical Center': HOSPITAL_CONTACT,
    'QualiMed Hospital Iloilo': HOSPITAL_CONTACT,
    'Medicus Medical Center': HOSPITAL_CONTACT,
    "AMOSUP Seamen's Hospital": HOSPITAL_CONTACT
})) {
    stationContactMap[name.trim()] = contact;
}

function getStationContact(stationName) {
    const name = String(stationName || '').trim();
    if (!name) return null;
    return stationContactMap[name] || null;
}

function getRecommendedPoliceStation(lat, lng) {
    const results = getNearestAgencies('Police', lat, lng, 1);
    if (!results.length) return null;
    const nearest = results[0];
    return {
        name: nearest.name,
        hotline: nearest.hotline || getStationContact(nearest.name),
        distanceKm: nearest.distanceKm
    };
}

function getRecommendedFireStation(lat, lng) {
    const results = getNearestAgencies('Fire', lat, lng, 1);
    if (!results.length) return null;
    const nearest = results[0];
    return {
        name: nearest.name,
        hotline: nearest.hotline || getStationContact(nearest.name),
        distanceKm: nearest.distanceKm
    };
}

function getRecommendedHospital(lat, lng) {
    const results = getNearestAgencies('Medic', lat, lng, 1);
    if (!results.length) return null;
    const nearest = results[0];
    return {
        name: nearest.name,
        hotline: nearest.hotline || getStationContact(nearest.name),
        distanceKm: nearest.distanceKm
    };
}

function closeCategoryReports() {
    const panel = document.getElementById('categoryReportsPanel');
    if (panel) panel.classList.add('hidden');
}

function showNewReportToast(report) {
    const reportId = String(report?.id || '');
    if (!reportId || activeIncomingReportId === reportId || incomingReportQueue.some(item => String(item?.id) === reportId)) return;
    incomingReportQueue.push(report);
    displayNextNewReportToast();
}

function displayNextNewReportToast() {
    if (activeIncomingReportId || !incomingReportQueue.length) return;
    const targetSlot = document.querySelector('.new-report-toast-slot');
    if (!targetSlot) return;

    const report = incomingReportQueue.shift();
    const reportId = String(report?.id || '');
    if (!reportId) {
        displayNextNewReportToast();
        return;
    }
    activeIncomingReportId = reportId;

    const category = report.category ? String(report.category).toUpperCase() : 'EMERGENCY';
    const desc = report.description ? `: ${escapeMapHtml(String(report.description))}` : '';
    const rawTime = report.created_at ? parseReportTimestamp(report.created_at) : new Date();
    const time = rawTime && !Number.isNaN(rawTime.getTime())
        ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }).format(rawTime)
        : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }).format(new Date());
    const location = getNotificationLocation(report) || 'Location unavailable';
    const html = `<strong>${escapeMapHtml(category)}</strong>${desc}<br><span style="opacity:.9">${escapeMapHtml(location)}</span><br><span style="opacity:.75">${escapeMapHtml(time)}</span>`;

    const text = targetSlot.querySelector('.toast-text');
    if (!text) {
        activeIncomingReportId = null;
        displayNextNewReportToast();
        return;
    }

    text.innerHTML = html;
    targetSlot.classList.remove('hidden');
    targetSlot.dataset.active = 'true';
    targetSlot.dataset.reportId = String(report.id || '');
    targetSlot.setAttribute('role', 'button');
    targetSlot.setAttribute('tabindex', '0');
    targetSlot.setAttribute('aria-label', `Open ${category} emergency report`);
    targetSlot.onclick = () => handleNotificationClick(null, report.id);
    targetSlot.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleNotificationClick(null, report.id);
        }
    };

    clearTimeout(targetSlot._timeout);
    targetSlot._timeout = setTimeout(() => {
        if (targetSlot.dataset.active === 'true') {
            targetSlot.classList.add('hidden');
            targetSlot.dataset.active = 'false';
            activeIncomingReportId = null;
            displayNextNewReportToast();
        }
    }, 3000);
}

function refreshIncomingReportToastLocation(report) {
    const targetSlot = document.querySelector('.new-report-toast-slot');
    if (!targetSlot || targetSlot.dataset.active !== 'true') return;
    if (String(targetSlot.dataset.reportId || '') !== String(report?.id || '')) return;

    const text = targetSlot.querySelector('.toast-text');
    if (!text) return;
    const category = report?.category ? String(report.category).toUpperCase() : 'EMERGENCY';
    const desc = report?.description ? `: ${escapeMapHtml(String(report.description))}` : '';
    const rawTime = report?.created_at ? parseReportTimestamp(report.created_at) : new Date();
    const time = rawTime && !Number.isNaN(rawTime.getTime())
        ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }).format(rawTime)
        : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: window.SAFEZONE_TIME_ZONE || 'Asia/Manila' }).format(new Date());
    text.innerHTML = `<strong>${escapeMapHtml(category)}</strong>${desc}<br><span style="opacity:.9">${escapeMapHtml(getNotificationLocation(report) || 'Location unavailable')}</span><br><span style="opacity:.75">${escapeMapHtml(time)}</span>`;
}

function showCategoryReports(category) {
    const panel = document.getElementById('categoryReportsPanel');
    const titleEl = document.getElementById('categoryReportsTitle');
    const listEl = document.getElementById('categoryReportsList');
    const noReportsEl = document.getElementById('categoryNoReports');

    if (!panel || !listEl) return;

    const reports = [];
    if (window.incidentLayer) {
        window.incidentLayer.eachLayer(layer => {
            if (normalizeEmergencyCategory(layer.incidentCategory) === category) {
                reports.push({
                    id: layer.incidentId,
                    category: layer.incidentCategory,
                    lat: layer.getLatLng().lat,
                    lng: layer.getLatLng().lng
                });
            }
        });
    }

    reports.sort((a, b) => String(b.id).localeCompare(String(a.id)));

    if (titleEl) titleEl.textContent = category;

    if (!reports.length) {
        listEl.innerHTML = '';
        if (noReportsEl) noReportsEl.classList.remove('hidden');
    } else {
        if (noReportsEl) noReportsEl.classList.add('hidden');
        listEl.innerHTML = reports.map(r => `
            <div class="bg-white/60 rounded-lg p-3 flex items-center justify-between mb-1 last:mb-0">
                <div>
                    <p class="text-gray-800 font-bold text-xs uppercase">${escapeMapHtml(r.category)}</p>
                    <p class="text-gray-600 text-xs">${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}</p>
                </div>
                <button onclick="panToIncident('${r.id}'); closeCategoryReports();" class="bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-semibold px-2 py-1 rounded ml-2 shrink-0">View</button>
            </div>
        `).join('');
    }

    panel.classList.remove('hidden');
}

function showAllReports() {
    const panel = document.getElementById('categoryReportsPanel');
    const titleEl = document.getElementById('categoryReportsTitle');
    const listEl = document.getElementById('categoryReportsList');
    const noReportsEl = document.getElementById('categoryNoReports');

    if (!panel || !listEl) return;

    const reports = [];
    if (window.incidentLayer) {
        window.incidentLayer.eachLayer(layer => {
            reports.push({
                id: layer.incidentId,
                category: layer.incidentCategory,
                lat: layer.getLatLng().lat,
                lng: layer.getLatLng().lng
            });
        });
    }

    reports.sort((a, b) => String(b.id).localeCompare(String(a.id)));

    if (titleEl) titleEl.textContent = 'All Reports';

    if (!reports.length) {
        listEl.innerHTML = '';
        if (noReportsEl) noReportsEl.classList.remove('hidden');
    } else {
        if (noReportsEl) noReportsEl.classList.add('hidden');
        listEl.innerHTML = reports.map(r => `
            <div class="bg-white/60 rounded-lg p-3 flex items-center justify-between mb-1 last:mb-0">
                <div>
                    <p class="text-gray-800 font-bold text-xs uppercase">${escapeMapHtml(r.category)}</p>
                    <p class="text-gray-600 text-xs">${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}</p>
                </div>
                <button onclick="panToIncident('${r.id}'); closeCategoryReports();" class="bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-semibold px-2 py-1 rounded ml-2 shrink-0">View</button>
            </div>
        `).join('');
    }

    panel.classList.remove('hidden');
}

function updateActiveCounters() {
    const counts = { Police: 0, Fire: 0, Medic: 0 };
    if (window.incidentLayer) {
        window.incidentLayer.eachLayer(layer => {
            const category = normalizeEmergencyCategory(layer.incidentCategory);
            if (category) counts[category] += 1;
        });
    }
    const policeEl = document.getElementById('policeCount');
    const fireEl = document.getElementById('fireCount');
    const medicEl = document.getElementById('medicCount');
    if (policeEl) policeEl.textContent = counts.Police;
    if (fireEl) fireEl.textContent = counts.Fire;
    if (medicEl) medicEl.textContent = counts.Medic;
    updateIncidentAnalyticsBar();
    updateReportsList();
}

function getIncidentAnalyticsCategory(category) {
    const normalized = normalizeEmergencyCategory(category);
    return normalized === 'Medic' ? 'Medical' : normalized;
}

function updateIncidentAnalyticsBar(records = window.allIncidentRecords) {
    const counts = { Police: 0, Medical: 0, Fire: 0, Active: 0, Responding: 0 };
    const seenIds = new Set();

    (Array.isArray(records) ? records : []).forEach(report => {
        const id = String(report?.id || '');
        if (id && seenIds.has(id)) return;
        if (id) seenIds.add(id);

        const status = String(report?.status || '').toLowerCase().trim();
        if (status !== 'active' && status !== 'responding') return;

        if (status === 'active') counts.Active += 1;
        if (status === 'responding') counts.Responding += 1;

        const category = getIncidentAnalyticsCategory(report?.category);
        if (category === 'Police' || category === 'Medical' || category === 'Fire') {
            counts[category] += 1;
        }
    });

    const values = {
        mapAnalyticsPolice: counts.Police,
        mapAnalyticsMedical: counts.Medical,
        mapAnalyticsFire: counts.Fire,
        mapAnalyticsActive: counts.Active,
        mapAnalyticsResponding: counts.Responding
    };
    Object.entries(values).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (element) element.textContent = String(value);
    });
}

function upsertIncidentAnalyticsRecord(report) {
    if (!report?.id) return;
    const id = String(report.id);
    const records = Array.isArray(window.allIncidentRecords) ? window.allIncidentRecords : [];
    const exists = records.some(item => String(item?.id) === id);
    window.allIncidentRecords = exists
        ? records.map(item => String(item?.id) === id ? report : item)
        : [report, ...records];
    updateIncidentAnalyticsBar();
}

function removeIncidentAnalyticsRecord(incidentId) {
    const id = String(incidentId || '');
    if (!Array.isArray(window.allIncidentRecords)) return;
    window.allIncidentRecords = window.allIncidentRecords.filter(item => String(item?.id) !== id);
    updateIncidentAnalyticsBar();
}

function updateReportsList() {
    const listEl = document.getElementById('reportsList');
    const noReportsEl = document.getElementById('noReports');
    if (!listEl) return;

    const reports = [];
    if (window.incidentLayer) {
        window.incidentLayer.eachLayer(layer => {
            reports.push({
                id: layer.incidentId,
                category: layer.incidentCategory,
                lat: layer.getLatLng().lat,
                lng: layer.getLatLng().lng
            });
        });
    }

    if (!reports.length) {
        listEl.innerHTML = '';
        if (noReportsEl) noReportsEl.classList.remove('hidden');
        return;
    }

    if (noReportsEl) noReportsEl.classList.add('hidden');
    listEl.innerHTML = reports.map(r => `
        <div class="bg-white/20 rounded-lg p-3 flex items-center justify-between">
            <div>
                <p class="text-white font-bold text-sm uppercase">${escapeMapHtml(r.category)}</p>
                <p class="text-white/70 text-xs">${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}</p>
            </div>
            <button onclick="panToIncident('${r.id}')" class="bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold px-3 py-1 rounded">View</button>
        </div>
    `).join('');
}

function normalizeNotificationStatus(status) {
    const value = String(status || '').toLowerCase().trim();
    if (value === 'en_route' || value === 'en route' || value === 'en-route' || value === 'assigned') return 'RESPONDING';
    if (value.includes('respond')) return 'RESPONDING';
    if (value.includes('settle') || value.includes('resolve') || value === 'completed') return 'SETTLED';
    if (value.includes('cancel')) return 'CANCELLED';
    return 'ACTIVE';
}

function isTerminalIncidentStatus(status) {
    const value = String(status || '').toLowerCase().trim();
    return ['settled', 'resolved', 'completed', 'cancelled', 'canceled'].includes(value);
}

// Marker colors use the raw database workflow status. Legacy assigned/en_route
// values are treated as responding for display compatibility only.
function getIncidentMarkerStatus(status) {
    const value = String(status || '').toLowerCase().trim();
    if (isTerminalIncidentStatus(value)) return 'TERMINAL';
    if (value === 'en_route' || value === 'en route' || value === 'en-route' || value === 'responding') return 'ORANGE';
    return 'DEFAULT';
}

function getNotificationStatusPriority(status) {
    const normalized = normalizeNotificationStatus(status);
    if (normalized === 'ACTIVE' || normalized === 'RESPONDING' || normalized === 'ASSIGNED') return 0;
    if (normalized === 'SETTLED') return 1;
    if (normalized === 'CANCELLED') return 2;
    return 0;
}

function formatDetailValue(value) {
    if (typeof value === 'object') {
        return JSON.stringify(value, null, 2);
    }
    return String(value);
}

function getHandledBySectionHtml(report) {
    if (report.handled_by) {
        return `
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Handled By</dt>
                <dd class="mt-1 break-words text-sm text-slate-800">
                     <div class="font-semibold text-slate-900">${escapeMapHtml(report.handled_by)}</div>
                    <div class="text-xs text-slate-500"> ${escapeMapHtml(getHandlingStatus(report))}</div>
                </dd>
            </div>
        `;
    }

    if (['settled', 'resolved', 'cancelled'].includes(String(report.status || '').toLowerCase().trim())) {
        return '';
    }

    return '';
}

function getTypeBadge(type) {
    const styles = {
        Fire: 'bg-red-50 text-red-700 ring-red-600/20',
        Medic: 'bg-blue-50 text-blue-700 ring-blue-600/20',
        Police: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20',
        Unknown: 'bg-slate-100 text-slate-600 ring-slate-500/20'
    };
    return `<span class="inline-flex min-w-[92px] justify-center rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${styles[type] || styles.Unknown}">${escapeMapHtml(type)}</span>`;
}

function openMapReportDetails(report) {
    const id = report?.id;
    const status = normalizeNotificationStatus(report.status);
    const type = getNotificationCategory(report.category);
    const deviceId = getReporterDeviceId(report);
    const imageUrl = getNotificationImageUrl(report);
    const description = String(report.description || 'No description provided');
    const location = getNotificationLocation(report);
    const timestamp = formatNotificationTimestamp(report);
    const lat = Number(report.latitude ?? report.lat);
    const lng = Number(report.longitude ?? report?.long ?? report?.lng ?? report?.longtitude);
    const isTerminal = status === 'SETTLED' || status === 'CANCELLED';

    if (!isTerminal && Number.isFinite(lat) && Number.isFinite(lng) && map) {
        map.flyTo([lat, lng], 15, { animate: true });
    }

    const modal = document.getElementById('detailsModal');
    const content = document.getElementById('detailsContent');
    const title = document.getElementById('detailsTitle');
    if (!modal || !content) return;

    const workflowAction = getReportWorkflowAction(report);
    modal.dataset.reportId = String(report?.id || '');

    content.innerHTML = `
        <div class="grid gap-5 lg:grid-cols-[180px_1fr]">
            ${imageUrl ? `
                <div>
                    <button type="button" class="block overflow-hidden rounded-lg border border-slate-200 bg-slate-100 shadow-sm" onclick="window.openLightbox('${escapeMapHtml(imageUrl)}')">
                        <img src="${escapeMapHtml(imageUrl)}" alt="Report attachment" class="h-44 w-full object-cover">
                    </button>
                </div>
                <div class="space-y-4">
                    <div class="flex flex-wrap items-center gap-2">
                        ${getTypeBadge(type)}
                        <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">${escapeMapHtml(timestamp)}</span>
                    </div>
                    <div>
                        <p class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</p>
                        <p class="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeMapHtml(description)}</p>
                    </div>
                </div>
            ` : `
                <div class="col-span-full space-y-4">
                    <div class="flex flex-wrap items-center gap-2">
                        ${getTypeBadge(type)}
                        <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">${escapeMapHtml(timestamp)}</span>
                    </div>
                    <div>
                        <p class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</p>
                        <p class="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeMapHtml(description)}</p>
                    </div>
                </div>
            `}
        </div>
        <dl class="mt-5 grid gap-3 sm:grid-cols-2">
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Status</dt>
                <dd class="mt-1 break-words text-sm text-slate-800"><span class="rounded-full px-2 py-0.5 text-xs font-semibold ${getNotificationBadgeClass(status)}">${escapeMapHtml(status)}</span></dd>
            </div>
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Reporter Device ID</dt>
                <dd class="mt-1 break-words text-sm text-slate-800">${deviceId ? escapeMapHtml(deviceId) : '-'}</dd>
            </div>
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Location Information</dt>
                <dd class="mt-2 space-y-2 text-sm text-slate-800">
                    <div><span class="block text-xs font-semibold text-slate-500">Location Name</span><span id="mapReportLocationName" class="mt-1 block break-words font-medium">${escapeMapHtml(location)}</span></div>
                    ${Number.isFinite(lat) && Number.isFinite(lng) ? `<div class="border-t border-slate-200 pt-2"><span class="block text-xs font-semibold text-slate-500">Location Coordinates</span><span class="mt-1 block break-all font-mono text-sm text-slate-800">${escapeMapHtml(`${lat.toFixed(6)}, ${lng.toFixed(6)}`)}</span></div>` : ''}
                </dd>
            </div>
            ${metaFields || ''}
            ${getHandledBySectionHtml(report)}
        </dl>
        ${workflowAction ? `
            <div class="mt-5 flex justify-end border-t border-slate-200 pt-4">
                <button type="button" data-report-workflow-id="${escapeMapHtml(report.id)}" onclick="window.advanceReportWorkflow('${escapeMapHtml(report.id)}')" class="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60">${escapeMapHtml(workflowAction.label)}</button>
            </div>
        ` : ''}
    `;

    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function openNotificationDetailsModal(report) {
    console.log('[Notification] Opening modal for report:', report);
    const status = normalizeNotificationStatus(report.status);
    const type = getNotificationCategory(report.category);
    const deviceId = getReporterDeviceId(report);
    const imageUrl = getNotificationImageUrl(report);
    const description = String(report.description || 'No description provided');
    const location = getNotificationReadableLocation(report);
    const timestamp = formatNotificationTimestamp(report);
    const settledAt = status === 'SETTLED' ? formatSettledAt(report.resolved_at) : '';

    const modal = document.getElementById('notificationDetailsModal');
    const content = document.getElementById('notificationDetailsContent');
    const title = document.getElementById('notificationDetailsTitle');
    if (!modal || !content) return;
    modal.dataset.reportId = String(report?.id || '');

    if (title) {
        title.textContent = `${type} report - ${timestamp}`;
    }

    const reporterName = report.reporter_name || report.reporterName || report.name || report.fullname || null;
    const contactNumber = report.phone_number || report.contact_number || report.contactNumber || report.phone || null;

    const metaFields = Object.entries(report)
        .filter(([key, value]) => {
            if (!value && value !== 0) return false;
            const excluded = ['id','category','status','description','latitude','longitude','lat','lng','longtitude','image_url','created_at','updated_at','resolved_at','device_id','reporter_device_id','reporter_name','phone_number','location','location_name','address','handled_by'];
            if (excluded.includes(key)) return false;
            return true;
        })
        .map(([key, value]) => `
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">${escapeMapHtml(key.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()))}</dt>
                <dd class="mt-1 break-words text-sm text-slate-800">${escapeMapHtml(formatDetailValue(value))}</dd>
            </div>
        `).join('');

    content.innerHTML = `
        <div class="grid gap-5 lg:grid-cols-[180px_1fr]">
            ${imageUrl ? `
                <div>
                    <button type="button" class="block overflow-hidden rounded-lg border border-slate-200 bg-slate-100 shadow-sm" onclick="window.openLightbox('${escapeMapHtml(imageUrl)}')">
                        <img src="${escapeMapHtml(imageUrl)}" alt="Report attachment" class="h-44 w-full object-cover">
                    </button>
                </div>
                <div class="space-y-4">
                    <div class="flex flex-wrap items-center gap-2">
                        ${getTypeBadge(type)}
                        <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">${escapeMapHtml(timestamp)}</span>
                    </div>
                    <div>
                        <p class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</p>
                        <p class="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeMapHtml(description)}</p>
                    </div>
                </div>
            ` : `
                <div class="col-span-full space-y-4">
                    <div class="flex flex-wrap items-center gap-2">
                        ${getTypeBadge(type)}
                        <span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">${escapeMapHtml(timestamp)}</span>
                    </div>
                    <div>
                        <p class="text-xs font-bold uppercase tracking-wide text-slate-500">Description</p>
                        <p class="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-800">${escapeMapHtml(description)}</p>
                    </div>
                </div>
            `}
        </div>
        <dl class="mt-5 grid gap-3 sm:grid-cols-2">
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Status</dt>
                <dd class="mt-1 break-words text-sm text-slate-800"><span class="rounded-full px-2 py-0.5 text-xs font-semibold ${getNotificationBadgeClass(status)}">${escapeMapHtml(status)}</span></dd>
            </div>
            ${status === 'SETTLED' ? `
                <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Settled At</dt>
                    <dd class="mt-1 break-words text-sm font-semibold text-slate-800">${escapeMapHtml(settledAt)}</dd>
                </div>
            ` : ''}
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Reporter Device ID</dt>
                <dd class="mt-1 break-words text-sm text-slate-800">${deviceId ? escapeMapHtml(deviceId) : '-'}</dd>
            </div>
            <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
                <dt class="text-xs font-bold uppercase tracking-wide text-slate-500">Location Information</dt>
                <dd class="mt-2 space-y-2 text-sm text-slate-800">
                    <div><span class="block text-xs font-semibold text-slate-500">Location Name</span><span id="notificationReportLocationName" class="mt-1 block break-words font-medium">${escapeMapHtml(location)}</span></div>
                </dd>
            </div>
            ${metaFields || ''}
            ${getHandledBySectionHtml(report)}
        </dl>
    `;

    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeNotificationDetailsModal() {
    const modal = document.getElementById('notificationDetailsModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
}

function getNotificationCategory(category) {
    return normalizeEmergencyCategory(category) || 'Police';
}

function getNotificationIcon(category) {
    const type = getNotificationCategory(category);
    if (type === 'Fire') return 'images/fire.png';
    if (type === 'Medic') return 'images/hospital.png';
    return 'images/police.png';
}

function getNotificationBadgeClass(status) {
    if (status === 'SETTLED') return 'bg-emerald-100 text-emerald-700';
    if (status === 'RESPONDING' || status === 'EN ROUTE') return 'bg-amber-100 text-amber-700';
    if (status === 'CANCELLED') return 'bg-rose-100 text-rose-700';
    if (status === 'ASSIGNED') return 'bg-indigo-100 text-indigo-700';
    return 'bg-sky-100 text-sky-700';
}

function getNotificationImageUrl(report) {
    const candidate = report?.image_url || report?.photo_url || '';
    if (!candidate) return '';
    if (/^https?:\/\//i.test(candidate)) return candidate;
    const baseUrl = typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : 'https://zjedyulcrxcttbukbynh.supabase.co';
    return `${baseUrl}/storage/v1/object/public/report-images/${candidate}`;
}

function getReporterDeviceId(report) {
    return report?.device_id || report?.deviceId || report?.reporter_device_id || report?.reporter_device || '';
}

function getNotificationLocation(report) {
    if (typeof window.getReportLocationDisplay === 'function') return window.getReportLocationDisplay(report);

    const lat = Number(report?.latitude ?? report?.lat);
    const lng = Number(report?.longitude ?? report?.long ?? report?.lng ?? report?.longtitude);
    return Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '';
}

function getNotificationReadableLocation(report) {
    return getNotificationLocation(report) || 'Location unavailable';
}

function formatNotificationTimestamp(report) {
    const raw = report?.created_at || report?.updated_at || report?.timestamp || new Date().toISOString();
    const date = parseReportTimestamp(raw);
    if (Number.isNaN(date.getTime())) return 'Unknown time';
    const timeZone = window.SAFEZONE_TIME_ZONE || 'Asia/Manila';
    const dateLabel = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', timeZone }).format(date);
    const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone }).format(date);
    return `${dateLabel} ${timeLabel}`;
}

function formatSettledAt(value) {
    const date = parseReportTimestamp(value);
    if (Number.isNaN(date.getTime())) return 'Not available';

    const timeZone = window.SAFEZONE_TIME_ZONE || 'Asia/Manila';
    const dateLabel = new Intl.DateTimeFormat('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone
    }).format(date);
    const timeLabel = new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone
    }).format(date);
    return `${dateLabel} • ${timeLabel}`;
}

function updateNotificationToggle() {
    const toggle = document.getElementById('notificationToggle');
    const countEl = document.getElementById('notificationCount');
    if (!toggle && !countEl) return;

    const activeCount = Array.isArray(window.allIncidents)
        ? window.allIncidents.filter(report => !['SETTLED', 'CANCELLED'].includes(normalizeNotificationStatus(report?.status))).length
        : 0;
    if (countEl) countEl.textContent = String(activeCount);
    if (toggle) {
        toggle.setAttribute('aria-expanded', notificationPanelOpen ? 'true' : 'false');
        toggle.classList.toggle('ring-2', notificationPanelOpen);
        toggle.classList.toggle('ring-blue-300', notificationPanelOpen);
    }
}

function toggleNotificationPanel(force) {
    const panel = document.getElementById('notificationPanel');
    if (!panel) return;

    notificationPanelOpen = typeof force === 'boolean' ? force : !notificationPanelOpen;
    panel.classList.toggle('hidden', !notificationPanelOpen);
    updateNotificationToggle();
    if (notificationPanelOpen) renderNotificationPanel();
}

function renderNotificationPanel() {
    const listEl = document.getElementById('notificationList');
    updateNotificationToggle();
    if (!listEl) return;

    const seen = new Set();
    const items = [];
    if (Array.isArray(window.allIncidents)) {
        window.allIncidents.forEach(report => {
            const id = String(report.id);
            if (seen.has(id)) return;
            seen.add(id);
            const category = getNotificationCategory(report.category);
            if (notificationFilter !== 'All' && category !== notificationFilter) return;
            items.push({ report, category });
        });
    }

    items.sort((a, b) => {
        const aPriority = getNotificationStatusPriority(a.report?.status);
        const bPriority = getNotificationStatusPriority(b.report?.status);
        if (aPriority !== bPriority) return aPriority - bPriority;

        const aTime = parseReportTimestamp(a.report?.created_at || a.report?.updated_at || 0).getTime();
        const bTime = parseReportTimestamp(b.report?.created_at || b.report?.updated_at || 0).getTime();
        return bTime - aTime;
    });

    if (!items.length) {
        listEl.innerHTML = `
            <div class="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 p-4 text-center text-sm text-slate-500">
                No notifications match the current filter.
            </div>
        `;
        return;
    }

    listEl.innerHTML = items.map(({ report, category }) => {
        const status = normalizeNotificationStatus(report.status);
        const deviceId = getReporterDeviceId(report);
        const imageUrl = getNotificationImageUrl(report);
        const isSelected = String(selectedNotificationId) === String(report.id);
        const description = String(report.description || 'No description provided').slice(0, 140);
        const clickHandler = `handleNotificationClick(event, '${report.id}')`;
        return `
            <button type="button"
                onclick="${clickHandler}"
                class="notification-card w-full rounded-xl border ${isSelected ? 'selected' : 'border-slate-200 bg-white/95'} p-3 text-left shadow-sm hover:border-blue-300 hover:shadow-md">
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-start gap-2">
                        <div class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100">
                            <img src="${getNotificationIcon(category)}" alt="${escapeMapHtml(category)}" class="h-5 w-5 object-contain" onerror="this.style.visibility='hidden'">
                        </div>
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <p class="text-sm font-semibold uppercase tracking-wide text-slate-800">${escapeMapHtml(category)}</p>
                                <span class="rounded-full px-2 py-0.5 text-xs font-semibold ${getNotificationBadgeClass(status)}">${escapeMapHtml(status)}</span>
                            </div>
                            <p class="mt-1 text-sm text-slate-700 line-clamp-3">${escapeMapHtml(description)}</p>
                        </div>
                    </div>
                </div>
                <div class="mt-3 space-y-1.5 text-xs text-slate-600">
                    ${deviceId ? `<p><span class="font-semibold text-slate-700">Reporter ID:</span> ${escapeMapHtml(deviceId)}</p>` : ''}
                    <p><span class="font-semibold text-slate-700">Time:</span> ${escapeMapHtml(formatNotificationTimestamp(report))}</p>
                    <p><span class="font-semibold text-slate-700">Location:</span> ${escapeMapHtml(getNotificationLocation(report))}</p>
                    ${report.handled_by ? `<p><span class="font-semibold text-slate-700">Handled By:</span> ${escapeMapHtml(report.handled_by)}</p>` : ''}
                </div>
                ${imageUrl ? `<img src="${escapeMapHtml(imageUrl)}" alt="Incident preview" class="mt-3 h-24 w-full rounded-lg object-cover border border-slate-200" onerror="this.style.display='none'">` : ''}
            </button>
        `;
    }).join('');
}

function focusReportOnMap(id, report) {
    const status = normalizeNotificationStatus(report?.status);
    if (status === 'SETTLED' || status === 'CANCELLED') return false;

    if (!map) return false;

    const reportLat = Number(report?.latitude ?? report?.lat);
    const reportLng = Number(report?.longitude ?? report?.long ?? report?.longtitude);

    let marker = null;
    if (window.incidentLayer) {
        window.incidentLayer.eachLayer(layer => {
            if (!marker && String(layer.incidentId) === String(id)) {
                marker = layer;
            }
        });
    }

    const latLng = marker?.getLatLng?.()
        || (Number.isFinite(reportLat) && Number.isFinite(reportLng) ? L.latLng(reportLat, reportLng) : null);

    if (!latLng) return false;

    window.incidentLayer?.eachLayer(layer => {
        const element = layer.getElement?.();
        if (element) element.classList.remove('safezone-notification-marker-highlight');
        if (layer._safezoneHighlightTimeout) {
            clearTimeout(layer._safezoneHighlightTimeout);
            layer._safezoneHighlightTimeout = null;
        }
    });

    let highlightAfterPanCompleted = false;
    const highlightMarker = () => {
        if (highlightAfterPanCompleted) return;
        highlightAfterPanCompleted = true;

        if (marker?.getElement) {
            const element = marker.getElement();
            if (element) {
                element.classList.add('safezone-notification-marker-highlight');
                marker._safezoneHighlightTimeout = setTimeout(() => {
                    element.classList.remove('safezone-notification-marker-highlight');
                    marker._safezoneHighlightTimeout = null;
                }, 3000);
            }
        } else if (typeof marker === 'function') {
            // No associated marker; coordinates were navigated successfully.
        }
    };

    map.once('moveend', highlightMarker);
    map.panTo(latLng, { animate: true, duration: 0.5 });

    // Some browsers may not emit moveend when the target is already centered.
    setTimeout(() => {
        if (!highlightAfterPanCompleted) highlightMarker();
    }, 700);

    return true;
}

async function loadReports() {
    if (!map) {
        console.warn('Map not initialized yet');
        return;
    }
    try {
        const { data, error } = await window.supabaseClient
            .from('incidents')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error loading reports:', error);
            return;
        }
        if (!data) return;

        window.allIncidentRecords = Array.isArray(data) ? data : [];
        updateIncidentAnalyticsBar();
        window.allIncidents = (data || []).filter(report => {
            const lat = Number(report.latitude ?? report.lat);
            const lng = Number(report.longitude ?? report.long ?? report.lng ?? report.longtitude);
            return Number.isFinite(lat) && Number.isFinite(lng) && isPointInPolygon(lat, lng);
        });
        window.incidentLayer.clearLayers();
        window.allIncidents.forEach(report => addIncidentMarker(report));
        renderNotificationPanel();
        updateActiveCounters();
        window.processReportLocationBackfill?.(window.allIncidentRecords)?.catch?.(error => {
            console.warn('[Map] Report address backfill failed:', error);
        });
    } catch (err) {
        console.error('Exception in loadReports:', err);
    }
}

function getHandlingStatus(report) {
    const status = normalizeNotificationStatus(report.status);
    if (status === 'SETTLED') return 'SETTLED';
    if (status === 'CANCELLED') return 'CANCELLED';
    if (status === 'RESPONDING') return 'RESPONDING';
    if (report.handled_by) return 'ASSIGNED';
    return 'Waiting for an available admin';
}

function getHandledByHtml(report, id) {
    if (report.handled_by) {
        return `
            <div style="margin-top:8px; padding-top:8px; border-top:1px solid #e2e8f0;">
                <div style="font-size:11px; font-weight:700; color:#0f172a; text-transform:uppercase; letter-spacing:.05em; margin-bottom:4px;">
                     Handled By
                </div>
                <div style="font-size:13px; color:#334155; line-height:1.5;">
                     <div style="font-weight:700; color:#0f172a;">${escapeMapHtml(report.handled_by)}</div>
                    <div style="font-size:12px; color:#64748b;">${escapeMapHtml(getHandlingStatus(report))}</div>
                </div>
            </div>
        `;
    }

    if (['settled', 'resolved', 'cancelled'].includes(String(report.status || '').toLowerCase().trim())) {
        return '';
    }

    return '';
}

function getReportCompleteAddress(report) {
    return getNotificationLocation(report);
}

function getReportPopupLocation(report) {
    return getReportCompleteAddress(report);
}

function getPopupReportStatus(status) {
    const value = String(status || '').toLowerCase().trim();
    const labels = {
        active: 'Active',
        responding: 'Responding',
        settled: 'Settled',
        resolved: 'Settled',
        cancelled: 'Cancelled',
        canceled: 'Canceled',
        assigned: 'Assigned',
        en_route: 'En Route',
        'en route': 'En Route',
        'en-route': 'En Route',
        completed: 'Completed'
    };
    const label = labels[value] || (value ? value.replace(/[_-]+/g, ' ').replace(/\b\w/g, character => character.toUpperCase()) : 'Unknown');
    const normalized = normalizeNotificationStatus(status);
    const styles = {
        ACTIVE: 'background:#e0f2fe;color:#0369a1;',
        RESPONDING: 'background:#fef3c7;color:#b45309;',
        SETTLED: 'background:#d1fae5;color:#047857;',
        CANCELLED: 'background:#e2e8f0;color:#475569;',
        ASSIGNED: 'background:#e0e7ff;color:#4338ca;',
        'EN ROUTE': 'background:#fef3c7;color:#b45309;'
    };
    return {
        label,
        style: styles[normalized] || styles.ACTIVE
    };
}

function getIncidentPopupHtml(report, id) {
    const lat = Number(report.latitude ?? report.lat);
    const lng = Number(report.longitude ?? report.long ?? report.lng ?? report.longtitude);
    const category = String(report.category || '').toLowerCase().trim();
    const isPolice = category.includes('police');
    const isFire = category.includes('fire');
    const isMedic = category.includes('medic') || category.includes('medical') || category.includes('hospital');
    const recommended = ((isPolice || isFire || isMedic) && Number.isFinite(lat) && Number.isFinite(lng))
        ? isPolice
            ? getRecommendedPoliceStation(lat, lng)
            : isFire
                ? getRecommendedFireStation(lat, lng)
                : getRecommendedHospital(lat, lng)
        : null;
    const completeAddress = getReportCompleteAddress(report);
    const popupStatus = getPopupReportStatus(report.status);
    const recommendedHtml = recommended ? `
        <div style="margin-top:10px; border-top:1px solid #e2e8f0; padding-top:8px;">
            <div style="font-size:11px; font-weight:700; color:#0f172a; text-transform:uppercase; letter-spacing:.05em; margin-bottom:6px;">Nearest Station</div>
            <div style="font-size:13px; color:#334155; line-height:1.5;">
                <div style="font-weight:700; color:#0f172a;">${escapeMapHtml(recommended.name)}</div>
                <div style="font-size:12px; color:#64748b; margin-top:2px;">📏 ${escapeMapHtml(formatDistance(recommended.distanceKm))}</div>
                <div style="font-size:12px; color:#64748b; margin-top:6px;">Contact Number: <span style="font-weight:700; color:#000000;">${escapeMapHtml(recommended.hotline || 'Not Available')}</span></div>
                <div style="font-size:12px; color:#334155; margin-top:6px; line-height:1.45;"><strong>Address:</strong> ${escapeMapHtml(completeAddress)}</div>
            </div>
        </div>
    ` : `
        <div style="margin-top:10px; border-top:1px solid #e2e8f0; padding-top:8px;">
            <div style="font-size:12px; color:#334155; line-height:1.45;"><strong>Address:</strong> ${escapeMapHtml(completeAddress)}</div>
        </div>
    `;

    const workflowAction = getReportWorkflowAction(report);
    const workflowButton = workflowAction ? `
        <button type="button" data-report-workflow-id="${escapeMapHtml(id)}" ${workflowAction.disabled ? 'disabled aria-disabled="true" title="This report is already confirmed"' : `onclick="event.stopPropagation(); window.advanceReportWorkflow('${escapeMapHtml(id)}')"`}
            style="flex:1;background:${workflowAction.disabled ? '#64748b' : '#28a745'};color:white;border:none;padding:8px;border-radius:4px;cursor:${workflowAction.disabled ? 'not-allowed' : 'pointer'};font-weight:600;font-size:13px;opacity:${workflowAction.disabled ? '.72' : '1'};">
            ${escapeMapHtml(workflowAction.label.toUpperCase())}
        </button>
    ` : '';

    return `
        <div style="min-width:220px; max-width:260px;">
            <div style="font-size:14px; font-weight:700; color:#0f172a; text-transform:uppercase; letter-spacing:.04em; border-bottom:1px solid #e2e8f0; padding-bottom:6px; margin-bottom:6px;">
                ${escapeMapHtml((report.category || 'emergency').toUpperCase())}
            </div>
            <div style="font-size:13px; color:#334155; line-height:1.5;">${escapeMapHtml(report.description || 'No description provided')}</div>
            <div style="margin-top:7px; font-size:12px; color:#334155; display:flex; align-items:center; gap:5px;"><strong>Status:</strong><span style="${popupStatus.style} display:inline-flex; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:700;">${escapeMapHtml(popupStatus.label)}</span></div>
            ${report.phone_number ? `<div style="font-size:13px; color:#334155; line-height:1.5; margin-top:4px;"><strong>Phone:</strong> ${escapeMapHtml(report.phone_number)}</div>` : ''}
            ${report.image_url ? `<img src="${report.image_url}" style="width:100%; max-height:120px; object-fit:cover; border-radius:6px; margin-top:8px; cursor:pointer;" onclick="window.openLightbox('${report.image_url.replace(/'/g, "\\'")}')" onerror="this.style.display='none'"/>` : ''}
            ${recommendedHtml}
            ${getHandledByHtml(report, id)}
            <div style="margin-top:10px; display:flex; gap:8px;">
                ${workflowButton}
                <button onclick="markAsCancelled('${id}')" style="flex:1;background:#dc3545;color:white;border:none;padding:8px;border-radius:4px;cursor:pointer;font-weight:600;font-size:13px;">CANCEL</button>
            </div>
        </div>
    `;
}

async function refreshReportPopupAddress(report, marker) {
    if (!report || !marker) return;
    const lat = Number(report.latitude || report.lat);
    const lng = Number(report.longitude ?? report.long ?? report.lng ?? report.longtitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    try {
        const ensureLocation = window.ensureReportLocationName;
        if (typeof ensureLocation === 'function') {
            const resolvedReport = await ensureLocation(report);
            if (resolvedReport?.location_name) marker.setPopupContent(getIncidentPopupHtml(resolvedReport, report.id));
            return;
        }

        const resolver = window.reverseGeocodeCoordinates;
        if (typeof resolver === 'function') {
            const address = await resolver(lat, lng);
            if (address) marker.setPopupContent(getIncidentPopupHtml({ ...report, location_name: address }, report.id));
        }
    } catch (error) {
        console.warn('[Map] Report address lookup failed:', error?.message || error);
    }
}

function addIncidentMarker(report) {
    if (!map) return false;

    const id = String(report.id);
    const markerStatus = getIncidentMarkerStatus(report.status);
    if (markerStatus === 'TERMINAL') return false;

    if (window.incidentLayer) {
        const exists = window.incidentLayer.getLayers().some(l => String(l.incidentId) === id);
        if (exists) return false;
    }

    const lat = report.latitude ?? report.lat;
    const lng = report.longitude ?? report.long ?? report.lng ?? report.longtitude;
    if (!lat || !lng || !isPointInPolygon(lat, lng)) return false;

    const category = String(report.category || '').toLowerCase().trim();
    const categoryIcon = category.includes('police')
        ? window.blueIcon
        : category === 'fire'
            ? window.redIcon
            : category.includes('medic') || category.includes('medical') || category.includes('hospital')
                ? window.greenIcon
                : window.redIcon;
    const icon = markerStatus === 'ORANGE'
        ? (window.orangeIcon || categoryIcon)
        : categoryIcon;

    const marker = L.marker([lat, lng], { icon }).addTo(window.incidentLayer);
    marker.incidentId = String(id);
      
      
    marker.incidentCategory = report.category;
    marker._report = report;
    marker._nearest = getNearestAgencies(report.category, lat, lng);

    marker.bindPopup(getIncidentPopupHtml(report, id), { maxWidth: 260, minWidth: 260, direction: 'auto', autoPan: false });
    refreshReportPopupAddress(report, marker);

    marker._popupPinned = false;
    let popupCloseTimer = null;

    const schedulePopupClose = () => {
        clearTimeout(popupCloseTimer);
        popupCloseTimer = setTimeout(() => {
            const popup = marker.getPopup?.();
            const popupElement = popup?.getElement?.();
            if (popupElement?.matches?.(':hover')) {
                schedulePopupClose();
                return;
            }
            if (!marker._popupPinned) {
                marker.closePopup();
                map.dragging.enable();
            }
        }, 600);
    };

    marker.on('mouseover', function () {
        clearTimeout(popupCloseTimer);
        if (!marker._popupPinned) {
            map.dragging.disable();
            marker.openPopup();
        }
    });

    marker.on('mouseout', function () {
        if (!marker._popupPinned) {
            schedulePopupClose();
        }
    });

    marker.on('popupopen', function () {
        const popup = marker.getPopup?.();
        const popupElement = popup?.getElement?.();
        if (!popupElement || popupElement.dataset.safezoneInteractionBound === 'true') return;

        popupElement.dataset.safezoneInteractionBound = 'true';
        popupElement.addEventListener('mouseenter', () => clearTimeout(popupCloseTimer));
        popupElement.addEventListener('mouseleave', () => {
            if (!marker._popupPinned) schedulePopupClose();
        });
    });

    marker.on('click', function (e) {
        L.DomEvent.stopPropagation(e);
        clearTimeout(popupCloseTimer);
               marker._popupPinned = !marker._popupPinned;
        if (marker._popupPinned) {
            map.dragging.enable();
            marker.openPopup();
            if (marker.isPopupOpen() && map.getZoom() < 14) {
                map.setView(marker.getLatLng(), 14, { animate: true });
            }
            setTimeout(() => {
                const px = map.project(marker.getLatLng());
                px.y -= 160;
                map.panTo(map.unproject(px), { animate: true });
            }, 300);
        } else {
            marker.closePopup();
            map.dragging.enable();
        }
    });

    map.on('click', function () {
        if (marker._popupPinned) {
            marker._popupPinned = false;
            marker.closePopup();
            map.dragging.enable();
        }
    });

    marker.on('popupclose', function () {
        if (marker._popupPinned) marker.openPopup();
    });

    return true;
}

async function markAsResolved(incidentId) {
    return advanceReportWorkflow(incidentId);
}

async function markAsCancelled(incidentId) {
    const id = String(incidentId);
    if (!id || !window.supabaseClient) return false;

    const adminId = sessionStorage.getItem('adminUserID');
    let adminName = sessionStorage.getItem('adminFullName') || sessionStorage.getItem('adminUser') || null;

    if (!adminName && adminId) {
        try {
            const { data } = await window.supabaseClient
                .from('admins')
                .select('fullname')
                .eq('id', adminId)
                .maybeSingle();
            adminName = data?.fullname || null;
        } catch (error) {
            console.error('Failed to fetch admin info for markAsCancelled:', error);
        }
    }

    const updateData = {
        status: 'cancelled',
        handled_by: adminName || adminId || 'Responder'
    };

    try {
        const { data, error } = await window.supabaseClient
            .from('incidents')
            .update(updateData)
            .eq('id', id)
            .select('*');

        if (error) throw error;
        if (!data || data.length === 0) throw new Error('The report could not be cancelled.');

        await window.recordActivityLog?.({
            action: 'status_changed',
            category: 'reports',
            description: 'Cancelled incident report.',
            target_type: 'incident',
            target_id: id,
            new_values: { status: data[0].status }
        });

        upsertIncidentAnalyticsRecord(data[0]);
        removeMarkerFromMap(id);
        renderNotificationPanel();
        updateActiveCounters();

        const detailsModal = document.getElementById('detailsModal');
        if (detailsModal && !detailsModal.classList.contains('hidden')) openMapReportDetails(data[0]);
        const notificationModal = document.getElementById('notificationDetailsModal');
        if (notificationModal && !notificationModal.classList.contains('hidden')) openNotificationDetailsModal(data[0]);

        return true;
    } catch (error) {
        console.error('Failed to cancel report:', error);
        alert(error?.message || 'Failed to cancel report. Please try again.');
        return false;
    }
}

function getReportWorkflowAction(report) {
    const status = String(report?.status || '').toLowerCase().trim();
    if (['settled', 'resolved', 'completed', 'cancelled', 'canceled'].includes(status)) return null;
    if (['responding', 'in_progress', 'in progress', 'assigned', 'en_route', 'en route', 'en-route'].includes(status)) {
        return { label: 'Confirmed', nextStatus: null, disabled: true };
    }
    if (status === 'active') return { label: 'Confirm Report', nextStatus: 'responding' };
    return null;
}

async function advanceReportWorkflow(incidentId) {
    const id = String(incidentId || '');
    if (!id || !window.supabaseClient || reportWorkflowUpdatesInProgress.has(id)) return false;

    reportWorkflowUpdatesInProgress.add(id);
    const workflowButtons = [...document.querySelectorAll('[data-report-workflow-id]')]
        .filter(button => String(button.dataset.reportWorkflowId) === id);
    workflowButtons.forEach(button => {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
    });

    try {
        const { data: report, error: readError } = await window.supabaseClient
            .from('incidents').select('*').eq('id', id).maybeSingle();
        if (readError) throw readError;
        if (!report) throw new Error('The report could not be found.');

        const action = getReportWorkflowAction(report);
        if (!action) return true;
        if (action.disabled) return true;

        const popupWasOpen = Boolean(window.incidentLayer?.getLayers?.().some(marker =>
            String(marker?.incidentId || '') === id && marker.isPopupOpen?.()
        ));

        let updatedReport;
        if (action.nextStatus === 'responding' && String(report.status || '').toLowerCase().trim() === 'active') {
            updatedReport = await claimReport(id);
            if (!updatedReport) throw new Error('The incident could not be confirmed. It may already be assigned to another administrator.');
        } else {
            const adminId = sessionStorage.getItem('adminUserID');
            const adminName = sessionStorage.getItem('adminFullName') || sessionStorage.getItem('adminUser') || null;
            const updateData = {
                status: action.nextStatus,
                ...(report.handled_by || adminName || adminId ? { handled_by: report.handled_by || adminName || adminId } : {})
            };
            const { data, error } = await window.supabaseClient
                .from('incidents')
                .update(updateData)
                .eq('id', id)
                .eq('status', report.status)
                .select('*');
            if (error) throw error;
            if (!data || data.length === 0) throw new Error('The report status could not be updated. It may have already changed.');
            updatedReport = data[0];
        }

        if (!updatedReport) throw new Error('The database did not return the updated incident.');
        const savedWorkflowStatus = String(updatedReport.status || '').toLowerCase().trim();
        if (savedWorkflowStatus !== action.nextStatus) {
            throw new Error(`The database saved status "${updatedReport.status || '-'}" instead of the expected "${action.nextStatus}".`);
        }

        await window.recordActivityLog?.({
            action: 'status_changed',
            category: 'reports',
            description: `Changed incident report from ${report.status} to ${updatedReport.status}.`,
            target_type: 'incident',
            target_id: id,
            old_values: { status: report.status },
            new_values: { status: updatedReport.status, handled_by: updatedReport.handled_by || null }
        });
        if (isTerminalIncidentStatus(updatedReport.status)) removeMarkerFromMap(id);
        if (Array.isArray(window.allIncidents)) {
            const existingIndex = window.allIncidents.findIndex(item => String(item.id) === id);
            if (existingIndex >= 0) window.allIncidents[existingIndex] = updatedReport;
            else window.allIncidents = [updatedReport, ...window.allIncidents];
        }
        upsertIncidentAnalyticsRecord(updatedReport);

        await loadReports();
        renderNotificationPanel();
        updateActiveCounters();

        if (popupWasOpen && !['settled', 'resolved', 'completed', 'cancelled', 'canceled'].includes(String(updatedReport.status || '').toLowerCase().trim())) {
            const updatedMarker = window.incidentLayer?.getLayers?.().find(marker => String(marker?.incidentId || '') === id);
            if (updatedMarker) {
                updatedMarker._popupPinned = true;
                updatedMarker.openPopup();
            }
        }

        if (typeof window.loadAnalytics === 'function') await window.loadAnalytics();
        if (typeof window.loadReportRecords === 'function') await window.loadReportRecords();

        const detailsModal = document.getElementById('detailsModal');
        if (detailsModal && !detailsModal.classList.contains('hidden')) {
            if (typeof window.openReportDetailsModal === 'function') {
                await window.openReportDetailsModal(updatedReport);
            } else {
                openMapReportDetails(updatedReport);
            }
        }
        return true;
    } catch (error) {
        console.error('Failed to advance report workflow:', error);
        alert(error?.message || 'Failed to update the report. Please try again.');
        return false;
    } finally {
        reportWorkflowUpdatesInProgress.delete(id);
        workflowButtons.forEach(button => {
            if (button.getAttribute('aria-disabled') !== 'true') button.disabled = false;
            button.removeAttribute('aria-busy');
        });
    }
}

window.advanceReportWorkflow = advanceReportWorkflow;
window.getReportWorkflowAction = getReportWorkflowAction;
// New code ends here

function refreshMapSize() {
    if (!map) return false;

    const mapEl = getVisibleMapContainer();
    if (!mapEl) return false;

    try {
        map.invalidateSize({ pan: false });
        mapEl.style.width = '100%';
        mapEl.style.height = '100%';
        return true;
    } catch (error) {
        console.warn('[Map] Unable to refresh map size:', error);
        return false;
    }
}

function scheduleMapInitialization(forceLoad = false) {
    if (mapInitializationTimer) return;

    const retryDelay = Math.min(5000, 150 * Math.pow(1.35, Math.min(mapRetryAttempt, 8)));
    mapInitializationTimer = window.setTimeout(() => {
        mapInitializationTimer = null;
        tryInitializeMap(forceLoad);
        if (!map) {
            mapRetryAttempt += 1;
            scheduleMapInitialization(forceLoad);
            if (mapRetryAttempt === 1 || mapRetryAttempt % 5 === 0) {
                setMapStatus('error', 'Map is taking longer than usual to initialize. Retrying automatically...');
            }
        } else {
            mapRetryAttempt = 0;
        }
    }, retryDelay);
}

function setupMapResizeHandling() {
    if (!map) return;

    if ('ResizeObserver' in window && !mapResizeObserver) {
        mapResizeObserver = new ResizeObserver(() => {
            window.requestAnimationFrame(() => refreshMapSize());
        });
        const mapEl = getVisibleMapContainer();
        if (mapEl) mapResizeObserver.observe(mapEl);
    } else if (mapResizeObserver) {
        const mapEl = getVisibleMapContainer();
        if (mapEl) {
            try { mapResizeObserver.disconnect(); mapResizeObserver.observe(mapEl); } catch (_) {}
        }
    }

    if (!mapResizeListenerAttached) {
        mapResizeListenerAttached = true;
        window.addEventListener('resize', refreshMapSize, { passive: true });
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) refreshMapSize();
        });
    }
}

function initMapLegend() {
    const content = document.getElementById('mapLegendContent');
    if (!content) return;

    content.innerHTML = `
        <div class="flex items-center gap-1"><img src="images/police.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Police</span></div>
        <div class="flex items-center gap-1"><img src="images/fire.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Fire</span></div>
        <div class="flex items-center gap-1"><img src="images/hospital.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Hospital</span></div>
        <div class="flex items-center gap-1"><img src="images/marker-icon-blue.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Police Report</span></div>
        <div class="flex items-center gap-1"><img src="images/marker-icon-red.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Fire Report</span></div>
        <div class="flex items-center gap-1"><img src="images/marker-icon-green.png" alt="" class="h-4 w-4 object-contain"><span class="text-[10px] font-semibold">Medical Report</span></div>
    `;
}

function tryInitializeMap(forceLoad = false) {
    if (initializeMap()) {
        initMapLegend();
        setupMapResizeHandling();
        requestAnimationFrame(() => refreshMapSize());
    } else if (forceLoad) {
        setTimeout(() => {
            if (!window.L) {
                console.error('Leaflet not loaded, retrying...');
                setMapStatus('error', 'Map library not loaded. Retrying...');
                scheduleMapInitialization(true);
            }
        }, 5000);
    }
}

window.initializeMap = initializeMap;
window.refreshMapSize = refreshMapSize;
window.centerMap = centerMap;
window.togglePolice = togglePolice;
window.toggleFire = toggleFire;
window.toggleHospital = toggleHospital;
window.toggleAll = toggleAll;
window.addIncidentMarker = addIncidentMarker;
window.loadReports = loadReports;
window.removeMarkerFromMap = removeMarkerFromMap;
window.markAsResolved = markAsResolved;
window.markAsCancelled = markAsCancelled;
window.toggleNotificationPanel = toggleNotificationPanel;
window.closeNotificationDetailsModal = closeNotificationDetailsModal;
window.selectNotification = function (id, report) {
    const resolved = report || window.allIncidents?.find(item => String(item.id) === String(id));
    if (resolved) handleNotificationClick(null, resolved.id);
};
window.handleActiveNotificationClick = handleNotificationClick;
window.openNotificationDetails = function (reportOrId) {
    const report = typeof reportOrId === 'object'
        ? reportOrId
        : window.allIncidents?.find(item => String(item.id) === String(reportOrId));
    if (report) openNotificationDetailsModal(report);
};

if (window.supabaseClient) {
    window.supabaseClient
        .channel('map-incidents-workflow')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'incidents' }, payload => {
            const id = String(payload.new?.id || payload.old?.id || '');
            const report = payload.new;

            if (payload.eventType === 'DELETE') {
                removeIncidentAnalyticsRecord(id);
                removeMarkerFromMap(id);
            } else if (!report) {
                return;
            } else {
                upsertIncidentAnalyticsRecord(report);
                const terminal = isTerminalIncidentStatus(report.status);

                if (terminal) {
                    removeMarkerFromMap(id);
                } else {
                    removeMarkerFromMap(id);
                    addIncidentMarker(report);
                }

                if (window.allIncidents) {
                    const exists = window.allIncidents.some(item => String(item.id) === id);
                    window.allIncidents = terminal
                        ? window.allIncidents.filter(item => String(item.id) !== id)
                        : exists
                            ? window.allIncidents.map(item => String(item.id) === id ? report : item)
                            : [report, ...window.allIncidents];
                }

                renderNotificationPanel();
                updateActiveCounters();
                window.processReportLocationBackfill?.([report])?.catch?.(error => {
                    console.warn('[Map] Realtime report address lookup failed:', error);
                });
                if (typeof window.loadAnalytics === 'function') window.loadAnalytics();
            }
        })
        .subscribe(status => console.log('[Map Incidents Realtime]', status));
}

subscribeToCallerLocations();

function startMapLifecycle() {
    if (typeof window.switchView === 'function') {
        window.switchView(window.location.hash.slice(1) || 'map-monitoring');
    }
    tryInitializeMap();
    scheduleMapInitialization();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMapLifecycle, { once: true });
} else {
    startMapLifecycle();
}

setInterval(() => {
    if (map) loadReports();
}, 5000);

function removeMarkerFromMap(incidentId) {
    if (!window.incidentLayer) return false;
    const id = String(incidentId || '');
    let removed = false;
    window.incidentLayer.eachLayer(layer => {
        if (String(layer.incidentId || '') === id) {
            window.incidentLayer.removeLayer(layer);
            removed = true;
        }
    });
    if (removed) {
        renderNotificationPanel();
        updateActiveCounters();
    }
    return removed;
}

function handleNotificationClick(event, reportId) {
    if (event) event.stopPropagation();
    const id = String(reportId || '');
    const report = window.allIncidents?.find(item => String(item.id) === id);
    if (!report) return false;

    const status = normalizeNotificationStatus(report.status);
    if (status === 'SETTLED' || status === 'CANCELLED') {
        openNotificationDetailsModal(report);
        return true;
    }

    selectedNotificationId = id;
    renderNotificationPanel();

    panToNotificationReport(report);
    return true;
}

function getNotificationMapOffset(mapContainer) {
    const mapRect = mapContainer?.getBoundingClientRect?.();
    if (!mapRect || mapRect.width <= 0 || mapRect.height <= 0) return { x: 0, y: 0 };

    const notificationPanel = document.getElementById('notificationPanel');
    if (!notificationPanel || notificationPanel.classList.contains('hidden')) return { x: 0, y: 0 };

    const panelStyle = window.getComputedStyle?.(notificationPanel);
    if (panelStyle && (panelStyle.display === 'none' || panelStyle.visibility === 'hidden')) return { x: 0, y: 0 };

    const panelRect = notificationPanel.getBoundingClientRect?.();
    if (!panelRect) return { x: 0, y: 0 };

    const overlapWidth = Math.max(0, Math.min(mapRect.right, panelRect.right) - Math.max(mapRect.left, panelRect.left));
    const overlapHeight = Math.max(0, Math.min(mapRect.bottom, panelRect.bottom) - Math.max(mapRect.top, panelRect.top));
    if (overlapWidth <= 0 || overlapHeight < mapRect.height * 0.25) return { x: 0, y: 0 };

    const mapCenterX = mapRect.left + mapRect.width / 2;
    if (panelRect.left >= mapCenterX) {
        return { x: -(mapRect.right - panelRect.left) / 2, y: 0 };
    }
    if (panelRect.right <= mapCenterX) {
        return { x: (panelRect.right - mapRect.left) / 2, y: 0 };
    }

    return { x: 0, y: 0 };
}

function panToNotificationReport(report, retryCount = 0) {
    const status = normalizeNotificationStatus(report?.status);
    if (status === 'SETTLED' || status === 'CANCELLED') return false;

    const lat = Number(report?.latitude ?? report?.lat);
    const lng = Number(report?.longitude ?? report?.long ?? report?.lng ?? report?.longtitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;

    if (typeof window.initializeMap === 'function') window.initializeMap();

    if (!map || !window.L) {
        if (retryCount < 40) {
            window.setTimeout(() => panToNotificationReport(report, retryCount + 1), 150);
        }
        return false;
    }

    const mapContainer = getVisibleMapContainer();
    if (!mapContainer) {
        if (retryCount < 40) {
            window.setTimeout(() => panToNotificationReport(report, retryCount + 1), 150);
        }
        return false;
    }

    refreshMapSize();

    const currentZoom = Number(map.getZoom?.());
    const maxZoom = Number(map.getMaxZoom?.()) || 18;
    const targetZoom = Math.min(maxZoom, Math.max(15, Number.isFinite(currentZoom) ? currentZoom : 15));
    const mapOffset = getNotificationMapOffset(mapContainer);
    let offsetApplied = false;

    const applyMapOffset = () => {
        if (offsetApplied) return;
        offsetApplied = true;
        if (Math.abs(mapOffset.x) < 1 && Math.abs(mapOffset.y) < 1) return;
        map.panBy([mapOffset.x, mapOffset.y], { animate: true, duration: 0.35 });
    };

    map.once('moveend', applyMapOffset);
    window.setTimeout(applyMapOffset, 1000);

    if (typeof map.flyTo === 'function') {
        map.flyTo(L.latLng(lat, lng), targetZoom, { animate: true, duration: 0.8, easeLinearity: 0.25 });
    } else {
        map.setView(L.latLng(lat, lng), targetZoom, { animate: true, duration: 0.8 });
    }
    return true;
}
