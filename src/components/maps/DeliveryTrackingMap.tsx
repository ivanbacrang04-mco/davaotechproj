import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  Bike,
  Clock,
  Crosshair,
  ExternalLink,
  LocateFixed,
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

function MapsKeyMissingFallback({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="rounded-xl border border-amber-500/30 bg-[#0B0E14] p-5 text-center space-y-1.5">
      <MapPin className="w-5 h-5 text-amber-400 mx-auto" />
      <p className="text-sm font-semibold text-white">{title}</p>
      <p className="text-xs text-slate-400">{subtitle}</p>
    </div>
  );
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

    // Throttle route recalculations so live rider GPS ticks only re-fetch Routes API when shifted > 300m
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

    inFlightRef.current = true;
    routesLib.Route.computeRoutes({
      origin: { lat: originLat, lng: originLng },
      destination: { lat: destLat, lng: destLng },
      travelMode: 'DRIVING',
      fields: ['path', 'viewport', 'distanceMeters', 'durationMillis'],
    })
      .then((res) => {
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
        // Latch failed key to avoid auto-retry loops on quota/403/400 errors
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
  locating,
  onUseCurrentLocation,
  matchedLabel,
}: {
  lat: number | null;
  lng: number | null;
  onPickLocation: (coords: { lat: number; lng: number }, shouldReverseGeocode?: boolean) => void;
  locating: boolean;
  onUseCurrentLocation: () => void;
  matchedLabel?: string;
}) {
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
            Delivery Pin on Google Maps
          </p>
          <p className="text-[11px] text-slate-400 truncate">
            {hasPinnedCustomer
              ? `Pinned: ${(lat as number).toFixed(5)}, ${(lng as number).toFixed(5)}${matchedLabel ? ` · ${matchedLabel}` : ''}`
              : 'Tap "Use Current Location" or tap anywhere on the map to pin your drop-off.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onUseCurrentLocation}
          disabled={locating}
          className="px-3 py-2 rounded-lg bg-[#00B14F] text-white text-xs font-semibold hover:bg-[#009A44] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 shrink-0"
        >
          <LocateFixed className={`w-3 h-3 ${locating ? 'animate-spin' : ''}`} />
          {locating ? 'Locating GPS...' : 'Use Current Location'}
        </button>
      </div>

      {!GOOGLE_MAPS_API_KEY ? (
        <div className="p-4">
          <MapsKeyMissingFallback
            title="Google Maps Preview Unavailable"
            subtitle="You can still use GPS or enter your address above."
          />
        </div>
      ) : (
        <div className="w-full h-[250px] sm:h-[290px] relative">
          <APIProvider
            apiKey={GOOGLE_MAPS_API_KEY}
            libraries={['marker', 'routes']}
            language="en"
            region="PH"
          >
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

      {/* Interactive Google Map Canvas */}
      {!GOOGLE_MAPS_API_KEY ? (
        <div className="p-6">
          <MapsKeyMissingFallback
            title="Google Maps Tracking Unavailable"
            subtitle="Google Maps key is required to display live route tracking."
          />
        </div>
      ) : (
        <div className="relative w-full h-[330px] sm:h-[400px]">
          <APIProvider
            apiKey={GOOGLE_MAPS_API_KEY}
            libraries={['marker', 'routes']}
            language="en"
            region="PH"
          >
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
                    <p>Dispatch Origin · Davao City</p>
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
