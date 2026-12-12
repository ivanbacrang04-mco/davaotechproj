import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Bike,
  Clock,
  Crosshair,
  ExternalLink,
  MapPin,
  Navigation,
  Phone,
  Route,
  Store,
} from 'lucide-react';
import { haversineKm, STORE_ORIGIN } from '../../shared/shipping.ts';

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
const ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];
const MAP_ID = 'DEMO_MAP_ID';

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_TILE_ATTRIBUTION = '&copy; OpenStreetMap contributors';
const ESRI_STREET_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
const ESRI_TILE_ATTRIBUTION = 'Tiles &copy; Esri &mdash; OpenStreetMap contributors';

export function dispatchGmpQuotaExceeded() {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
}

export function formatEtaDuration(durationMillis: number, fallbackDistanceKm: number): string {
  const mins =
    durationMillis > 0
      ? Math.max(1, Math.round(durationMillis / 60000))
      : Math.max(3, Math.round((fallbackDistanceKm / 28) * 60));
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'}`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function useGmpFallbackTrigger() {
  const [gmpUnavailable, setGmpUnavailable] = useState(!GOOGLE_MAPS_API_KEY);

  useEffect(() => {
    const onQuotaOrAuthFailure = () => {
      setGmpUnavailable(true);
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaOrAuthFailure);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaOrAuthFailure);
  }, []);

  return {
    useFallbackMap: !GOOGLE_MAPS_API_KEY || gmpUnavailable,
    markGmpUnavailable: () => setGmpUnavailable(true),
  };
}

function GmpStatusMonitor({ onUnavailable }: { onUnavailable: () => void }) {
  const status = useApiLoadingStatus();
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;

  useEffect(() => {
    if (status === APILoadingStatus.FAILED || status === APILoadingStatus.AUTH_FAILURE) {
      onUnavailableRef.current();
    }
  }, [status]);

  return null;
}

