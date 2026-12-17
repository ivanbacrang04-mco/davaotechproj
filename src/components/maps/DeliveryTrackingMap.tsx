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

  const googleEmbedPinUrl = `https://maps.google.com/maps?q=${center.lat},${center.lng}&ll=${center.lat},${center.lng}&z=${
    hasPinnedCustomer ? 16 : 14
  }&hl=en&output=embed`;

  return (
    <div className="rounded-xl border border-white/12 bg-[#0B0E14] overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#101520]">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold text-white inline-flex items-center gap-1.5">
              <MapPin className="w-2.5 h-2.5 text-[#00B14F] shrink-0" />
              Google Maps Delivery Pin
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
              : 'Type your delivery address above to auto-pin & detect landmark, or tap on the map.'}
          </p>
        </div>
      </div>

      {useFallbackMap ? (
        <div className="relative w-full h-[230px] sm:h-[270px] bg-[#0B0E14]">
          <iframe
            key={googleEmbedPinUrl}
            title="Google Maps Delivery Location"
            src={googleEmbedPinUrl}
            className="w-full h-full border-0"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto sm:max-w-md bg-[#090B0F]/92 border border-[#00B14F]/40 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-100 backdrop-blur-xs shadow-lg space-y-0.5">
            {landmarkLabel ? (
              <p className="font-semibold text-[#4ADE80] inline-flex items-center gap-1.5">
                <Landmark className="w-2.5 h-2.5 shrink-0" />
                Auto-Detected Landmark: {landmarkLabel}
              </p>
            ) : null}
            <p className="text-slate-300">
              {hasPinnedCustomer
                ? `Pinned GPS: ${(lat as number).toFixed(5)}, ${(lng as number).toFixed(5)}`
                : 'Fill up address above or tap "Use Current Location" to pin your drop-off.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="w-full h-[230px] sm:h-[270px] relative">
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
              {...({ colorScheme: 'DARK' } as Record<string, unknown>)}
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
                <div className="px-2 py-0.5 rounded-md bg-[#090B0F] border border-[#0088FF] text-[11px] font-semibold text-white shadow-lg flex items-center gap-1 whitespace-nowrap">
                  <Store className="w-2.5 h-2.5 text-[#0088FF] shrink-0" />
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
                    <div className="px-2 py-0.5 rounded bg-[#00B14F] text-white text-[11px] font-bold shadow-md mb-1 whitespace-nowrap">
                      Drop-off Pin
                    </div>
                    <div className="w-3 h-3 rounded-full bg-[#00B14F] border-2 border-white shadow-lg" />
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

  // When Google Maps Embed fallback is active, still resolve accurate road distance/ETA & simulation waypoints via /api/maps/route
  useEffect(() => {
    if (!useFallbackMap) return;
    if (straightKm < 0.03) return;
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
  const googleMapsEmbedDirectionsUrl = `https://maps.google.com/maps?saddr=${routeOrigin.lat},${routeOrigin.lng}&daddr=${customerCoords.lat},${customerCoords.lng}&hl=en&z=14&output=embed&_r=${recenterKey}`;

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
                {riderCoords ? 'Live GPS' : 'Google Maps Route'}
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
            title="Recenter Google Map"
            aria-label="Recenter Google Map"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-[#090B0F] text-xs font-medium text-slate-200 hover:text-white hover:border-[#00B14F] whitespace-nowrap"
          >
            <Crosshair className="w-3 h-3 text-[#00B14F] shrink-0" />
            <span>Recenter</span>
          </button>
        </div>
      </div>

      {/* Pure Google Maps Canvas (Full interactive JS SDK when API key configured, otherwise Google Maps Embed Directions) */}
      {useFallbackMap ? (
        <div className="relative w-full h-[340px] sm:h-[410px] bg-[#0B0E14]">
          <iframe
            key={googleMapsEmbedDirectionsUrl}
            title={`Google Maps Tracking Route for ${orderNumber}`}
            src={googleMapsEmbedDirectionsUrl}
            className="w-full h-full border-0"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />

          {/* Grab-Style Floating Rider & Route HUD */}
          <div className="pointer-events-none absolute top-3 left-3 right-3 sm:right-auto sm:max-w-sm bg-[#090B0F]/92 border border-[#00B14F]/45 rounded-xl p-3 backdrop-blur-md shadow-2xl space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#4ADE80] inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#00B14F] animate-pulse" />
                Grab-Style Google Maps Tracking
              </span>
              <span className="font-mono text-[11px] text-white font-semibold">{displayEta}</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-200">
              <span className="w-2 h-2 rounded-full bg-[#0088FF] shrink-0" />
              <span className="truncate">{storeOrigin.name}</span>
              <span className="text-[#00B14F] font-bold">→</span>
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
              <span className="truncate">{customerAddress}</span>
            </div>
          </div>
        </div>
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
                onClick={() => setSelectedPopup('customer')}
                title={`Customer: ${customerName}`}
              >
                <div className="flex flex-col items-center cursor-pointer">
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
                  onClick={() => setSelectedPopup('rider')}
                  title={riderName || 'Delivery Rider'}
                  zIndex={20}
                >
                  <div className="relative flex flex-col items-center cursor-pointer">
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
                ? 'Tap anywhere on Google Maps to adjust Customer Drop-off pin.'
                : 'Tap anywhere on Google Maps to update Staff/Rider live pin, or use Live GPS / Route Simulation.'}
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

  const googleMapsPlaceEmbedUrl = `https://maps.google.com/maps?q=Circuit+Enthusiast+Computer+Store@${storeOrigin.lat},${storeOrigin.lng}&ll=${storeOrigin.lat},${storeOrigin.lng}&z=17&hl=en&output=embed&_r=${recenterKey}`;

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
        <div className="relative w-full h-[260px] sm:h-[320px] bg-[#0B0E14]">
          <iframe
            key={googleMapsPlaceEmbedUrl}
            title="CIRCUIT ENTHUSIAST COMPUTER STORE Google Maps Location"
            src={googleMapsPlaceEmbedUrl}
            className="w-full h-full border-0"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
          <div className="pointer-events-none absolute bottom-3 left-3 bg-[#090B0F]/92 border border-[#00B14F]/45 rounded-lg px-2.5 py-1 text-[11px] text-white backdrop-blur-xs shadow-lg flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-[#00B14F] animate-pulse shrink-0" />
            <span>
              <strong>CIRCUIT ENTHUSIAST STORE</strong> · D. Suazo St., Poblacion District, Davao City
            </span>
          </div>
        </div>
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
