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
  Landmark,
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
const ESRI_TILE_ATTRIBUTION = 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, OpenStreetMap contributors';

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function attachDarkTiles(map: L.Map): L.TileLayer {
  const layer = L.tileLayer(OSM_TILE_URL, {
    attribution: OSM_TILE_ATTRIBUTION,
    maxZoom: 19,
    maxNativeZoom: 19,
  });
  let errorCount = 0;
  let switchedToEsri = false;
  layer.on('tileerror', () => {
    errorCount += 1;
    if (switchedToEsri || errorCount < 2) return;
    switchedToEsri = true;
    layer.setUrl(ESRI_STREET_TILE_URL);
    map.attributionControl?.removeAttribution(OSM_TILE_ATTRIBUTION);
    map.attributionControl?.addAttribution(ESRI_TILE_ATTRIBUTION);
  });
  layer.addTo(map);
  return layer;
}

function attachLeafletResizeSync(container: HTMLElement, map: L.Map): () => void {
  const timer = window.setTimeout(() => {
    map.invalidateSize({ animate: false });
  }, 140);
  if (typeof ResizeObserver === 'undefined') {
    return () => window.clearTimeout(timer);
  }
  const ro = new ResizeObserver(() => {
    map.invalidateSize({ animate: false });
  });
  ro.observe(container);
  return () => {
    window.clearTimeout(timer);
    ro.disconnect();
  };
}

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
      return;
    }
    if (status === APILoadingStatus.LOADED) {
      return;
    }
    // If privacy shields / adblockers block maps.googleapis.com (ERR_BLOCKED_BY_CLIENT), fall back cleanly after 3.5s
    const timer = window.setTimeout(() => {
      onUnavailableRef.current();
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [status]);

  return null;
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
  const inFlightRef = useRef<{ key: string; promise: Promise<unknown> } | null>(null);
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
      if (originShiftKm < 0.25 && destShiftKm < 0.05 && polylinesRef.current.length > 0) {
        return;
      }
    }

    const reqKey = `${originLat.toFixed(4)},${originLng.toFixed(4)}->${destLat.toFixed(4)},${destLng.toFixed(4)}`;
    if (lastFetchedKeyRef.current === reqKey) {
      return;
    }

    let cancelled = false;
    let promise: Promise<{
      routes?: {
        distanceMeters?: number;
        durationMillis?: number;
        viewport?: LatLngBoundsLiteralLike;
        createPolylines: (options?: Record<string, unknown>) => MapPolylineLike[];
      }[];
    }>;

    if (inFlightRef.current?.key === reqKey) {
      promise = inFlightRef.current.promise as typeof promise;
    } else {
      promise = routesLib.Route.computeRoutes({
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destLat, lng: destLng },
        travelMode: 'DRIVING',
        fields: ['path', 'viewport', 'distanceMeters', 'durationMillis'],
      });
      inFlightRef.current = { key: reqKey, promise };
    }

    promise
      .then((res) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === reqKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = reqKey;
        lastOriginRef.current = { lat: originLat, lng: originLng };
        lastDestRef.current = { lat: destLat, lng: destLng };

        polylinesRef.current.forEach((p) => p.setMap(null));
        polylinesRef.current = [];

        const primary = res.routes?.[0];
        if (!primary) return;

        // Grab-style outer soft glow + vivid green driving path
        const glowLines = primary.createPolylines({
          polylineOptions: {
            strokeColor: '#00B14F',
            strokeWeight: 10,
            strokeOpacity: 0.25,
          },
        });
        const coreLines = primary.createPolylines({
          polylineOptions: {
            strokeColor: '#00B14F',
            strokeWeight: 5,
            strokeOpacity: 0.96,
          },
        });
        glowLines.forEach((line) => line.setMap(map));
        coreLines.forEach((line) => line.setMap(map));
        polylinesRef.current = [...glowLines, ...coreLines];

        if (fitOnRoute && primary.viewport) {
          map.fitBounds(primary.viewport, { top: 48, right: 44, bottom: 48, left: 44 });
        }

        const pathPoints: { lat: number; lng: number }[] = [];
        coreLines.forEach((line) => {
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
        if (inFlightRef.current?.key === reqKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = reqKey;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.toLowerCase().includes('quota')
        ) {
          dispatchGmpQuotaExceeded();
        }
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

function makeStoreHubDivIcon(): L.DivIcon {
  return L.divIcon({
    className: 'dtb-leaflet-pin',
    html: `<div class="flex flex-col items-center cursor-pointer select-none">
      <div class="px-2 py-0.5 rounded-md bg-[#090B0F] border border-[#0088FF] text-[11px] font-semibold text-white shadow-lg flex items-center gap-1 whitespace-nowrap">
        <span class="w-2 h-2 rounded-full bg-[#0088FF] inline-block shrink-0"></span>
        <span>Store Hub</span>
      </div>
    </div>`,
    iconSize: [96, 28],
    iconAnchor: [48, 14],
  });
}

function makeCheckoutDropPinIcon(isStarter: boolean): L.DivIcon {
  const label = isStarter ? 'Drag Drop-off Pin' : 'Drop-off Pin';
  return L.divIcon({
    className: 'dtb-leaflet-pin',
    html: `<div class="flex flex-col items-center cursor-grab active:cursor-grabbing select-none">
      <div class="px-2.5 py-0.5 rounded bg-[#00B14F] text-white text-[11px] font-bold shadow-lg mb-1 whitespace-nowrap border border-white/25">
        ${escapeHtml(label)}
      </div>
      <div class="w-3.5 h-3.5 rounded-full bg-[#00B14F] border-2 border-white shadow-lg"></div>
    </div>`,
    iconSize: [130, 44],
    iconAnchor: [65, 36],
  });
}

function makeCustomerTrackingIcon(label: string, draggable: boolean): L.DivIcon {
  return L.divIcon({
    className: 'dtb-leaflet-pin',
    html: `<div class="flex flex-col items-center ${draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} select-none">
      <div class="px-2 py-0.5 rounded-md bg-[#090B0F] border border-amber-400 text-[11px] font-bold text-amber-300 shadow-lg mb-1 whitespace-nowrap">
        ${escapeHtml(label)}
      </div>
      <div class="w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-white shadow-md"></div>
    </div>`,
    iconSize: [140, 42],
    iconAnchor: [70, 35],
  });
}

function makeRiderTrackingIcon(label: string, draggable: boolean): L.DivIcon {
  return L.divIcon({
    className: 'dtb-leaflet-pin',
    html: `<div class="relative flex flex-col items-center ${draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} select-none">
      <span class="absolute -top-1.5 w-8 h-8 rounded-full bg-[#00B14F]/35 animate-ping"></span>
      <div class="relative w-6 h-6 rounded-full bg-[#00B14F] border-2 border-white shadow-xl flex items-center justify-center text-white text-[10px] font-bold">
        R
      </div>
      <span class="mt-1 px-2 py-0.5 rounded-md bg-[#00B14F] text-white text-[11px] font-bold shadow whitespace-nowrap">
        ${escapeHtml(label)}
      </span>
    </div>`,
    iconSize: [110, 52],
    iconAnchor: [55, 16],
  });
}

function makeStorePlaceIcon(): L.DivIcon {
  return L.divIcon({
    className: 'dtb-leaflet-pin',
    html: `<div class="flex flex-col items-center select-none">
      <div class="px-2.5 py-1 rounded-md bg-[#090B0F] border border-[#00B14F] text-[11px] font-bold text-white shadow-xl flex items-center gap-1.5 whitespace-nowrap">
        <span class="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse shrink-0"></span>
        <span>CIRCUIT ENTHUSIAST STORE</span>
      </div>
      <div class="w-3 h-3 rounded-full bg-[#00B14F] border-2 border-white shadow-md mt-1"></div>
    </div>`,
    iconSize: [210, 44],
    iconAnchor: [105, 38],
  });
}

function FallbackLeafletCheckoutMap({
  pinLat,
  pinLng,
  hasPinnedCustomer,
  panKey,
  landmarkLabel,
  onPickLocation,
}: {
  pinLat: number;
  pinLng: number;
  hasPinnedCustomer: boolean;
  panKey: number;
  landmarkLabel?: string;
  onPickLocation: (coords: { lat: number; lng: number }, shouldReverseGeocode?: boolean) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const dropMarkerRef = useRef<L.Marker | null>(null);
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [pinLat, pinLng],
      zoom: hasPinnedCustomer ? 16 : 15,
      zoomControl: true,
    });
    map.attributionControl.setPrefix('');
    attachDarkTiles(map);

    L.marker([STORE_ORIGIN.lat, STORE_ORIGIN.lng], {
      icon: makeStoreHubDivIcon(),
      interactive: false,
      zIndexOffset: 100,
    }).addTo(map);

    const dropMarker = L.marker([pinLat, pinLng], {
      icon: makeCheckoutDropPinIcon(!hasPinnedCustomer),
      draggable: true,
      autoPan: true,
      zIndexOffset: 1000,
    }).addTo(map);

    dropMarker.on('dragend', () => {
      const pos = dropMarker.getLatLng();
      onPickRef.current({ lat: Number(pos.lat.toFixed(6)), lng: Number(pos.lng.toFixed(6)) }, true);
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      const picked = {
        lat: Number(ev.latlng.lat.toFixed(6)),
        lng: Number(ev.latlng.lng.toFixed(6)),
      };
      dropMarker.setLatLng([picked.lat, picked.lng]);
      onPickRef.current(picked, true);
    });

    mapRef.current = map;
    dropMarkerRef.current = dropMarker;
    const detachResize = attachLeafletResizeSync(containerRef.current, map);

    return () => {
      detachResize();
      map.remove();
      mapRef.current = null;
      dropMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!dropMarkerRef.current) return;
    dropMarkerRef.current.setLatLng([pinLat, pinLng]);
    dropMarkerRef.current.setIcon(makeCheckoutDropPinIcon(!hasPinnedCustomer));
  }, [pinLat, pinLng, hasPinnedCustomer]);

  useEffect(() => {
    if (!mapRef.current || panKey === 0) return;
    const currentZoom = mapRef.current.getZoom();
    mapRef.current.setView([pinLat, pinLng], Math.max(currentZoom, 16), { animate: true });
  }, [pinLat, pinLng, panKey]);

  return (
    <div className="relative w-full h-[250px] sm:h-[290px] bg-[#0B0E14]">
      <div ref={containerRef} className="dtb-leaflet-map dtb-leaflet-dark-tiles w-full h-full z-0" />
      <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto sm:max-w-md z-[400] bg-[#090B0F]/92 border border-[#00B14F]/45 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-100 backdrop-blur-xs shadow-lg space-y-0.5">
        {landmarkLabel ? (
          <p className="font-semibold text-[#4ADE80] inline-flex items-center gap-1.5">
            <Landmark className="w-2.5 h-2.5 shrink-0" />
            <span>Auto-Detected Landmark: {landmarkLabel}</span>
          </p>
        ) : null}
        <p className="text-slate-300">
          {hasPinnedCustomer
            ? `Drag the green Drop-off Pin or tap anywhere to refine (${pinLat.toFixed(5)}, ${pinLng.toFixed(5)})`
            : 'Drag the green Drop-off Pin or tap anywhere on the map to pin your exact drop-off.'}
        </p>
      </div>
    </div>
  );
}

function FallbackLeafletTrackingMap({
  mode,
  orderNumber,
  storeOrigin,
  customerCoords,
  riderCoords,
  customerName,
  riderName,
  landmarkLabel,
  pinClickTarget,
  routePathPoints,
  recenterKey,
  onSelectPopup,
  onMapClickRiderPosition,
  onMapClickCustomerPosition,
}: {
  mode: 'customer' | 'staff' | 'admin';
  orderNumber: string;
  storeOrigin: { name: string; lat: number; lng: number };
  customerCoords: { lat: number; lng: number; isApproximate?: boolean };
  riderCoords: { lat: number; lng: number } | null;
  customerName: string;
  riderName?: string;
  landmarkLabel?: string;
  pinClickTarget: 'rider' | 'customer';
  routePathPoints: { lat: number; lng: number }[];
  recenterKey: number;
  onSelectPopup: (target: 'store' | 'customer' | 'rider') => void;
  onMapClickRiderPosition?: (coords: { lat: number; lng: number }) => void;
  onMapClickCustomerPosition?: (coords: { lat: number; lng: number }) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const storeMarkerRef = useRef<L.Marker | null>(null);
  const customerMarkerRef = useRef<L.Marker | null>(null);
  const riderMarkerRef = useRef<L.Marker | null>(null);
  const glowLineRef = useRef<L.Polyline | null>(null);
  const coreLineRef = useRef<L.Polyline | null>(null);
  const didInitialFitRef = useRef(false);

  const clickTargetRef = useRef(pinClickTarget);
  clickTargetRef.current = pinClickTarget;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const onRiderRef = useRef(onMapClickRiderPosition);
  onRiderRef.current = onMapClickRiderPosition;
  const onCustomerRef = useRef(onMapClickCustomerPosition);
  onCustomerRef.current = onMapClickCustomerPosition;
  const onSelectPopupRef = useRef(onSelectPopup);
  onSelectPopupRef.current = onSelectPopup;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [riderCoords?.lat ?? customerCoords.lat, riderCoords?.lng ?? customerCoords.lng],
      zoom: 14,
      zoomControl: true,
    });
    map.attributionControl.setPrefix('');
    attachDarkTiles(map);

    const storeMarker = L.marker([storeOrigin.lat, storeOrigin.lng], {
      icon: makeStoreHubDivIcon(),
      zIndexOffset: 100,
    }).addTo(map);
    storeMarker.on('click', () => onSelectPopupRef.current('store'));

    const canDragCustomer = mode !== 'customer' && Boolean(onMapClickCustomerPosition);
    const customerMarker = L.marker([customerCoords.lat, customerCoords.lng], {
      icon: makeCustomerTrackingIcon(mode === 'customer' ? 'Your Location' : customerName, canDragCustomer),
      draggable: canDragCustomer,
      autoPan: true,
      zIndexOffset: 400,
    }).addTo(map);
    customerMarker.on('click', () => onSelectPopupRef.current('customer'));
    customerMarker.on('dragend', () => {
      const pos = customerMarker.getLatLng();
      onCustomerRef.current?.({ lat: Number(pos.lat.toFixed(6)), lng: Number(pos.lng.toFixed(6)) });
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (modeRef.current === 'customer') return;
      const picked = {
        lat: Number(ev.latlng.lat.toFixed(6)),
        lng: Number(ev.latlng.lng.toFixed(6)),
      };
      if (clickTargetRef.current === 'customer' && onCustomerRef.current) {
        onCustomerRef.current(picked);
      } else if (onRiderRef.current) {
        onRiderRef.current(picked);
      }
    });

    mapRef.current = map;
    storeMarkerRef.current = storeMarker;
    customerMarkerRef.current = customerMarker;
    const detachResize = attachLeafletResizeSync(containerRef.current, map);

    return () => {
      detachResize();
      map.remove();
      mapRef.current = null;
      storeMarkerRef.current = null;
      customerMarkerRef.current = null;
      riderMarkerRef.current = null;
      glowLineRef.current = null;
      coreLineRef.current = null;
      didInitialFitRef.current = false;
    };
  }, [orderNumber]);

  useEffect(() => {
    storeMarkerRef.current?.setLatLng([storeOrigin.lat, storeOrigin.lng]);
  }, [storeOrigin.lat, storeOrigin.lng]);

  useEffect(() => {
    const marker = customerMarkerRef.current;
    if (!marker) return;
    const canDragCustomer = mode !== 'customer' && Boolean(onMapClickCustomerPosition);
    marker.setLatLng([customerCoords.lat, customerCoords.lng]);
    marker.setIcon(
      makeCustomerTrackingIcon(mode === 'customer' ? 'Your Location' : customerName, canDragCustomer)
    );
    if (marker.dragging) {
      if (canDragCustomer) marker.dragging.enable();
      else marker.dragging.disable();
    }
  }, [customerCoords.lat, customerCoords.lng, customerName, mode, Boolean(onMapClickCustomerPosition)]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (riderCoords) {
      const canDragRider = mode !== 'customer' && Boolean(onMapClickRiderPosition);
      if (!riderMarkerRef.current) {
        const rm = L.marker([riderCoords.lat, riderCoords.lng], {
          icon: makeRiderTrackingIcon(riderName || 'Rider', canDragRider),
          draggable: canDragRider,
          autoPan: true,
          zIndexOffset: 900,
        }).addTo(map);
        rm.on('click', () => onSelectPopupRef.current('rider'));
        rm.on('dragend', () => {
          const pos = rm.getLatLng();
          onRiderRef.current?.({ lat: Number(pos.lat.toFixed(6)), lng: Number(pos.lng.toFixed(6)) });
        });
        riderMarkerRef.current = rm;
      } else {
        riderMarkerRef.current.setLatLng([riderCoords.lat, riderCoords.lng]);
        riderMarkerRef.current.setIcon(makeRiderTrackingIcon(riderName || 'Rider', canDragRider));
        if (riderMarkerRef.current.dragging) {
          if (canDragRider) riderMarkerRef.current.dragging.enable();
          else riderMarkerRef.current.dragging.disable();
        }
      }
    } else if (riderMarkerRef.current) {
      riderMarkerRef.current.remove();
      riderMarkerRef.current = null;
    }
  }, [riderCoords?.lat, riderCoords?.lng, riderName, mode, Boolean(onMapClickRiderPosition)]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (glowLineRef.current) {
      glowLineRef.current.remove();
      glowLineRef.current = null;
    }
    if (coreLineRef.current) {
      coreLineRef.current.remove();
      coreLineRef.current = null;
    }

    const originPt = riderCoords ?? { lat: storeOrigin.lat, lng: storeOrigin.lng };
    const latLngs: L.LatLngExpression[] =
      routePathPoints.length >= 2
        ? routePathPoints.map((pt) => [pt.lat, pt.lng])
        : [
            [originPt.lat, originPt.lng],
            [customerCoords.lat, customerCoords.lng],
          ];

    glowLineRef.current = L.polyline(latLngs, {
      color: '#00B14F',
      weight: 10,
      opacity: 0.25,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(map);

    coreLineRef.current = L.polyline(latLngs, {
      color: '#00B14F',
      weight: 5,
      opacity: 0.96,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(map);
  }, [
    routePathPoints,
    riderCoords?.lat,
    riderCoords?.lng,
    storeOrigin.lat,
    storeOrigin.lng,
    customerCoords.lat,
    customerCoords.lng,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (didInitialFitRef.current && recenterKey === 0) return;

    const pts: L.LatLngExpression[] = [
      [storeOrigin.lat, storeOrigin.lng],
      [customerCoords.lat, customerCoords.lng],
    ];
    if (riderCoords) pts.push([riderCoords.lat, riderCoords.lng]);
    const bounds = L.latLngBounds(pts);
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
    didInitialFitRef.current = true;
  }, [recenterKey, storeOrigin.lat, storeOrigin.lng, customerCoords.lat, customerCoords.lng, riderCoords?.lat, riderCoords?.lng]);

  return (
    <div className="relative w-full h-[340px] sm:h-[410px] bg-[#0B0E14]">
      <div ref={containerRef} className="dtb-leaflet-map dtb-leaflet-dark-tiles w-full h-full z-0" />
      <div className="pointer-events-none absolute top-3 left-12 right-3 flex flex-wrap items-center gap-2 z-[400]">
        <span className="px-2.5 py-1 rounded-full bg-[#090B0F]/92 border border-[#00B14F]/45 text-[11px] font-semibold text-emerald-300 backdrop-blur-xs shadow-lg inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse" />
          Grab-Style Live Tracking
        </span>
        {landmarkLabel && (
          <span className="px-2 py-0.5 rounded-full bg-[#090B0F]/92 border border-amber-400/40 text-[11px] font-medium text-amber-200 backdrop-blur-xs shadow-lg inline-flex items-center gap-1">
            <Landmark className="w-2.5 h-2.5 text-amber-400 shrink-0" />
            <span>{landmarkLabel}</span>
          </span>
        )}
      </div>

      {mode !== 'customer' && (onMapClickRiderPosition || onMapClickCustomerPosition) && (
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:right-auto z-[400] bg-[#090B0F]/92 border border-white/15 rounded-lg px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-xs">
          {pinClickTarget === 'customer'
            ? 'Drag Customer pin or tap anywhere on the map to adjust Customer Drop-off pin.'
            : 'Drag Rider pin or tap anywhere on the map to update Staff/Rider live pin, or use Live GPS / Route Simulation.'}
        </div>
      )}
    </div>
  );
}

function FallbackLeafletStoreMap({
  storeOrigin,
  recenterKey,
}: {
  storeOrigin: { name: string; lat: number; lng: number; addressLabel?: string };
  recenterKey: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [storeOrigin.lat, storeOrigin.lng],
      zoom: 16,
      zoomControl: true,
    });
    map.attributionControl.setPrefix('');
    attachDarkTiles(map);

    L.marker([storeOrigin.lat, storeOrigin.lng], {
      icon: makeStorePlaceIcon(),
    }).addTo(map);

    mapRef.current = map;
    const detachResize = attachLeafletResizeSync(containerRef.current, map);
    return () => {
      detachResize();
      map.remove();
      mapRef.current = null;
    };
  }, [storeOrigin.lat, storeOrigin.lng]);

  useEffect(() => {
    if (!mapRef.current || recenterKey === 0) return;
    mapRef.current.setView([storeOrigin.lat, storeOrigin.lng], 16, { animate: true });
  }, [storeOrigin.lat, storeOrigin.lng, recenterKey]);

  return (
    <div className="relative w-full h-[260px] sm:h-[320px] bg-[#0B0E14]">
      <div ref={containerRef} className="dtb-leaflet-map dtb-leaflet-dark-tiles w-full h-full z-0" />
      <div className="pointer-events-none absolute bottom-3 left-3 z-[400] bg-[#090B0F]/92 border border-[#00B14F]/45 rounded-lg px-2.5 py-1 text-[11px] text-white backdrop-blur-xs shadow-lg flex items-center gap-2">
        <span className="w-1.5 h-1.5 rounded-full bg-[#00B14F] animate-pulse shrink-0" />
        <span>
          <strong>CIRCUIT ENTHUSIAST STORE</strong> · D. Suazo St., Poblacion District, Davao City
        </span>
      </div>
    </div>
  );
}