function attachDarkTilesWithFallback(map: L.Map) {
  let switchedToFallback = false;
  const primaryLayer = L.tileLayer(OSM_TILE_URL, {
    attribution: OSM_TILE_ATTRIBUTION,
    maxZoom: 19,
  });

  primaryLayer.on('tileerror', () => {
    if (switchedToFallback) return;
    switchedToFallback = true;
    map.removeLayer(primaryLayer);
    L.tileLayer(ESRI_STREET_TILE_URL, {
      attribution: ESRI_TILE_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(map);
  });

  primaryLayer.addTo(map);
  window.setTimeout(() => {
    try {
      map.invalidateSize();
    } catch {
      // Ignore if unmounted
    }
  }, 150);
}

function createStoreDivIcon(label = 'Store Hub') {
  return L.divIcon({
    className: 'grab-div-icon',
    html: `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);pointer-events:auto;cursor:pointer;">
      <div style="padding:4px 8px;border-radius:8px;background:#090B0F;border:1.5px solid #0088FF;color:#fff;font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 6px 16px rgba(0,0,0,0.65);display:flex;align-items:center;gap:4px;">
        <span style="width:7px;height:7px;border-radius:999px;background:#0088FF;display:inline-block;"></span>
        ${escapeHtml(label)}
      </div>
      <div style="width:3px;height:6px;background:#0088FF;border-radius:0 0 2px 2px;"></div>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createDropOffDivIcon(label: string, color: '#00B14F' | '#FBBF24' = '#FBBF24') {
  const textColor = color === '#00B14F' ? '#FFFFFF' : '#FDE68A';
  const bg = color === '#00B14F' ? '#00B14F' : '#090B0F';
  return L.divIcon({
    className: 'grab-div-icon',
    html: `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);pointer-events:auto;cursor:pointer;">
      <div style="padding:3px 8px;border-radius:6px;background:${bg};border:1.5px solid ${color};color:${textColor};font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 6px 14px rgba(0,0,0,0.6);margin-bottom:4px;">
        ${escapeHtml(label)}
      </div>
      <div style="width:16px;height:16px;border-radius:999px;background:${color};border:2.5px solid #FFFFFF;box-shadow:0 4px 12px rgba(0,0,0,0.6);"></div>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createGrabRiderDivIcon(riderLabel: string) {
  return L.divIcon({
    className: 'grab-div-icon',
    html: `<div style="position:relative;display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);pointer-events:auto;cursor:pointer;">
      <div style="position:relative;display:flex;align-items:center;justify-content:center;">
        <span class="animate-ping" style="position:absolute;width:36px;height:36px;border-radius:999px;background:rgba(0,177,79,0.42);"></span>
        <div style="position:relative;width:32px;height:32px;border-radius:999px;background:#00B14F;border:2.5px solid #FFFFFF;box-shadow:0 6px 18px rgba(0,177,79,0.55);display:flex;align-items:center;justify-content:center;color:#FFFFFF;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/></svg>
        </div>
      </div>
      <span style="margin-top:4px;padding:2px 8px;border-radius:5px;background:#00B14F;color:#FFFFFF;font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.55);">
        ${escapeHtml(riderLabel)}
      </span>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

interface RouteOverlayProps {
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
  active: boolean;
  fitOnRoute?: boolean;
  onRouteResolved?: (info: {
    distanceMeters: number;
    durationMillis: number;
    pathPoints: { lat: number; lng: number }[];
  }) => void;
}

interface MapPolylineLike {
  setMap: (map: unknown | null) => void;
  getPath: () => {
    getLength: () => number;
    getAt: (i: number) => { lat: () => number; lng: () => number };
  };
}

interface LatLngBoundsLiteralLike {
  north: number;
  south: number;
  east: number;
  west: number;
}

interface RoutesLibraryShape {
  Route: {
    computeRoutes: (request: Record<string, unknown>) => Promise<{
      routes?: {
        distanceMeters?: number;
        durationMillis?: number;
        viewport?: LatLngBoundsLiteralLike;
        createPolylines: (options?: Record<string, unknown>) => MapPolylineLike[];
      }[];
    }>;
  };
}

function GrabRouteLayer({
  originLat,
  originLng,
  destLat,
  destLng,
  active,
  fitOnRoute = true,
  onRouteResolved,
}: RouteOverlayProps) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes') as unknown as RoutesLibraryShape | null;
  const polylinesRef = useRef<MapPolylineLike[]>([]);
  const inFlightRef = useRef(false);
  const lastFetchedKeyRef = useRef('');
  const lastOriginRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastDestRef = useRef<{ lat: number; lng: number } | null>(null);
  const onRouteResolvedRef = useRef(onRouteResolved);
  onRouteResolvedRef.current = onRouteResolved;

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!map || !routesLib || !active) return;

    const straightKm = haversineKm(originLat, originLng, destLat, destLng);
    if (straightKm < 0.04) {
      return;
    }

    if (lastOriginRef.current && lastDestRef.current) {
      const originShiftKm = haversineKm(
        lastOriginRef.current.lat,
        lastOriginRef.current.lng,
        originLat,
        originLng
      );
      const destShiftKm = haversineKm(
        lastDestRef.current.lat,
        lastDestRef.current.lng,
        destLat,
        destLng
      );
      if (originShiftKm < 0.3 && destShiftKm < 0.05 && polylinesRef.current.length > 0) {
        return;
      }
    }

    const reqKey = `${originLat.toFixed(4)},${originLng.toFixed(4)}->${destLat.toFixed(4)},${destLng.toFixed(4)}`;
    if (inFlightRef.current || lastFetchedKeyRef.current === reqKey) return;

    let cancelled = false;
    inFlightRef.current = true;
    routesLib.Route.computeRoutes({
      origin: { lat: originLat, lng: originLng },
      destination: { lat: destLat, lng: destLng },
      travelMode: 'DRIVING',
      fields: ['path', 'viewport', 'distanceMeters', 'durationMillis'],
    })
      .then((res) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = reqKey;
        lastOriginRef.current = { lat: originLat, lng: originLng };
        lastDestRef.current = { lat: destLat, lng: destLng };

        polylinesRef.current.forEach((p) => p.setMap(null));
        polylinesRef.current = [];

        const primary = res.routes?.[0];
        if (!primary) return;

        const lines = primary.createPolylines({
          polylineOptions: {
            strokeColor: '#00B14F',
            strokeWeight: 5,
            strokeOpacity: 0.92,
          },
        });
        lines.forEach((line) => line.setMap(map));
        polylinesRef.current = lines;

        if (fitOnRoute && primary.viewport) {
          map.fitBounds(primary.viewport, { top: 48, right: 44, bottom: 48, left: 44 });
        }

        const pathPoints: { lat: number; lng: number }[] = [];
        lines.forEach((line) => {
          const path = line.getPath();
          for (let i = 0; i < path.getLength(); i += 1) {
            const pt = path.getAt(i);
            pathPoints.push({ lat: pt.lat(), lng: pt.lng() });
          }
        });

        onRouteResolvedRef.current?.({
          distanceMeters: Number(primary.distanceMeters || 0),
          durationMillis: Number(primary.durationMillis || 0),
          pathPoints,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = reqKey;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.toLowerCase().includes('quota')
        ) {
          dispatchGmpQuotaExceeded();
        }
      })
      .finally(() => {
        inFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [map, routesLib, originLat, originLng, destLat, destLng, active, fitOnRoute]);

  return null;
}

function FitBoundsHelper({
  triggerKey,
  points,
}: {
  triggerKey: number;
  points: { lat: number; lng: number }[];
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || points.length === 0 || triggerKey === 0) return;
    if (points.length === 1) {
      map.panTo(points[0]);
      map.setZoom(15);
      return;
    }
    let north = -90;
    let south = 90;
    let east = -180;
    let west = 180;
    points.forEach((pt) => {
      if (pt.lat > north) north = pt.lat;
      if (pt.lat < south) south = pt.lat;
      if (pt.lng > east) east = pt.lng;
      if (pt.lng < west) west = pt.lng;
    });
    map.fitBounds({ north, south, east, west }, { top: 52, right: 44, bottom: 52, left: 44 });
  }, [map, triggerKey]);

  return null;
}

function CheckoutPanHelper({
  lat,
  lng,
  panKey,
}: {
  lat: number;
  lng: number;
  panKey: number;
}) {
  const map = useMap();
  useEffect(() => {
    if (!map || panKey === 0) return;
    map.panTo({ lat, lng });
    const currentZoom = map.getZoom() ?? 13;
    if (currentZoom < 15) {
      map.setZoom(16);
    }
  }, [map, lat, lng, panKey]);
  return null;
}

function CheckoutLeafletLocationPickerMap({
  lat,
  lng,
  onPickLocation,
}: {
  lat: number | null;
  lng: number | null;
  onPickLocation: (coords: { lat: number; lng: number }, shouldReverseGeocode?: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const customerMarkerRef = useRef<L.Marker | null>(null);
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

  const hasPinnedCustomer =
    lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialLat = hasPinnedCustomer ? (lat as number) : STORE_ORIGIN.lat;
    const initialLng = hasPinnedCustomer ? (lng as number) : STORE_ORIGIN.lng;

    const map = L.map(containerRef.current, {
      center: [initialLat, initialLng],
      zoom: hasPinnedCustomer ? 16 : 13,
      zoomControl: true,
    });
    attachDarkTilesWithFallback(map);

    L.marker([STORE_ORIGIN.lat, STORE_ORIGIN.lng], {
      icon: createStoreDivIcon('Store Hub'),
      interactive: true,
    })
      .bindPopup(
        `<strong>${escapeHtml(STORE_ORIGIN.name)}</strong><br/>${escapeHtml(STORE_ORIGIN.addressLabel)}`
      )
      .addTo(map);

    map.on('click', (ev: L.LeafletMouseEvent) => {
      onPickRef.current(
        {
          lat: Number(ev.latlng.lat.toFixed(6)),
          lng: Number(ev.latlng.lng.toFixed(6)),
        },
        true
      );
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      customerMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (hasPinnedCustomer) {
      const targetLatLng = L.latLng(lat as number, lng as number);
      if (!customerMarkerRef.current) {
        const marker = L.marker(targetLatLng, {
          draggable: true,
          icon: createDropOffDivIcon('Drop-off Pin', '#00B14F'),
          zIndexOffset: 500,
        }).addTo(map);
        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          onPickRef.current(
            {
              lat: Number(pos.lat.toFixed(6)),
              lng: Number(pos.lng.toFixed(6)),
            },
            true
          );
        });
        customerMarkerRef.current = marker;
      } else {
        customerMarkerRef.current.setLatLng(targetLatLng);
      }
      map.flyTo(targetLatLng, Math.max(map.getZoom(), 15), { duration: 0.45 });
    } else if (customerMarkerRef.current) {
      customerMarkerRef.current.remove();
      customerMarkerRef.current = null;
    }
  }, [hasPinnedCustomer, lat, lng]);

  return (
    <div className="relative w-full h-[250px] sm:h-[290px]">
      <div ref={containerRef} className="grab-leaflet-map w-full h-full" />
      <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto bg-[#090B0F]/88 border border-white/15 rounded-lg px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-xs z-[400]">
        Tap anywhere on the street map or drag the green pin to set your exact drop-off.
      </div>
    </div>
  );
}

export function CheckoutLocationPickerMap({
  lat,
  lng,
  onPickLocation,
  matchedLabel,
}: {
  lat: number | null;
  lng: number | null;
  onPickLocation: (coords: { lat: number; lng: number }, shouldReverseGeocode?: boolean) => void;
  matchedLabel?: string;
}) {
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [panKey, setPanKey] = useState(0);
  const center = useMemo(
    () => ({
      lat: lat ?? STORE_ORIGIN.lat,
      lng: lng ?? STORE_ORIGIN.lng,
    }),
    [lat, lng]
  );
  const hasPinnedCustomer =
    lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);

  useEffect(() => {
    if (hasPinnedCustomer) {
      setPanKey((k) => k + 1);
    }
  }, [hasPinnedCustomer, lat, lng]);

  return (
    <div className="rounded-xl border border-white/12 bg-[#0B0E14] overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#101520]">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
            <MapPin className="w-3 h-3 text-[#00B14F] shrink-0" />
            Delivery Pin Map
          </p>
          <p className="text-[11px] text-slate-400 truncate">
            {hasPinnedCustomer
              ? `Pinned: ${(lat as number).toFixed(5)}, ${(lng as number).toFixed(5)}${matchedLabel ? ` · ${matchedLabel}` : ''}`
              : 'Tap anywhere on the map or drag the pin to adjust your drop-off.'}
          </p>
        </div>
      </div>

      {useFallbackMap ? (
        <CheckoutLeafletLocationPickerMap
          lat={lat}
          lng={lng}
          onPickLocation={onPickLocation}
        />
      ) : (
        <div className="w-full h-[250px] sm:h-[290px] relative">
          <APIProvider
            apiKey={GOOGLE_MAPS_API_KEY}
            libraries={['marker', 'routes']}
            language="en"
            region="PH"
          >
            <GmpStatusMonitor onUnavailable={markGmpUnavailable} />
            <GoogleMap
              mapId={MAP_ID}
              internalUsageAttributionIds={ATTRIBUTION_IDS}
              defaultCenter={center}
              defaultZoom={hasPinnedCustomer ? 16 : 13}
              gestureHandling="greedy"
              disableDefaultUI={false}
              streetViewControl={false}
              mapTypeControl={false}
              onClick={(ev) => {
                const latLng = ev.detail.latLng;
                if (!latLng) return;
                onPickLocation({ lat: latLng.lat, lng: latLng.lng }, true);
              }}
            >
              <CheckoutPanHelper lat={center.lat} lng={center.lng} panKey={panKey} />

              <AdvancedMarker
                position={{ lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng }}
                title={STORE_ORIGIN.name}
              >
                <div className="px-2 py-1 rounded-lg bg-[#090B0F] border border-[#0088FF] text-[10px] font-semibold text-white shadow-lg flex items-center gap-1">
                  <Store className="w-3 h-3 text-[#0088FF]" />
                  Store Hub
                </div>
              </AdvancedMarker>

              {hasPinnedCustomer && (
                <AdvancedMarker
                  position={{ lat: lat as number, lng: lng as number }}
                  draggable
                  onDragEnd={(ev) => {
                    const pos = ev.latLng;
                    if (!pos) return;
                    onPickLocation({ lat: pos.lat(), lng: pos.lng() }, true);
                  }}
                  title="Your Delivery Pin"
                >
                  <div className="flex flex-col items-center">
                    <div className="px-2 py-0.5 rounded bg-[#00B14F] text-white text-[10px] font-bold shadow-md mb-1 whitespace-nowrap">
                      Drop-off Pin
                    </div>
                    <div className="w-4 h-4 rounded-full bg-[#00B14F] border-2 border-white shadow-lg" />
                  </div>
                </AdvancedMarker>
              )}
            </GoogleMap>
          </APIProvider>
        </div>
      )}
    </div>
  );
}

interface GrabLeafletTrackingProps {
  mode: 'customer' | 'staff';
  storeOrigin: { name: string; lat: number; lng: number };
  customerName: string;
  customerAddress: string;
  customerPhone?: string;
  customerCoords: { lat: number; lng: number; isApproximate?: boolean };
  riderCoords: { lat: number; lng: number } | null;
  riderName?: string;
  riderPhone?: string;
  statusHeadline: string;
  recenterKey: number;
  onMapClickRiderPosition?: (coords: { lat: number; lng: number }) => void;
  onRouteResolved: (info: {
    distanceMeters: number;
    durationMillis: number;
    pathPoints: { lat: number; lng: number }[];
  }) => void;
}

function GrabLeafletTrackingCanvas({
  mode,
  storeOrigin,
  customerName,
  customerAddress,
  customerPhone,
  customerCoords,
  riderCoords,
  riderName,
  riderPhone,
  statusHeadline,
  recenterKey,
  onMapClickRiderPosition,
  onRouteResolved,
}: GrabLeafletTrackingProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const storeMarkerRef = useRef<L.Marker | null>(null);
  const customerMarkerRef = useRef<L.Marker | null>(null);
  const riderMarkerRef = useRef<L.Marker | null>(null);
  const trailLineRef = useRef<L.Polyline | null>(null);
  const routeGlowLineRef = useRef<L.Polyline | null>(null);
  const routeLineRef = useRef<L.Polyline | null>(null);

  const lastRouteOriginRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastRouteDestRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastRouteKeyRef = useRef('');
  const routeInFlightRef = useRef(false);
  const didInitialFitRef = useRef(false);

  const onMapClickRef = useRef(onMapClickRiderPosition);
  onMapClickRef.current = onMapClickRiderPosition;
  const onRouteResolvedRef = useRef(onRouteResolved);
  onRouteResolvedRef.current = onRouteResolved;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const routeOriginLat = riderCoords ? riderCoords.lat : storeOrigin.lat;
  const routeOriginLng = riderCoords ? riderCoords.lng : storeOrigin.lng;

  // Initialize Leaflet street map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const centerLat = riderCoords?.lat ?? customerCoords.lat;
    const centerLng = riderCoords?.lng ?? customerCoords.lng;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLng],
      zoom: 14,
      zoomControl: true,
    });
    attachDarkTilesWithFallback(map);

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (modeRef.current !== 'staff' || !onMapClickRef.current) return;
      onMapClickRef.current({
        lat: Number(ev.latlng.lat.toFixed(6)),
        lng: Number(ev.latlng.lng.toFixed(6)),
      });
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      storeMarkerRef.current = null;
      customerMarkerRef.current = null;
      riderMarkerRef.current = null;
      trailLineRef.current = null;
      routeGlowLineRef.current = null;
      routeLineRef.current = null;
    };
  }, []);

  // Update Store, Customer, Rider markers & Store->Rider dashed trail
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const storePopup = `<div style="font-size:12px;line-height:1.4;"><strong>${escapeHtml(storeOrigin.name)}</strong><br/><span style="color:#94a3b8;">Dispatch Origin · Davao City</span></div>`;
    if (!storeMarkerRef.current) {
      storeMarkerRef.current = L.marker([storeOrigin.lat, storeOrigin.lng], {
        icon: createStoreDivIcon('Store'),
      })
        .bindPopup(storePopup)
        .addTo(map);
    } else {
      storeMarkerRef.current.setLatLng([storeOrigin.lat, storeOrigin.lng]);
      storeMarkerRef.current.setPopupContent(storePopup);
    }

    const custLabel = mode === 'staff' ? customerName : 'Your Location';
    const custPopup = `<div style="font-size:12px;line-height:1.4;max-width:220px;"><strong>${escapeHtml(customerName)}</strong><br/><span>${escapeHtml(customerAddress)}</span>${
      customerPhone ? `<br/><span style="font-family:monospace;color:#93c5fd;">${escapeHtml(customerPhone)}</span>` : ''
    }</div>`;
    if (!customerMarkerRef.current) {
      customerMarkerRef.current = L.marker([customerCoords.lat, customerCoords.lng], {
        icon: createDropOffDivIcon(custLabel, '#FBBF24'),
        zIndexOffset: 300,
      })
        .bindPopup(custPopup)
        .addTo(map);
    } else {
      customerMarkerRef.current.setLatLng([customerCoords.lat, customerCoords.lng]);
      customerMarkerRef.current.setIcon(createDropOffDivIcon(custLabel, '#FBBF24'));
      customerMarkerRef.current.setPopupContent(custPopup);
    }

    if (riderCoords) {
      const rLabel = riderName || 'Rider';
      const riderPopup = `<div style="font-size:12px;line-height:1.4;"><strong>${escapeHtml(rLabel)}</strong><br/><span style="color:#4ade80;">${escapeHtml(statusHeadline)}</span>${
        riderPhone ? `<br/><span style="font-family:monospace;color:#cbd5e1;">${escapeHtml(riderPhone)}</span>` : ''
      }</div>`;
      if (!riderMarkerRef.current) {
        riderMarkerRef.current = L.marker([riderCoords.lat, riderCoords.lng], {
          icon: createGrabRiderDivIcon(rLabel),
          zIndexOffset: 600,
        })
          .bindPopup(riderPopup)
          .addTo(map);
      } else {
        riderMarkerRef.current.setLatLng([riderCoords.lat, riderCoords.lng]);
        riderMarkerRef.current.setIcon(createGrabRiderDivIcon(rLabel));
        riderMarkerRef.current.setPopupContent(riderPopup);
      }

      const trailLatLngs: L.LatLngExpression[] = [
        [storeOrigin.lat, storeOrigin.lng],
        [riderCoords.lat, riderCoords.lng],
      ];
      if (!trailLineRef.current) {
        trailLineRef.current = L.polyline(trailLatLngs, {
          color: '#38BDF8',
          weight: 3,
          opacity: 0.45,
          dashArray: '6 8',
        }).addTo(map);
      } else {
        trailLineRef.current.setLatLngs(trailLatLngs);
      }
    } else {
      if (riderMarkerRef.current) {
        riderMarkerRef.current.remove();
        riderMarkerRef.current = null;
      }
      if (trailLineRef.current) {
        trailLineRef.current.remove();
        trailLineRef.current = null;
      }
    }

    if (!didInitialFitRef.current) {
      didInitialFitRef.current = true;
      const pts: L.LatLngExpression[] = [
        [storeOrigin.lat, storeOrigin.lng],
        [customerCoords.lat, customerCoords.lng],
      ];
      if (riderCoords) pts.push([riderCoords.lat, riderCoords.lng]);
      const bounds = L.latLngBounds(pts);
      map.fitBounds(bounds, { padding: [46, 46], maxZoom: 15 });
    }
  }, [
    mode,
    storeOrigin.lat,
    storeOrigin.lng,
    storeOrigin.name,
    customerCoords.lat,
    customerCoords.lng,
    customerName,
    customerAddress,
    customerPhone,
    riderCoords?.lat,
    riderCoords?.lng,
    riderName,
    riderPhone,
    statusHeadline,
  ]);

  // Recenter button handler
  useEffect(() => {
    const map = mapRef.current;
    if (!map || recenterKey === 0) return;
    const pts: L.LatLngExpression[] = [
      [storeOrigin.lat, storeOrigin.lng],
      [customerCoords.lat, customerCoords.lng],
    ];
    if (riderCoords) pts.push([riderCoords.lat, riderCoords.lng]);
    const bounds = L.latLngBounds(pts);
    map.fitBounds(bounds, { padding: [46, 46], maxZoom: 16 });
  }, [recenterKey]);

  // Fetch OSRM driving route via /api/maps/route and draw glowing Grab-green route polyline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const straightKm = haversineKm(
      routeOriginLat,
      routeOriginLng,
      customerCoords.lat,
      customerCoords.lng
    );
    if (straightKm < 0.03) {
      if (routeGlowLineRef.current) {
        routeGlowLineRef.current.remove();
        routeGlowLineRef.current = null;
      }
      if (routeLineRef.current) {
        routeLineRef.current.remove();
        routeLineRef.current = null;
      }
      return;
    }

    if (lastRouteOriginRef.current && lastRouteDestRef.current && routeLineRef.current) {
      const oShift = haversineKm(
        lastRouteOriginRef.current.lat,
        lastRouteOriginRef.current.lng,
        routeOriginLat,
        routeOriginLng
      );
      const dShift = haversineKm(
        lastRouteDestRef.current.lat,
        lastRouteDestRef.current.lng,
        customerCoords.lat,
        customerCoords.lng
      );
      if (oShift < 0.2 && dShift < 0.05) {
        return;
      }
    }

    const reqKey = `${routeOriginLat.toFixed(4)},${routeOriginLng.toFixed(4)}->${customerCoords.lat.toFixed(4)},${customerCoords.lng.toFixed(4)}`;
    if (routeInFlightRef.current || lastRouteKeyRef.current === reqKey) return;

    let cancelled = false;
    routeInFlightRef.current = true;

    fetch('/api/maps/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: routeOriginLat,
        originLng: routeOriginLng,
        destLat: customerCoords.lat,
        destLng: customerCoords.lng,
      }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Route lookup failed'))))
      .then(
        (data: {
          distanceMeters: number;
          durationMillis: number;
          pathPoints: { lat: number; lng: number }[];
        }) => {
          if (cancelled || !mapRef.current) return;
          lastRouteKeyRef.current = reqKey;
          lastRouteOriginRef.current = { lat: routeOriginLat, lng: routeOriginLng };
          lastRouteDestRef.current = { lat: customerCoords.lat, lng: customerCoords.lng };

          const pts =
            Array.isArray(data.pathPoints) && data.pathPoints.length >= 2
              ? data.pathPoints
              : [
                  { lat: routeOriginLat, lng: routeOriginLng },
                  { lat: customerCoords.lat, lng: customerCoords.lng },
                ];
          const latLngs: L.LatLngExpression[] = pts.map((p) => [p.lat, p.lng]);

          if (routeGlowLineRef.current) routeGlowLineRef.current.remove();
          if (routeLineRef.current) routeLineRef.current.remove();

          routeGlowLineRef.current = L.polyline(latLngs, {
            color: '#00B14F',
            weight: 10,
            opacity: 0.22,
          }).addTo(mapRef.current);

          routeLineRef.current = L.polyline(latLngs, {
            color: '#00B14F',
            weight: 4.5,
            opacity: 0.96,
            lineJoin: 'round',
            lineCap: 'round',
          }).addTo(mapRef.current);

          onRouteResolvedRef.current({
            distanceMeters: Number(data.distanceMeters || 0),
            durationMillis: Number(data.durationMillis || 0),
            pathPoints: pts,
          });
        }
      )
      .catch(() => {
        if (cancelled || !mapRef.current) return;
        lastRouteKeyRef.current = reqKey;
        const directPts: L.LatLngExpression[] = [
          [routeOriginLat, routeOriginLng],
          [customerCoords.lat, customerCoords.lng],
        ];
        if (!routeLineRef.current) {
          routeLineRef.current = L.polyline(directPts, {
            color: '#00B14F',
            weight: 4,
            opacity: 0.9,
          }).addTo(mapRef.current);
        } else {
          routeLineRef.current.setLatLngs(directPts);
        }
      })
      .finally(() => {
        routeInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [routeOriginLat, routeOriginLng, customerCoords.lat, customerCoords.lng]);

  return (
    <div className="relative w-full h-[330px] sm:h-[400px]">
      <div ref={containerRef} className="grab-leaflet-map w-full h-full" />
      <div className="pointer-events-none absolute top-3 left-3 z-[400] flex items-center gap-2">
        <span className="px-2.5 py-1 rounded-full bg-[#090B0F]/88 border border-[#00B14F]/40 text-[11px] font-medium text-emerald-300 backdrop-blur-xs shadow-lg inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse" />
          Grab-Style Live Route Map
        </span>
      </div>
      {mode === 'staff' && (
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:right-auto bg-[#090B0F]/90 border border-white/15 rounded-lg px-3 py-1.5 text-[11px] text-slate-200 backdrop-blur-xs z-[400]">
          Tap anywhere on the map to move rider pin, or use Live GPS / Route Simulation below.
        </div>
      )}
    </div>
  );
}

export interface GrabTrackingMapProps {
  mode: 'customer' | 'staff';
  orderNumber: string;
  orderStatus: string;
  customerName: string;
  customerAddress: string;
  customerPhone?: string;
  storeOrigin?: { name: string; lat: number; lng: number };
  customerCoords: { lat: number; lng: number; isApproximate?: boolean };
  riderCoords: { lat: number; lng: number } | null;
  riderName?: string;
  riderPhone?: string;
  riderStatus?: string;
  riderUpdatedAt?: string | null;
  onMapClickRiderPosition?: (coords: { lat: number; lng: number }) => void;
  onRoutePathReady?: (
    points: { lat: number; lng: number }[],
    distanceMeters: number,
    durationMillis: number
  ) => void;
}

export function GrabStyleTrackingMap({
  mode,
  orderNumber,
  orderStatus,
  customerName,
  customerAddress,
  customerPhone,
  storeOrigin = STORE_ORIGIN,
  customerCoords,
  riderCoords,
  riderName,
  riderPhone,
  riderStatus,
  riderUpdatedAt,
  onMapClickRiderPosition,
  onRoutePathReady,
}: GrabTrackingMapProps) {
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [selectedPopup, setSelectedPopup] = useState<'store' | 'rider' | 'customer' | null>(null);
  const [routeMetrics, setRouteMetrics] = useState<{
    distanceMeters: number;
    durationMillis: number;
  } | null>(null);
  const [recenterKey, setRecenterKey] = useState(0);

  const routeOrigin = riderCoords ?? { lat: storeOrigin.lat, lng: storeOrigin.lng };
  const straightKm = haversineKm(
    routeOrigin.lat,
    routeOrigin.lng,
    customerCoords.lat,
    customerCoords.lng
  );
  const displayDistanceKm =
    routeMetrics && routeMetrics.distanceMeters > 0
      ? (routeMetrics.distanceMeters / 1000).toFixed(1)
      : Math.max(0.2, straightKm).toFixed(1);
  const displayEta = formatEtaDuration(routeMetrics?.durationMillis ?? 0, straightKm);

  const boundsPoints = useMemo(() => {
    const pts = [
      { lat: storeOrigin.lat, lng: storeOrigin.lng },
      { lat: customerCoords.lat, lng: customerCoords.lng },
    ];
    if (riderCoords) pts.push(riderCoords);
    return pts;
  }, [storeOrigin.lat, storeOrigin.lng, customerCoords.lat, customerCoords.lng, riderCoords]);

  const statusHeadline =
    riderStatus ||
    (orderStatus === 'Delivered'
      ? 'Order Delivered'
      : orderStatus === 'Out for Delivery'
      ? 'Rider is on the way'
      : orderStatus === 'Shipped'
      ? 'In transit to destination'
      : 'Preparing for dispatch');

  const googleMapsNavUrl = `https://www.google.com/maps/dir/?api=1&origin=${routeOrigin.lat},${routeOrigin.lng}&destination=${customerCoords.lat},${customerCoords.lng}&travelmode=driving`;

  return (
    <div className="rounded-xl border border-[#00B14F]/35 bg-[#0B0E14] overflow-hidden">
      {/* Grab-style Live Status Bar */}
      <div className="p-4 bg-[#101622] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[#00B14F]/15 border border-[#00B14F]/40 flex items-center justify-center shrink-0">
            <Bike className="w-4 h-4 text-[#00B14F]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-white">{statusHeadline}</span>
              <span className="px-2 py-0.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/35 text-[11px] font-mono text-[#4ADE80]">
                {orderNumber}
              </span>
              {riderCoords && (
                <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  Live GPS
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {riderName ? `Rider: ${riderName}` : 'Rider: Store Dispatch'}
              {riderPhone ? ` (${riderPhone})` : ''}
              {riderUpdatedAt
                ? ` · Updated ${new Date(riderUpdatedAt).toLocaleTimeString('en-PH', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="px-3 py-1.5 rounded-lg bg-[#090B0F] border border-white/10 text-xs">
            <span className="text-slate-400 mr-1.5 inline-flex items-center gap-1">
              <Route className="w-3 h-3 text-[#00B14F]" />
              Dist:
            </span>
            <span className="font-mono font-bold text-white tabular-nums">{displayDistanceKm} km</span>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-[#090B0F] border border-white/10 text-xs">
            <span className="text-slate-400 mr-1.5 inline-flex items-center gap-1">
              <Clock className="w-3 h-3 text-[#0088FF]" />
              ETA:
            </span>
            <span className="font-mono font-bold text-white tabular-nums">{displayEta}</span>
          </div>
          <button
            type="button"
            onClick={() => setRecenterKey((k) => k + 1)}
            title="Recenter map"
            className="p-2 rounded-lg border border-white/15 bg-[#090B0F] text-slate-200 hover:text-white hover:border-[#00B14F]"
          >
            <Crosshair className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Live Map Canvas: Google Maps when active & within quota, otherwise interactive Grab-style Leaflet street map */}
      {useFallbackMap ? (
        <GrabLeafletTrackingCanvas
          mode={mode}
          storeOrigin={storeOrigin}
          customerName={customerName}
          customerAddress={customerAddress}
          customerPhone={customerPhone}
          customerCoords={customerCoords}
          riderCoords={riderCoords}
          riderName={riderName}
          riderPhone={riderPhone}
          statusHeadline={statusHeadline}
          recenterKey={recenterKey}
          onMapClickRiderPosition={onMapClickRiderPosition}
          onRouteResolved={(info) => {
            setRouteMetrics({
              distanceMeters: info.distanceMeters,
              durationMillis: info.durationMillis,
            });
            onRoutePathReady?.(info.pathPoints, info.distanceMeters, info.durationMillis);
          }}
        />
      ) : (
        <div className="relative w-full h-[330px] sm:h-[400px]">
          <APIProvider
            apiKey={GOOGLE_MAPS_API_KEY}
            libraries={['marker', 'routes']}
            language="en"
            region="PH"
          >
            <GmpStatusMonitor onUnavailable={markGmpUnavailable} />
            <GoogleMap
              mapId={MAP_ID}
              internalUsageAttributionIds={ATTRIBUTION_IDS}
              defaultCenter={riderCoords ?? customerCoords}
              defaultZoom={14}
              gestureHandling="greedy"
              streetViewControl={false}
              mapTypeControl={false}
              onClick={(ev) => {
                if (mode !== 'staff' || !onMapClickRiderPosition) return;
                const latLng = ev.detail.latLng;
                if (!latLng) return;
                onMapClickRiderPosition({ lat: latLng.lat, lng: latLng.lng });
              }}
            >
              <FitBoundsHelper triggerKey={recenterKey} points={boundsPoints} />

              <GrabRouteLayer
                originLat={routeOrigin.lat}
                originLng={routeOrigin.lng}
                destLat={customerCoords.lat}
                destLng={customerCoords.lng}
                active
                fitOnRoute
                onRouteResolved={(info) => {
                  setRouteMetrics({
                    distanceMeters: info.distanceMeters,
                    durationMillis: info.durationMillis,
                  });
                  onRoutePathReady?.(info.pathPoints, info.distanceMeters, info.durationMillis);
                }}
              />

              {/* Store Hub Pin */}
              <AdvancedMarker
                position={{ lat: storeOrigin.lat, lng: storeOrigin.lng }}
                onClick={() => setSelectedPopup('store')}
                title={storeOrigin.name}
              >
                <div className="flex flex-col items-center cursor-pointer">
                  <div className="px-2 py-1 rounded-md bg-[#090B0F] border border-[#0088FF] text-[10px] font-semibold text-white shadow-lg flex items-center gap-1 whitespace-nowrap">
                    <Store className="w-3 h-3 text-[#0088FF]" />
                    Store
                  </div>
                </div>
              </AdvancedMarker>

              {/* Customer Destination Pin */}
              <AdvancedMarker
                position={{ lat: customerCoords.lat, lng: customerCoords.lng }}
                onClick={() => setSelectedPopup('customer')}
                title={`Customer: ${customerName}`}
              >
                <div className="flex flex-col items-center cursor-pointer">
                  <div className="px-2 py-0.5 rounded-md bg-[#090B0F] border border-amber-400 text-[10px] font-bold text-amber-300 shadow-lg mb-1 whitespace-nowrap">
                    {mode === 'staff' ? customerName : 'Your Location'}
                  </div>
                  <div className="w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-white shadow-md" />
                </div>
              </AdvancedMarker>

              {/* Grab-Style Live Rider Marker */}
              {riderCoords && (
                <AdvancedMarker
                  position={riderCoords}
                  onClick={() => setSelectedPopup('rider')}
                  title={riderName || 'Delivery Rider'}
                  zIndex={20}
                >
                  <div className="relative flex flex-col items-center cursor-pointer">
                    <span className="absolute -inset-1.5 rounded-full bg-[#00B14F]/35 animate-ping" />
                    <div className="relative w-7 h-7 rounded-full bg-[#00B14F] border-2 border-white shadow-xl flex items-center justify-center text-white">
                      <Bike className="w-3.5 h-3.5" />
                    </div>
                    <span className="mt-1 px-2 py-0.5 rounded bg-[#00B14F] text-white text-[10px] font-bold shadow whitespace-nowrap">
                      {riderName || 'Rider'}
                    </span>
                  </div>
                </AdvancedMarker>
              )}

              {selectedPopup === 'store' && (
                <InfoWindow
                  position={{ lat: storeOrigin.lat, lng: storeOrigin.lng }}
                  onCloseClick={() => setSelectedPopup(null)}
                >
                  <div className="text-slate-900 text-xs space-y-0.5 p-0.5">
                    <p className="font-bold">{storeOrigin.name}</p>
                    <p>{STORE_ORIGIN.addressLabel}</p>
                  </div>
                </InfoWindow>
              )}

              {selectedPopup === 'customer' && (
                <InfoWindow
                  position={{ lat: customerCoords.lat, lng: customerCoords.lng }}
                  onCloseClick={() => setSelectedPopup(null)}
                >
                  <div className="text-slate-900 text-xs space-y-0.5 p-0.5 max-w-[220px]">
                    <p className="font-bold">{customerName}</p>
                    <p>{customerAddress}</p>
                    {customerPhone && <p className="font-mono">{customerPhone}</p>}
                  </div>
                </InfoWindow>
              )}

              {selectedPopup === 'rider' && riderCoords && (
                <InfoWindow
                  position={riderCoords}
                  onCloseClick={() => setSelectedPopup(null)}
                >
                  <div className="text-slate-900 text-xs space-y-0.5 p-0.5">
                    <p className="font-bold">{riderName || 'Delivery Rider'}</p>
                    <p>{statusHeadline}</p>
                    {riderPhone && <p className="font-mono">{riderPhone}</p>}
                  </div>
                </InfoWindow>
              )}
            </GoogleMap>
          </APIProvider>

          {mode === 'staff' && (
            <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:right-auto bg-[#090B0F]/90 border border-white/15 rounded-lg px-3 py-1.5 text-[11px] text-slate-200 backdrop-blur-xs">
              Tap anywhere on the map to move rider pin, or use Live GPS / Route Simulation below.
            </div>
          )}
        </div>
      )}

      {/* Grab-style Bottom Destination Strip */}
      <div className="px-4 py-3 bg-[#101622] border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-start gap-2.5 min-w-0">
          <Navigation className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-white font-medium truncate">
              Drop-off: {customerName}
              {customerCoords.isApproximate && (
                <span className="ml-2 text-[10px] text-amber-300">(Approximate city pin)</span>
              )}
            </p>
            <p className="text-slate-400 truncate">{customerAddress}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {customerPhone && mode === 'staff' && (
            <a
              href={`tel:${customerPhone}`}
              className="px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#090B0F] text-slate-200 hover:text-white inline-flex items-center gap-1.5"
            >
              <Phone className="w-3 h-3 text-emerald-400" />
              Call Customer
            </a>
          )}
          <a
            href={googleMapsNavUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/40 text-[#59B2FF] hover:bg-[#0088FF]/25 inline-flex items-center gap-1.5 font-medium"
          >
            <ExternalLink className="w-3 h-3" />
            Open in Google Maps
          </a>
        </div>
      </div>
    </div>
  );
}

export function StoreHubLocationMap({
  orderNumber,
  storeOrigin = STORE_ORIGIN,
  subtitle,
}: {
  orderNumber?: string;
  storeOrigin?: { name: string; lat: number; lng: number; addressLabel?: string; mapsUrl?: string };
  subtitle?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [recenterKey, setRecenterKey] = useState(0);

  const mapsLink =
    storeOrigin.mapsUrl ||
    STORE_ORIGIN.mapsUrl ||
    `https://www.google.com/maps/search/?api=1&query=${storeOrigin.lat},${storeOrigin.lng}`;

  useEffect(() => {
    if (!useFallbackMap || !containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [storeOrigin.lat, storeOrigin.lng],
      zoom: 16,
      zoomControl: true,
    });
    attachDarkTilesWithFallback(map);

    L.marker([storeOrigin.lat, storeOrigin.lng], {
      icon: createStoreDivIcon('CIRCUIT ENTHUSIAST STORE'),
      interactive: true,
    })
      .bindPopup(
        `<strong>CIRCUIT ENTHUSIAST COMPUTER STORE</strong><br/><span style="color:#60a5fa;">${escapeHtml(storeOrigin.name)}</span><br/>${escapeHtml(
          storeOrigin.addressLabel || STORE_ORIGIN.addressLabel
        )}`
      )
      .addTo(map)
      .openPopup();

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [useFallbackMap, storeOrigin.lat, storeOrigin.lng, storeOrigin.name, storeOrigin.addressLabel]);

  useEffect(() => {
    if (mapRef.current && recenterKey > 0) {
      mapRef.current.setView([storeOrigin.lat, storeOrigin.lng], 16, { animate: true });
    }
  }, [recenterKey, storeOrigin.lat, storeOrigin.lng]);

  return (
    <div className="rounded-xl border border-[#0088FF]/35 bg-[#0B0E14] overflow-hidden">
      <div className="p-4 bg-[#101622] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[#0088FF]/15 border border-[#0088FF]/40 flex items-center justify-center shrink-0">
            <Store className="w-4 h-4 text-[#0088FF]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-white">
                CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION
              </span>
              {orderNumber && (
                <span className="px-2 py-0.5 rounded bg-[#0088FF]/15 border border-[#0088FF]/35 text-[11px] font-mono text-[#66B8FF]">
                  {orderNumber}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              {subtitle || STORE_ORIGIN.addressLabel}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setRecenterKey((k) => k + 1)}
            title="Center on Store"
            className="p-2 rounded-lg border border-white/15 bg-[#090B0F] text-slate-200 hover:text-white hover:border-[#0088FF]"
          >
            <Crosshair className="w-3.5 h-3.5" />
          </button>
          <a
            href={mapsLink}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/40 text-[#59B2FF] hover:bg-[#0088FF]/25 inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
          >
            <ExternalLink className="w-3 h-3" />
            Open in Google Maps
          </a>
        </div>
      </div>

      {useFallbackMap ? (
        <div className="relative w-full h-[270px] sm:h-[320px]">
          <div ref={containerRef} className="grab-leaflet-map w-full h-full" />
        </div>
      ) : (
        <div className="relative w-full h-[270px] sm:h-[320px]">
          <APIProvider
            apiKey={GOOGLE_MAPS_API_KEY}
            libraries={['marker', 'routes']}
            language="en"
            region="PH"
          >
            <GmpStatusMonitor onUnavailable={markGmpUnavailable} />
            <GoogleMap
              mapId={MAP_ID}
              internalUsageAttributionIds={ATTRIBUTION_IDS}
              defaultCenter={{ lat: storeOrigin.lat, lng: storeOrigin.lng }}
              defaultZoom={16}
              gestureHandling="greedy"
              streetViewControl={false}
              mapTypeControl={false}
            >
              <CheckoutPanHelper lat={storeOrigin.lat} lng={storeOrigin.lng} panKey={recenterKey} />
              <AdvancedMarker
                position={{ lat: storeOrigin.lat, lng: storeOrigin.lng }}
                title={storeOrigin.name}
              >
                <div className="px-2.5 py-1 rounded-lg bg-[#090B0F] border border-[#0088FF] text-[10px] font-semibold text-white shadow-lg flex items-center gap-1.5">
                  <Store className="w-3 h-3 text-[#0088FF]" />
                  CIRCUIT ENTHUSIAST STORE
                </div>
              </AdvancedMarker>
            </GoogleMap>
          </APIProvider>
        </div>
      )}
    </div>
  );
}
