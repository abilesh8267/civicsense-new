import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiLoadingStatus,
  APILoadingStatus,
  type MapMouseEvent,
} from '@vis.gl/react-google-maps';
import { Crosshair, Loader2, MapPin, Search, AlertCircle, CheckCircle2 } from 'lucide-react';
import {
  reverseGeocodeCoords,
  searchGeocodeAddress,
  type GeocodeSearchSuggestion,
} from '../lib/apiClient.ts';
import type { ComplaintLocation, LocationSource } from '../types/civic.ts';

interface LocationSelectorProps {
  value: ComplaintLocation;
  onChange: (loc: ComplaintLocation) => void;
  hasMapsKey: boolean;
}

const DEFAULT_CENTER = { lat: 13.0827, lng: 80.2707 }; // Initial viewport center only; never saved unless user picks or GPS resolves

export const LocationSelector: React.FC<LocationSelectorProps> = ({ value, onChange, hasMapsKey }) => {
  const apiStatus = useApiLoadingStatus();
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState<GeocodeSearchSuggestion[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false);
  const [locationNotice, setLocationNotice] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );

  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number }>(
    typeof value.lat === 'number' && typeof value.lng === 'number'
      ? { lat: value.lat, lng: value.lng }
      : DEFAULT_CENTER
  );
  const [mapZoom, setMapZoom] = useState<number>(typeof value.lat === 'number' ? 16 : 12);

  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const composeAddress = (parts: {
    street?: string;
    area?: string;
    locality?: string;
    landmark?: string;
    fallback?: string;
  }) => {
    const joined = [parts.street, parts.area, parts.locality, parts.landmark ? `Near ${parts.landmark}` : '']
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(', ');
    return joined || parts.fallback || '';
  };

  const applyCoordinates = useCallback(
    async (lat: number, lng: number, source: LocationSource) => {
      const cleanLat = Number(lat.toFixed(6));
      const cleanLng = Number(lng.toFixed(6));
      setMapCenter({ lat: cleanLat, lng: cleanLng });
      setMapZoom(16);

      // Immediately persist the real chosen coordinates without waiting for reverse geocode
      onChange({
        ...valueRef.current,
        lat: cleanLat,
        lng: cleanLng,
        source,
        address: valueRef.current.address || `Pinned coordinates (${cleanLat}, ${cleanLng})`,
      });

      setIsReverseGeocoding(true);
      const geoRes = await reverseGeocodeCoords(cleanLat, cleanLng);
      setIsReverseGeocoding(false);

      if (geoRes.ok && geoRes.data) {
        onChange({
          ...valueRef.current,
          lat: cleanLat,
          lng: cleanLng,
          source,
          placeId: geoRes.data.placeId || undefined,
          street: geoRes.data.street || valueRef.current.street,
          area: geoRes.data.area || valueRef.current.area,
          locality: geoRes.data.locality || valueRef.current.locality,
          address: geoRes.data.formattedAddress,
        });
        setLocationNotice({
          type: 'success',
          text: `Location detected (${cleanLat}, ${cleanLng}). You can refine any address field below.`,
        });
      } else {
        setLocationNotice({
          type: 'info',
          text: `Coordinates captured (${cleanLat}, ${cleanLng}), but street address lookup was unavailable. Please enter area/street manually below.`,
        });
      }
    },
    [onChange]
  );

  const handleUseCurrentLocation = () => {
    if (!('geolocation' in navigator)) {
      setLocationNotice({
        type: 'error',
        text: 'Browser geolocation is not supported on this device. Please search or enter your address manually.',
      });
      return;
    }

    setIsLocatingGps(true);
    setLocationNotice(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocatingGps(false);
        void applyCoordinates(pos.coords.latitude, pos.coords.longitude, 'gps');
      },
      (err) => {
        setIsLocatingGps(false);
        if (err.code === err.PERMISSION_DENIED) {
          setLocationNotice({
            type: 'error',
            text: 'GPS location permission was denied. You can still pin a point on the map, search an address, or enter your location manually below.',
          });
        } else {
          setLocationNotice({
            type: 'error',
            text: 'Unable to acquire GPS signal right now. Please select a point on the map or enter your address manually.',
          });
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 3) {
      setLocationNotice({ type: 'info', text: 'Enter at least 3 characters to search for an address or area.' });
      return;
    }
    setIsSearching(true);
    setLocationNotice(null);
    const res = await searchGeocodeAddress(q);
    setIsSearching(false);

    if (!res.ok || !res.data || res.data.length === 0) {
      setSuggestions([]);
      setLocationNotice({
        type: 'info',
        text: res.error || 'No matching places found. Enter your address manually in the fields below.',
      });
      return;
    }
    setSuggestions(res.data);
  };

  const handlePickSuggestion = (item: GeocodeSearchSuggestion) => {
    setSuggestions([]);
    setSearchQuery(item.formattedAddress);
    setMapCenter({ lat: item.lat, lng: item.lng });
    setMapZoom(16);
    onChange({
      address: item.formattedAddress,
      area: item.area || '',
      street: item.street || '',
      locality: item.locality || '',
      landmark: value.landmark || '',
      lat: Number(item.lat.toFixed(6)),
      lng: Number(item.lng.toFixed(6)),
      placeId: item.placeId || undefined,
      source: 'search',
    });
    setLocationNotice({
      type: 'success',
      text: 'Address selected from search. Drag the map pin or edit the fields below to fine-tune.',
    });
  };

  const handleMapClick = (ev: MapMouseEvent) => {
    const latLng = ev.detail?.latLng;
    if (!latLng) return;
    void applyCoordinates(latLng.lat, latLng.lng, 'map');
  };

  const updateManualField = (field: 'area' | 'street' | 'locality' | 'landmark' | 'address', val: string) => {
    const next = {
      ...value,
      [field]: val,
      source: value.lat !== undefined ? value.source : ('manual' as LocationSource),
    };
    if (field !== 'address') {
      const autoComposed = composeAddress({
        street: field === 'street' ? val : next.street,
        area: field === 'area' ? val : next.area,
        locality: field === 'locality' ? val : next.locality,
        landmark: field === 'landmark' ? val : next.landmark,
      });
      if (autoComposed) {
        next.address = autoComposed;
      }
    }
    onChange(next);
  };

  const mapsReady =
    hasMapsKey && apiStatus !== APILoadingStatus.FAILED && apiStatus !== APILoadingStatus.AUTH_FAILURE;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <label className="block text-sm font-semibold text-slate-900">Incident Location</label>
          <p className="text-xs text-slate-500 mt-0.5">
            Use GPS, search any street or neighborhood, tap the map, or enter your address manually.
          </p>
        </div>
        <button
          type="button"
          onClick={handleUseCurrentLocation}
          disabled={isLocatingGps}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-violet-50 border border-violet-200 text-violet-800 text-sm font-medium hover:bg-violet-100 disabled:opacity-60 transition-colors cursor-pointer shrink-0"
        >
          {isLocatingGps ? <Loader2 className="w-4 h-4 animate-spin" /> : <Crosshair className="w-4 h-4" />}
          <span>{isLocatingGps ? 'Detecting GPS...' : 'Use My Current Location'}</span>
        </button>
      </div>

      {/* Location Search Box */}
      <div className="relative">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearch();
                }
              }}
              placeholder="Search any street, neighborhood, landmark, or city..."
              className="w-full min-h-[44px] pl-10 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
            />
          </div>
          <button
            type="button"
            onClick={() => void handleSearch()}
            disabled={isSearching}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer shrink-0"
          >
            {isSearching ? 'Searching...' : 'Find'}
          </button>
        </div>

        {suggestions.length > 0 && (
          <ul className="mt-1.5 border border-slate-200 rounded-xl bg-white shadow-sm divide-y divide-slate-100 overflow-hidden z-20 relative">
            {suggestions.map((s, idx) => (
              <li key={`${s.placeId}-${idx}`}>
                <button
                  type="button"
                  onClick={() => handlePickSuggestion(s)}
                  className="w-full text-left px-3.5 py-3 text-sm text-slate-700 hover:bg-violet-50 flex items-start gap-2.5 cursor-pointer"
                >
                  <MapPin className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
                  <span className="leading-snug">{s.formattedAddress}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Feedback Banner */}
      {locationNotice && (
        <div
          className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs leading-relaxed ${
            locationNotice.type === 'error'
              ? 'bg-orange-50 border-orange-200 text-orange-900'
              : locationNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-slate-50 border-slate-200 text-slate-700'
          }`}
        >
          {locationNotice.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
          ) : locationNotice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <MapPin className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
          )}
          <span>{locationNotice.text}</span>
        </div>
      )}

      {/* Interactive Map Picker */}
      {mapsReady ? (
        <div className="rounded-2xl overflow-hidden border border-slate-200 bg-slate-100">
          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>Tap anywhere on the map or drag the marker to pinpoint the exact spot.</span>
            {typeof value.lat === 'number' && typeof value.lng === 'number' ? (
              <span className="font-mono tabular-nums text-violet-800 font-medium">
                {value.lat.toFixed(5)}, {value.lng.toFixed(5)}
                {isReverseGeocoding ? ' · Resolving address...' : ''}
              </span>
            ) : (
              <span className="text-slate-500">No map pin selected yet</span>
            )}
          </div>
          <div className="w-full h-64 sm:h-72 relative">
            <GoogleMap
              mapId="DEMO_MAP_ID"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              center={mapCenter}
              zoom={mapZoom}
              onCameraChanged={(ev) => {
                setMapCenter(ev.detail.center);
                setMapZoom(ev.detail.zoom);
              }}
              onClick={handleMapClick}
              gestureHandling="greedy"
              disableDefaultUI={false}
              streetViewControl={false}
              mapTypeControl={false}
              style={{ width: '100%', height: '100%' }}
            >
              {typeof value.lat === 'number' && typeof value.lng === 'number' && (
                <AdvancedMarker
                  position={{ lat: value.lat, lng: value.lng }}
                  draggable={true}
                  onDragEnd={(ev) => {
                    const pos = ev.latLng;
                    if (pos) {
                      void applyCoordinates(pos.lat(), pos.lng(), 'map');
                    }
                  }}
                  title="Selected incident location"
                >
                  <Pin background="#6d28d9" borderColor="#4c1d95" glyphColor="#ffffff" />
                </AdvancedMarker>
              )}
            </GoogleMap>
          </div>
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
          Interactive map tiles are currently unavailable. Use GPS detection, address search, or enter your location
          manually below—manual submissions are fully supported.
        </div>
      )}

      {/* Structured Manual Address Fields (Always Editable, Zero Artificial Restriction) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <div>
          <label htmlFor="loc-area" className="block text-xs font-medium text-slate-700 mb-1">
            Area / Neighborhood *
          </label>
          <input
            id="loc-area"
            type="text"
            value={value.area || ''}
            onChange={(e) => updateManualField('area', e.target.value)}
            placeholder="e.g. Indiranagar, Adyar, Midtown..."
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
          />
        </div>
        <div>
          <label htmlFor="loc-street" className="block text-xs font-medium text-slate-700 mb-1">
            Street / Road
          </label>
          <input
            id="loc-street"
            type="text"
            value={value.street || ''}
            onChange={(e) => updateManualField('street', e.target.value)}
            placeholder="Street name or junction"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
          />
        </div>
        <div>
          <label htmlFor="loc-locality" className="block text-xs font-medium text-slate-700 mb-1">
            City / Locality
          </label>
          <input
            id="loc-locality"
            type="text"
            value={value.locality || ''}
            onChange={(e) => updateManualField('locality', e.target.value)}
            placeholder="City or municipality"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
          />
        </div>
        <div>
          <label htmlFor="loc-landmark" className="block text-xs font-medium text-slate-700 mb-1">
            Landmark <span className="text-slate-400 font-normal">(Optional)</span>
          </label>
          <input
            id="loc-landmark"
            type="text"
            value={value.landmark || ''}
            onChange={(e) => updateManualField('landmark', e.target.value)}
            placeholder="Opposite metro station, near school..."
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
          />
        </div>
      </div>

      <div>
        <label htmlFor="loc-full" className="block text-xs font-medium text-slate-700 mb-1">
          Full Location Address *
        </label>
        <input
          id="loc-full"
          type="text"
          value={value.address}
          onChange={(e) => updateManualField('address', e.target.value)}
          placeholder="Complete address where the issue is located"
          className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-600/20 focus:border-violet-600"
        />
      </div>
    </div>
  );
};