export function CheckoutLocationPickerMap({
  lat,
  lng,
  onPickLocation,
  matchedLabel,
  landmarkLabel,
  autoGeocoding = false,
}: {
  lat: number | null;
  lng: number | null;
  onPickLocation: (coords: { lat: number; lng: number }, shouldReverseGeocode?: boolean) => void;
  matchedLabel?: string;
  landmarkLabel?: string;
  autoGeocoding?: boolean;
}) {
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [panKey, setPanKey] = useState(0);
  const hasPinnedCustomer =
    lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);
  const activePinLat = hasPinnedCustomer ? (lat as number) : Number((STORE_ORIGIN.lat + 0.0028).toFixed(6));
  const activePinLng = hasPinnedCustomer ? (lng as number) : Number((STORE_ORIGIN.lng + 0.0028).toFixed(6));

  useEffect(() => {
    if (hasPinnedCustomer) {
      setPanKey((k) => k + 1);
    }
  }, [hasPinnedCustomer, lat, lng]);

  return (
    <div className="rounded-xl border border-white/12 bg-[#0B0E14] overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#101520]">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
              <MapPin className="w-2.5 h-2.5 text-[#00B14F] shrink-0" />
              Delivery Location Drop-off Pin
            </p>
            {autoGeocoding ? (
              <span className="px-2 py-0.5 rounded bg-[#0088FF]/15 border border-[#0088FF]/35 text-[11px] font-medium text-[#60A5FA]">
                Detecting landmark...
              </span>
            ) : landmarkLabel ? (
              <span className="px-2 py-0.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/40 text-[11px] font-semibold text-[#4ADE80] inline-flex items-center gap-1">
                <Landmark className="w-2.5 h-2.5 shrink-0" />
                {landmarkLabel}
              </span>
            ) : null}
          </div>
          <p className="text-[11px] text-slate-400 truncate">
            {hasPinnedCustomer
              ? `Pinned: ${(lat as number).toFixed(5)}, ${(lng as number).toFixed(5)}${matchedLabel ? ` · ${matchedLabel}` : ''}`
              : 'Drag the green Drop-off Pin or tap anywhere on the map, or type your delivery address above.'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setPanKey((k) => k + 1)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-[#090B0F] text-xs font-medium text-slate-200 hover:text-white hover:border-[#00B14F] whitespace-nowrap self-start sm:self-auto shrink-0"
        >
          <Crosshair className="w-3 h-3 text-[#00B14F] shrink-0" />
          <span>Center Pin</span>
        </button>
      </div>

      {useFallbackMap ? (
        <FallbackLeafletCheckoutMap
          pinLat={activePinLat}
          pinLng={activePinLng}
          hasPinnedCustomer={hasPinnedCustomer}
          panKey={panKey}
          landmarkLabel={landmarkLabel}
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
              defaultCenter={{ lat: activePinLat, lng: activePinLng }}
              defaultZoom={hasPinnedCustomer ? 16 : 15}
              gestureHandling="greedy"
              disableDefaultUI={false}
              streetViewControl={false}
              mapTypeControl={false}
              {...({ colorScheme: 'DARK' } as Record<string, unknown>)}
              onClick={(ev) => {
                const latLng = ev.detail.latLng;
                if (!latLng) return;
                onPickLocation({ lat: latLng.lat, lng: latLng.lng }, true);
              }}
            >
              <CheckoutPanHelper lat={activePinLat} lng={activePinLng} panKey={panKey} />

              <AdvancedMarker
                position={{ lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng }}
                title={STORE_ORIGIN.name}
                zIndex={10}
              >
                <div className="px-2 py-0.5 rounded-md bg-[#090B0F] border border-[#0088FF] text-[11px] font-semibold text-white shadow-lg flex items-center gap-1 whitespace-nowrap">
                  <Store className="w-2.5 h-2.5 text-[#0088FF] shrink-0" />
                  Store Hub
                </div>
              </AdvancedMarker>

              <AdvancedMarker
                position={{ lat: activePinLat, lng: activePinLng }}
                draggable
                clickable
                zIndex={40}
                onDragEnd={(ev) => {
                  const pos = ev.latLng;
                  if (!pos) return;
                  onPickLocation({ lat: pos.lat(), lng: pos.lng() }, true);
                }}
                title="Drag to set Your Delivery Pin"
              >
                <div className="flex flex-col items-center cursor-grab active:cursor-grabbing select-none">
                  <div className="px-2.5 py-0.5 rounded bg-[#00B14F] text-white text-[11px] font-bold shadow-lg mb-1 whitespace-nowrap border border-white/25">
                    {hasPinnedCustomer ? 'Drop-off Pin' : 'Drag Drop-off Pin'}
                  </div>
                  <div className="w-3.5 h-3.5 rounded-full bg-[#00B14F] border-2 border-white shadow-lg" />
                </div>
              </AdvancedMarker>
            </GoogleMap>
          </APIProvider>
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto sm:max-w-md bg-[#090B0F]/92 border border-[#00B14F]/40 rounded-lg px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-xs shadow-lg">
            Drag the green Drop-off Pin or tap anywhere on the map to set your exact drop-off.
          </div>
        </div>
      )}
    </div>
  );
}

export interface GrabTrackingMapProps {
  mode: 'customer' | 'staff' | 'admin';
  orderNumber: string;
  orderStatus: string;
  customerName: string;
  customerAddress: string;
  customerPhone?: string;
  landmarkLabel?: string;
  storeOrigin?: { name: string; lat: number; lng: number };
  customerCoords: { lat: number; lng: number; isApproximate?: boolean };
  riderCoords: { lat: number; lng: number } | null;
  riderName?: string;
  riderPhone?: string;
  riderStatus?: string;
  riderUpdatedAt?: string | null;
  pinClickTarget?: 'rider' | 'customer';
  onMapClickRiderPosition?: (coords: { lat: number; lng: number }) => void;
  onMapClickCustomerPosition?: (coords: { lat: number; lng: number }) => void;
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
  landmarkLabel,
  storeOrigin = STORE_ORIGIN,
  customerCoords,
  riderCoords,
  riderName,
  riderPhone,
  riderStatus,
  riderUpdatedAt,
  pinClickTarget = 'rider',
  onMapClickRiderPosition,
  onMapClickCustomerPosition,
  onRoutePathReady,
}: GrabTrackingMapProps) {
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [selectedPopup, setSelectedPopup] = useState<'store' | 'rider' | 'customer' | null>(null);
  const [routeMetrics, setRouteMetrics] = useState<{
    distanceMeters: number;
    durationMillis: number;
  } | null>(null);
  const [routePathPoints, setRoutePathPoints] = useState<{ lat: number; lng: number }[]>([]);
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

  const onRoutePathReadyRef = useRef(onRoutePathReady);
  onRoutePathReadyRef.current = onRoutePathReady;
  const lastBackendRouteKeyRef = useRef('');

  // When Google Maps JS fallback is active, resolve accurate road route waypoints, distance, and ETA via /api/maps/route
  useEffect(() => {
    if (!useFallbackMap) return;
    if (straightKm < 0.03) {
      setRoutePathPoints([]);
      return;
    }
    const reqKey = `${routeOrigin.lat.toFixed(4)},${routeOrigin.lng.toFixed(4)}->${customerCoords.lat.toFixed(4)},${customerCoords.lng.toFixed(4)}`;
    if (lastBackendRouteKeyRef.current === reqKey) return;

    let cancelled = false;
    fetch('/api/maps/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: routeOrigin.lat,
        originLng: routeOrigin.lng,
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
          if (cancelled) return;
          lastBackendRouteKeyRef.current = reqKey;
          setRouteMetrics({
            distanceMeters: Number(data.distanceMeters || 0),
            durationMillis: Number(data.durationMillis || 0),
          });
          if (Array.isArray(data.pathPoints) && data.pathPoints.length >= 2) {
            setRoutePathPoints(data.pathPoints);
            onRoutePathReadyRef.current?.(
              data.pathPoints,
              Number(data.distanceMeters || 0),
              Number(data.durationMillis || 0)
            );
          }
        }
      )
      .catch(() => {
        if (cancelled) return;
        lastBackendRouteKeyRef.current = reqKey;
      });

    return () => {
      cancelled = true;
    };
  }, [
    useFallbackMap,
    routeOrigin.lat,
    routeOrigin.lng,
    customerCoords.lat,
    customerCoords.lng,
    straightKm,
  ]);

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
    <div className="rounded-xl border border-[#00B14F]/40 bg-[#0B0E14] overflow-hidden shadow-xl shadow-black/40">
      {/* Grab-style Live Status Bar */}
      <div className="p-3 sm:p-4 bg-gradient-to-r from-[#0F1B17] via-[#101622] to-[#101622] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="relative w-6 h-6 rounded-full bg-[#00B14F]/20 border border-[#00B14F]/60 flex items-center justify-center shrink-0 mt-0.5">
            <span className="absolute inset-0 rounded-full bg-[#00B14F]/25 animate-ping" />
            <Bike className="w-3 h-3 text-[#00B14F] relative z-10" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-white">{statusHeadline}</span>
              <span className="px-2 py-0.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/35 text-[11px] font-mono text-[#4ADE80]">
                {orderNumber}
              </span>
              <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {riderCoords ? 'Live GPS' : 'Live Route'}
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-0.5 truncate">
              {riderName ? `Rider: ${riderName}` : 'Rider: Store Express Dispatch'}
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

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <div className="px-2.5 py-1 rounded-lg bg-[#090B0F] border border-[#00B14F]/30 text-xs">
            <span className="text-slate-400 mr-1 inline-flex items-center gap-1">
              <Route className="w-2.5 h-2.5 text-[#00B14F]" />
              Dist:
            </span>
            <span className="font-mono font-bold text-white tabular-nums">{displayDistanceKm} km</span>
          </div>
          <div className="px-2.5 py-1 rounded-lg bg-[#090B0F] border border-[#0088FF]/30 text-xs">
            <span className="text-slate-400 mr-1 inline-flex items-center gap-1">
              <Clock className="w-2.5 h-2.5 text-[#0088FF]" />
              ETA:
            </span>
            <span className="font-mono font-bold text-white tabular-nums">{displayEta}</span>
          </div>
          <button
            type="button"
            onClick={() => setRecenterKey((k) => k + 1)}
            title="Recenter Map"
            aria-label="Recenter Map"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-[#090B0F] text-xs font-medium text-slate-200 hover:text-white hover:border-[#00B14F] whitespace-nowrap"
          >
            <Crosshair className="w-3 h-3 text-[#00B14F] shrink-0" />
            <span>Recenter</span>
          </button>
        </div>
      </div>

      {useFallbackMap ? (
        <FallbackLeafletTrackingMap
          mode={mode}
          orderNumber={orderNumber}
          storeOrigin={storeOrigin}
          customerCoords={customerCoords}
          riderCoords={riderCoords}
          customerName={customerName}
          riderName={riderName}
          landmarkLabel={landmarkLabel}
          pinClickTarget={pinClickTarget}
          routePathPoints={routePathPoints}
          recenterKey={recenterKey}
          onSelectPopup={setSelectedPopup}
          onMapClickRiderPosition={onMapClickRiderPosition}
          onMapClickCustomerPosition={onMapClickCustomerPosition}
        />
      ) : (
        <div className="relative w-full h-[340px] sm:h-[410px]">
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
              {...({ colorScheme: 'DARK' } as Record<string, unknown>)}
              onClick={(ev) => {
                if (mode === 'customer') return;
                const latLng = ev.detail.latLng;
                if (!latLng) return;
                const picked = { lat: latLng.lat, lng: latLng.lng };
                if (pinClickTarget === 'customer' && onMapClickCustomerPosition) {
                  onMapClickCustomerPosition(picked);
                } else if (onMapClickRiderPosition) {
                  onMapClickRiderPosition(picked);
                }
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
                zIndex={10}
              >
                <div className="flex flex-col items-center cursor-pointer">
                  <div className="px-2 py-0.5 rounded-md bg-[#090B0F] border border-[#0088FF] text-[11px] font-bold text-white shadow-lg flex items-center gap-1 whitespace-nowrap">
                    <Store className="w-2.5 h-2.5 text-[#0088FF] shrink-0" />
                    Store Hub
                  </div>
                </div>
              </AdvancedMarker>

              {/* Customer Destination Pin */}
              <AdvancedMarker
                position={{ lat: customerCoords.lat, lng: customerCoords.lng }}
                draggable={mode !== 'customer' && Boolean(onMapClickCustomerPosition)}
                clickable
                onClick={() => setSelectedPopup('customer')}
                onDragEnd={(ev) => {
                  if (mode === 'customer' || !onMapClickCustomerPosition) return;
                  const pos = ev.latLng;
                  if (!pos) return;
                  onMapClickCustomerPosition({ lat: pos.lat(), lng: pos.lng() });
                }}
                title={`Customer: ${customerName}`}
                zIndex={20}
              >
                <div
                  className={`flex flex-col items-center select-none ${
                    mode !== 'customer' && onMapClickCustomerPosition
                      ? 'cursor-grab active:cursor-grabbing'
                      : 'cursor-pointer'
                  }`}
                >
                  <div className="px-2 py-0.5 rounded-md bg-[#090B0F] border border-amber-400 text-[11px] font-bold text-amber-300 shadow-lg mb-1 whitespace-nowrap">
                    {mode === 'customer' ? 'Your Location' : customerName}
                  </div>
                  <div className="w-3 h-3 rounded-full bg-amber-400 border-2 border-white shadow-md" />
                </div>
              </AdvancedMarker>

              {/* Grab-Style Live Rider Marker */}
              {riderCoords && (
                <AdvancedMarker
                  position={riderCoords}
                  draggable={mode !== 'customer' && Boolean(onMapClickRiderPosition)}
                  clickable
                  onClick={() => setSelectedPopup('rider')}
                  onDragEnd={(ev) => {
                    if (mode === 'customer' || !onMapClickRiderPosition) return;
                    const pos = ev.latLng;
                    if (!pos) return;
                    onMapClickRiderPosition({ lat: pos.lat(), lng: pos.lng() });
                  }}
                  title={riderName || 'Delivery Rider'}
                  zIndex={30}
                >
                  <div
                    className={`relative flex flex-col items-center select-none ${
                      mode !== 'customer' && onMapClickRiderPosition
                        ? 'cursor-grab active:cursor-grabbing'
                        : 'cursor-pointer'
                    }`}
                  >
                    <span className="absolute -inset-1.5 rounded-full bg-[#00B14F]/40 animate-ping" />
                    <div className="relative w-6 h-6 rounded-full bg-[#00B14F] border-2 border-white shadow-xl flex items-center justify-center text-white">
                      <Bike className="w-3 h-3" />
                    </div>
                    <span className="mt-1 px-2 py-0.5 rounded-md bg-[#00B14F] text-white text-[11px] font-bold shadow whitespace-nowrap">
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
                    <p className="font-bold">DAVAO TECH BARGAIN STORE HUB</p>
                    <p>{STORE_ORIGIN.addressLabel}</p>
                  </div>
                </InfoWindow>
              )}

              {selectedPopup === 'customer' && (
                <InfoWindow
                  position={{ lat: customerCoords.lat, lng: customerCoords.lng }}
                  onCloseClick={() => setSelectedPopup(null)}
                >
                  <div className="text-slate-900 text-xs space-y-0.5 p-0.5 max-w-[230px]">
                    <p className="font-bold">{customerName}</p>
                    <p>{customerAddress}</p>
                    {landmarkLabel && <p className="font-semibold text-emerald-700">{landmarkLabel}</p>}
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

          <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-[#090B0F]/90 border border-[#00B14F]/45 text-[11px] font-semibold text-emerald-300 backdrop-blur-xs shadow-lg inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse" />
              Grab-Style Google Maps
            </span>
            {landmarkLabel && (
              <span className="px-2 py-0.5 rounded-full bg-[#090B0F]/90 border border-amber-400/40 text-[11px] font-medium text-amber-200 backdrop-blur-xs shadow-lg inline-flex items-center gap-1">
                <Landmark className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                {landmarkLabel}
              </span>
            )}
          </div>

          {mode !== 'customer' && (onMapClickRiderPosition || onMapClickCustomerPosition) && (
            <div className="pointer-events-none absolute bottom-3 left-3 right-3 sm:right-auto bg-[#090B0F]/90 border border-white/15 rounded-lg px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-xs">
              {pinClickTarget === 'customer'
                ? 'Drag Customer pin or tap anywhere on Google Maps to adjust Customer Drop-off pin.'
                : 'Drag Rider pin or tap anywhere on Google Maps to update Staff/Rider live pin, or use Live GPS / Route Simulation.'}
            </div>
          )}
        </div>
      )}

      {/* Grab-style Bottom Destination & Rider Strip */}
      <div className="px-3.5 py-2.5 bg-[#101622] border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
        <div className="flex items-start gap-2 min-w-0">
          <Navigation className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-white font-medium break-words">
              Drop-off: {customerName}
              {customerCoords.isApproximate && (
                <span className="ml-2 text-[11px] text-amber-300">(Approximate city pin)</span>
              )}
            </p>
            <p className="text-slate-300 break-words">{customerAddress}</p>
            {landmarkLabel && (
              <p className="text-[11px] text-[#4ADE80] inline-flex items-center gap-1 mt-0.5">
                <Landmark className="w-2.5 h-2.5 shrink-0" />
                <span>{landmarkLabel}</span>
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {customerPhone && mode !== 'customer' && (
            <a
              href={`tel:${customerPhone}`}
              className="px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#090B0F] text-slate-200 hover:text-white inline-flex items-center gap-1.5"
            >
              <Phone className="w-2.5 h-2.5 text-emerald-400" />
              Call Customer
            </a>
          )}
          <a
            href={googleMapsNavUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1.5 rounded-lg bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] hover:bg-[#00B14F]/25 inline-flex items-center gap-1.5 font-semibold"
          >
            <ExternalLink className="w-2.5 h-2.5" />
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
  const { useFallbackMap, markGmpUnavailable } = useGmpFallbackTrigger();
  const [recenterKey, setRecenterKey] = useState(0);

  const mapsLink =
    storeOrigin.mapsUrl ||
    STORE_ORIGIN.mapsUrl ||
    `https://www.google.com/maps/search/?api=1&query=${storeOrigin.lat},${storeOrigin.lng}`;

  return (
    <div className="rounded-xl border border-[#00B14F]/35 bg-[#0B0E14] overflow-hidden shadow-lg">
      <div className="p-3 sm:p-4 bg-gradient-to-r from-[#0F1B17] via-[#101622] to-[#101622] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-full bg-[#00B14F]/15 border border-[#00B14F]/50 flex items-center justify-center shrink-0 mt-0.5">
            <Store className="w-3 h-3 text-[#00B14F]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-white">
                CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION
              </span>
              {orderNumber && (
                <span className="px-2 py-0.5 rounded bg-[#00B14F]/15 border border-[#00B14F]/35 text-[11px] font-mono text-[#4ADE80]">
                  {orderNumber}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-0.5 truncate">
              {subtitle || STORE_ORIGIN.addressLabel}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setRecenterKey((k) => k + 1)}
            title="Center on Store"
            aria-label="Center on Store"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#090B0F] text-xs font-medium text-slate-200 hover:text-white hover:border-[#00B14F] whitespace-nowrap"
          >
            <Crosshair className="w-3 h-3 text-[#00B14F] shrink-0" />
            <span>Recenter</span>
          </button>
          <a
            href={mapsLink}
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1.5 rounded-lg bg-[#00B14F]/15 border border-[#00B14F]/40 text-[#4ADE80] hover:bg-[#00B14F]/25 inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap"
          >
            <ExternalLink className="w-2.5 h-2.5" />
            Open in Google Maps
          </a>
        </div>
      </div>

      {useFallbackMap ? (
        <FallbackLeafletStoreMap storeOrigin={storeOrigin} recenterKey={recenterKey} />
      ) : (
        <div className="relative w-full h-[260px] sm:h-[320px]">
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
              {...({ colorScheme: 'DARK' } as Record<string, unknown>)}
            >
              <CheckoutPanHelper lat={storeOrigin.lat} lng={storeOrigin.lng} panKey={recenterKey} />
              <AdvancedMarker
                position={{ lat: storeOrigin.lat, lng: storeOrigin.lng }}
                title="CIRCUIT ENTHUSIAST COMPUTER STORE"
              >
                <div className="px-2.5 py-1 rounded-md bg-[#090B0F] border border-[#00B14F] text-[11px] font-bold text-white shadow-xl flex items-center gap-1 whitespace-nowrap">
                  <Store className="w-2.5 h-2.5 text-[#00B14F] shrink-0" />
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
