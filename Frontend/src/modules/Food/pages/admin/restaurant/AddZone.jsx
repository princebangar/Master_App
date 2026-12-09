import { useState, useEffect, useRef, useCallback } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { MapPin, ArrowLeft, Save, X, Shapes, Search, Hexagon, Circle, Info, AlertCircle, Loader2, CheckCircle2, MousePointerClick } from "lucide-react"
import { adminAPI } from "@food/api"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"
import { currentAdminBase } from "@food/components/admin/AdminSidebar"

/*
 * These screens serve the food, quick-commerce and medical panels. A hardcoded
 * /admin/food path sent the medical panel's Add/Edit/View into FOOD zone setup,
 * so a "medical" zone was drawn and saved as a food zone, and every save landed
 * back in food. The base follows the panel the admin is in.
 */
const zoneSetupBase = () => `${currentAdminBase(window.location.pathname)}/zone-setup`

const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

const MIN_POINTS = 3;


const waitFor = async (predicate, timeoutMs = 8000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return predicate();
};


export default function AddZone() {
  const navigate = useNavigate()
  const { id } = useParams()
  const isEditMode = !!id && !window.location.pathname.includes('/view/')
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const mapClickListenerRef = useRef(null)
  const drawPointsRef = useRef([])
  const isDrawingRef = useRef(false)
  const polygonRef = useRef(null)
  const circleRef = useRef(null)
  const circleListenersRef = useRef([])
  const markersRef = useRef([])
  const pathMarkersRef = useRef([])
  
  const [googleMapsApiKey, setGoogleMapsApiKey] = useState("")
  const [mapLoading, setMapLoading] = useState(true)
  const [loading, setLoading] = useState(false)
  const [formError, setFormError] = useState("")

  // Form state
  const [formData, setFormData] = useState({
    country: "India",
    zoneName: "",
    unit: "kilometer",
  })
  
  const [coordinates, setCoordinates] = useState([])
  const [boundaryMode, setBoundaryMode] = useState("polygon")
  const boundaryModeRef = useRef("polygon")
  useEffect(() => { boundaryModeRef.current = boundaryMode; }, [boundaryMode])
  const [circleCenter, setCircleCenter] = useState(null)
  const [circleRadiusMeters, setCircleRadiusMeters] = useState("")
  const [isDrawing, setIsDrawing] = useState(false)
  const [locationSearch, setLocationSearch] = useState("")
  const [existingZones, setExistingZones] = useState([])
  const autocompleteInputRef = useRef(null)
  const autocompleteRef = useRef(null)
  const autocompleteServiceRef = useRef(null)
  const placesServiceRef = useRef(null)
  const suggestionsDebounceRef = useRef(null)
  const existingZonesPolygonsRef = useRef([])
  const mapsScriptLoadedRef = useRef(false)
  const [searchSuggestions, setSearchSuggestions] = useState([])
  const [showSuggestions, setShowSuggestions] = useState(false)

  useEffect(() => {
    fetchExistingZones()
    loadGoogleMaps()
    if (isEditMode && id) {
      fetchZone()
    }
  }, [id, isEditMode])

  useEffect(() => {
    return () => {
      if (suggestionsDebounceRef.current) {
        clearTimeout(suggestionsDebounceRef.current)
        suggestionsDebounceRef.current = null
      }
    }
  }, [])

  // Center map on India when country is selected
  useEffect(() => {
    if (formData.country === "India" && mapInstanceRef.current) {
      const indiaCenter = { lat: 20.5937, lng: 78.9629 }
      mapInstanceRef.current.setCenter(indiaCenter)
      mapInstanceRef.current.setZoom(5)
    }
  }, [formData.country])
  const ensurePlacesSdkLoaded = useCallback(async () => {
    if (window.google?.maps?.places?.Autocomplete) {
      mapsScriptLoadedRef.current = true
      return true
    }

    const apiKey = await getGoogleMapsApiKey()
    if (!apiKey) return false

    window.gm_authFailure = () => {}

    const scripts = Array.from(document.getElementsByTagName("script"))
    const mapsScript = scripts.find((s) => s.src?.includes("maps.googleapis.com/maps/api/js"))

    if (mapsScript && !mapsScript.src.includes("libraries=places")) {
      mapsScript.remove()
    } else if (mapsScript && mapsScript.src.includes("libraries=places")) {
      for (let i = 0; i < 60; i++) {
        if (window.google?.maps?.places?.Autocomplete) return true
        await new Promise((r) => setTimeout(r, 100))
      }
    }

    return new Promise((resolve) => {
      const oldScript = document.getElementById("google-maps-sdk")
      if (oldScript) oldScript.remove()

      const script = document.createElement("script")
      script.id = "google-maps-sdk"
      script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places,geometry&v=weekly`
      script.async = true
      script.defer = true
      script.onload = () => {
        setTimeout(() => {
          const ok = !!window.google?.maps?.places?.Autocomplete
          mapsScriptLoadedRef.current = ok
          resolve(ok)
        }, 250)
      }
      script.onerror = () => resolve(false)
      document.head.appendChild(script)
    })
  }, [])

  // Initialize Places Autocomplete when map is loaded
  useEffect(() => {
    let cancelled = false

    const initAutocomplete = async () => {
      if (mapLoading || !mapInstanceRef.current || !autocompleteInputRef.current || autocompleteRef.current) return

      const loaded = await ensurePlacesSdkLoaded()
      if (!loaded || cancelled || !window.google?.maps?.places?.Autocomplete || !autocompleteInputRef.current) return

      const autocomplete = new window.google.maps.places.Autocomplete(autocompleteInputRef.current, {
        types: ["geocode", "establishment"],
        componentRestrictions: { country: "in" }
      })

      if (window.google?.maps?.places?.AutocompleteService) {
        autocompleteServiceRef.current = new window.google.maps.places.AutocompleteService()
      }
      if (window.google?.maps?.places?.PlacesService) {
        const host = mapInstanceRef.current || document.createElement("div")
        placesServiceRef.current = new window.google.maps.places.PlacesService(host)
      }

      autocomplete.addListener("place_changed", () => {
        const place = autocomplete.getPlace()
        if (place.geometry && place.geometry.location && mapInstanceRef.current) {
          const location = place.geometry.location
          mapInstanceRef.current.setCenter(location)
          mapInstanceRef.current.setZoom(15)
          setLocationSearch(place.formatted_address || place.name || "")
          setShowSuggestions(false)
          setSearchSuggestions([])
        }
      })

      autocompleteRef.current = autocomplete

      const pacContainerFix = () => {
        const applyFix = () => {
          const containers = document.querySelectorAll(".pac-container")
          containers.forEach((container) => {
            container.style.zIndex = "999999"
            container.style.pointerEvents = "auto"
            container.style.visibility = "visible"
            container.style.display = "block"
          })
        }
        applyFix()
        setTimeout(applyFix, 120)
        setTimeout(applyFix, 300)
      }

      autocompleteInputRef.current.addEventListener("focus", pacContainerFix)
      autocompleteInputRef.current.addEventListener("input", pacContainerFix)
    }

    initAutocomplete()
    return () => {
      cancelled = true
    }
  }, [mapLoading, ensurePlacesSdkLoaded])

  const fetchSearchSuggestions = useCallback((query) => {
    const q = String(query || "").trim()
    if (!q || !autocompleteServiceRef.current || !window.google?.maps?.places?.PlacesServiceStatus) {
      setSearchSuggestions([])
      return
    }
    autocompleteServiceRef.current.getPlacePredictions(
      {
        input: q,
        componentRestrictions: { country: "in" },
        types: ["geocode"]
      },
      (predictions = [], status) => {
        const ok = status === window.google.maps.places.PlacesServiceStatus.OK
        setSearchSuggestions(ok ? predictions.slice(0, 6) : [])
      }
    )
  }, [])

  const handleLocationSearchChange = (value) => {
    setLocationSearch(value)
    setShowSuggestions(true)
    if (suggestionsDebounceRef.current) {
      clearTimeout(suggestionsDebounceRef.current)
      suggestionsDebounceRef.current = null
    }
    suggestionsDebounceRef.current = setTimeout(() => {
      fetchSearchSuggestions(value)
    }, 180)
  }

  const handleSuggestionSelect = (suggestion) => {
    if (!suggestion?.place_id || !placesServiceRef.current) return
    placesServiceRef.current.getDetails(
      {
        placeId: suggestion.place_id,
        fields: ["geometry", "formatted_address", "name"]
      },
      (place, status) => {
        if (
          status === window.google?.maps?.places?.PlacesServiceStatus?.OK &&
          place?.geometry?.location &&
          mapInstanceRef.current
        ) {
          const location = place.geometry.location
          mapInstanceRef.current.setCenter(location)
          mapInstanceRef.current.setZoom(15)
          setLocationSearch(place.formatted_address || place.name || "")
          setShowSuggestions(false)
          setSearchSuggestions([])
        }
      }
    )
  }

  const initialDrawDoneRef = useRef(false);

  // Draw existing polygon when in edit mode and coordinates are loaded
  useEffect(() => {
    if (isEditMode && coordinates.length >= 3 && mapInstanceRef.current && window.google && !mapLoading && !initialDrawDoneRef.current) {
      initialDrawDoneRef.current = true;
      debugLog("Drawing existing polygon in edit mode, coordinates:", coordinates.length)
      setTimeout(() => {
        if (mapInstanceRef.current && window.google) {
          // Ensure drawing mode is off when editing existing polygon
          isDrawingRef.current = false
          setIsDrawing(false)
          mapInstanceRef.current.setOptions({ draggableCursor: null })
          existingZonesPolygonsRef.current.forEach(p => p?.setOptions?.({ clickable: true }))
          debugLog("Drawing mode disabled, polygon is editable")
          drawExistingPolygon(window.google, mapInstanceRef.current, coordinates)
        }
      }, 500)
    }
  }, [isEditMode, coordinates.length, mapLoading])


  const fetchExistingZones = async () => {
    try {
      const response = await adminAPI.getZones({ limit: 1000 })
      if (response.data?.success && response.data.data?.zones) {
        // Filter out the current zone if in edit mode
        const zones = isEditMode && id 
          ? response.data.data.zones.filter(zone => zone._id !== id)
          : response.data.data.zones
        setExistingZones(zones)
      }
    } catch (error) {
      debugError("Error fetching existing zones:", error)
      setExistingZones([])
    }
  }

  const fetchZone = async () => {
    try {
      setLoading(true)
      const response = await adminAPI.getZoneById(id)
      if (response.data?.success && response.data.data?.zone) {
        const zoneData = response.data.data.zone
        setFormData({
          country: zoneData.country || "India",
          zoneName: zoneData.name || zoneData.zoneName || "",
          unit: zoneData.unit || "kilometer",
        })
        
        const nextBoundaryMode = zoneData.boundary_mode === 'circle' ? 'circle' : 'polygon';
        setBoundaryMode(nextBoundaryMode);
        
        if (nextBoundaryMode === 'polygon' && zoneData.coordinates && zoneData.coordinates.length > 0) {
          setCoordinates(zoneData.coordinates)
        }
        
        if (nextBoundaryMode === 'circle' && zoneData.circle_center) {
          setCircleCenter(zoneData.circle_center);
          setCircleRadiusMeters(zoneData.circle_radius_meters ? String(zoneData.circle_radius_meters) : "1000");
        }
      }
    } catch (error) {
      debugError("Error fetching zone:", error)
      alert("Failed to load zone")
      navigate(`${zoneSetupBase()}`)
    } finally {
      setLoading(false)
    }
  }

  const loadGoogleMaps = async () => {
    try {
      const apiKey = await getGoogleMapsApiKey()
      setGoogleMapsApiKey(apiKey || "loaded")
      if (!apiKey) { setMapLoading(false); return; }

      const existingScript = Array.from(document.getElementsByTagName("script"))
        .find(s => s.src?.includes("maps.googleapis.com/maps/api/js"));

      if (!window.google?.maps && !existingScript) {
        await new Promise((resolve) => {
          const script = document.createElement("script");
          script.id = "google-maps-sdk";
          script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places,geometry&v=weekly`;
          script.async = true; script.defer = true;
          script.onload = () => resolve(true);
          script.onerror = () => resolve(false);
          document.head.appendChild(script);
        });
      }

      const ready = await waitFor(() => !!window.google?.maps);
      if (!ready) { setMapLoading(false); return; }
      initializeMap(window.google);
    } catch (error) {
      debugError("Error loading Google Maps:", error)
      setMapLoading(false)
    }
  }

  const renderVertexMarkers = (google, map, latLngs) => {
    pathMarkersRef.current?.forEach(m => m.setMap(null));
    pathMarkersRef.current = latLngs.map((latLng, i) => {
      const marker = new google.maps.Marker({
        position: latLng,
        map,
        draggable: true,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 8, fillColor: "#9333ea",
                fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 },
        zIndex: 1000,
        title: `Point ${i + 1}`,
      });

      google.maps.event.addListener(marker, 'drag', () => {
        drawPointsRef.current[i] = marker.getPosition();
        const ordered = drawPointsRef.current.length >= 3
          ? orderPointsRadially(drawPointsRef.current)
          : drawPointsRef.current.map(p => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng }));
        if (polygonRef.current) {
          polygonRef.current.setPaths(ordered);
        }
      });

      google.maps.event.addListener(marker, 'dragend', () => {
        drawPointsRef.current[i] = marker.getPosition();
        if (drawPointsRef.current.length >= 3) {
          const sortedCoords = orderPointsRadially(drawPointsRef.current);
          drawPointsRef.current = sortedCoords.map(c => new google.maps.LatLng(c.lat, c.lng));
        }

        const ordered = drawPointsRef.current.map(p => ({
          lat: typeof p.lat === 'function' ? p.lat() : p.lat,
          lng: typeof p.lng === 'function' ? p.lng() : p.lng
        }));

        setCoordinates(ordered.map(p => ({
          latitude: parseFloat(p.lat.toFixed(6)),
          longitude: parseFloat(p.lng.toFixed(6)),
        })));

        // Re-render markers to match the new sorted order and indices
        renderVertexMarkers(google, map, drawPointsRef.current);
      });

      return marker;
    });
  };

  const renderDrawingPolygon = (google, map) => {
    const points = drawPointsRef.current;
    if (polygonRef.current) { polygonRef.current.setMap(null); polygonRef.current = null; }

    const ordered = points.length >= 3 
      ? orderPointsRadially(points) 
      : points.map(p => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng }));

    if (ordered.length >= 2) {
      polygonRef.current = new google.maps.Polygon({
        paths: ordered, fillColor: "#9333ea", fillOpacity: 0.35,
        strokeColor: "#9333ea", strokeWeight: 2,
        clickable: false, editable: false, zIndex: 1,
      });
      polygonRef.current.setMap(map);
    }

    renderVertexMarkers(google, map, points);
    setCoordinates(ordered.map(p => ({
      latitude: parseFloat(p.lat.toFixed(6)),
      longitude: parseFloat(p.lng.toFixed(6)),
    })));
  };

  const orderPointsRadially = (pts) => {
    const points = pts
      .map(p => ({
        lat: typeof p.lat === 'function' ? p.lat() : p.lat,
        lng: typeof p.lng === 'function' ? p.lng() : p.lng,
      }))
      .filter(p => typeof p.lat === 'number' && typeof p.lng === 'number');

    if (points.length < 3) return points;

    const cx = points.reduce((s, p) => s + p.lng, 0) / points.length;
    const cy = points.reduce((s, p) => s + p.lat, 0) / points.length;

    return [...points].sort((a, b) =>
      Math.atan2(a.lat - cy, a.lng - cx) - Math.atan2(b.lat - cy, b.lng - cx)
    );
  };

  const initializeMap = (google) => {
    if (!mapRef.current) return

    // Initial location (India center)
    const initialLocation = { lat: 20.5937, lng: 78.9629 }

    // Create map
    const map = new google.maps.Map(mapRef.current, {
      center: initialLocation,
      zoom: 5,
      mapTypeControl: true,
      mapTypeControlOptions: {
        style: google.maps.MapTypeControlStyle.HORIZONTAL_BAR,
        position: google.maps.ControlPosition.TOP_RIGHT,
        mapTypeIds: [google.maps.MapTypeId.ROADMAP, google.maps.MapTypeId.SATELLITE]
      },
      zoomControl: true,
      streetViewControl: false,
      fullscreenControl: true,
      scrollwheel: true, // Enable mouse wheel zoom
      gestureHandling: 'greedy', // Allow zoom with mouse wheel and touch gestures
      disableDoubleClickZoom: false, // Allow double-click zoom
      clickableIcons: false, // POI labels must NOT capture clicks while drawing
    })

    mapInstanceRef.current = map

    if (mapClickListenerRef.current) {
      google.maps.event.removeListener(mapClickListenerRef.current)
    }

    mapClickListenerRef.current = google.maps.event.addListener(map, 'click', (event) => {
      if (!isDrawingRef.current) return;
      if (boundaryModeRef.current === 'circle') {
        const lat = event.latLng.lat();
        const lng = event.latLng.lng();
        setCircleCenter({ lat, lng });
        setCircleRadiusMeters("1000");
        setIsDrawing(false);
        isDrawingRef.current = false;
        map.setOptions({ draggableCursor: null });
        drawEditableCircle(google, map, { lat, lng }, 1000);
      } else {
        drawPointsRef.current.push(event.latLng);
        renderDrawingPolygon(google, map);
      }
    });

    setMapLoading(false)

    // Existing zones will be drawn by useEffect when data is ready

    // If in edit mode and coordinates are already loaded, draw the polygon/circle
    if (isEditMode) {
      setTimeout(() => {
        if (mapInstanceRef.current && window.google) {
          if (boundaryModeRef.current === 'polygon' && coordinates.length >= 3) {
            drawExistingPolygon(window.google, mapInstanceRef.current, coordinates)
          } else if (boundaryModeRef.current === 'circle' && circleCenter) {
            drawEditableCircle(window.google, mapInstanceRef.current, circleCenter, circleRadiusMeters)
          }
        }
      }, 500) // Small delay to ensure map is fully loaded
    }
  }

  // Draw existing zones on the map
  const drawExistingZonesOnMap = (google, map) => {
    if (!existingZones || existingZones.length === 0) return

    // Clear previous existing zone polygons
    existingZonesPolygonsRef.current.forEach(polygon => {
      if (polygon) polygon.setMap(null)
    })
    existingZonesPolygonsRef.current = []

    existingZones.forEach((zone, index) => {
      if (zone.boundary_mode === 'circle' && zone.circle_center) {
        const circle = new google.maps.Circle({
          center: { lat: Number(zone.circle_center.lat), lng: Number(zone.circle_center.lng) },
          radius: Number(zone.circle_radius_meters) || 1000,
          strokeColor: "#3b82f6",
          strokeOpacity: 0.6,
          strokeWeight: 2,
          fillColor: "#3b82f6",
          fillOpacity: 0.15,
          editable: false,
          draggable: false,
          clickable: true,
          zIndex: 0
        })
        circle.setMap(map)
        existingZonesPolygonsRef.current.push(circle)
        
        const infoWindow = new google.maps.InfoWindow({
          content: `
            <div style="padding: 8px;">
              <strong>${zone.name || zone.zoneName || 'Unnamed Zone'}</strong><br/>
              <small>Country: ${zone.country || 'N/A'}</small>
            </div>
          `
        })
        circle.addListener('click', (e) => {
          infoWindow.setPosition(e.latLng || circle.getCenter())
          infoWindow.open(map)
        })
        return;
      }

      if (!zone.coordinates || zone.coordinates.length < 3) return

      // Convert coordinates to LatLng array
      const path = zone.coordinates.map(coord => {
        const lat = typeof coord === 'object' ? (coord.latitude || coord.lat) : null
        const lng = typeof coord === 'object' ? (coord.longitude || coord.lng) : null
        if (lat === null || lng === null) return null
        return new google.maps.LatLng(lat, lng)
      }).filter(Boolean)

      if (path.length < 3) return

      // Create polygon for existing zone with different color (gray/blue)
      const polygon = new google.maps.Polygon({
        paths: path,
        strokeColor: "#3b82f6", // Blue color for existing zones
        strokeOpacity: 0.6,
        strokeWeight: 2,
        fillColor: "#3b82f6",
        fillOpacity: 0.15, // Lighter opacity so new zone stands out
        editable: false, // Not editable
        draggable: false,
        clickable: true,
        zIndex: 0 // Lower z-index so new zone appears on top
      })

      polygon.setMap(map)
      existingZonesPolygonsRef.current.push(polygon)

      // Add info window on click
      const infoWindow = new google.maps.InfoWindow({
        content: `
          <div style="padding: 8px;">
            <strong>${zone.name || zone.zoneName || 'Unnamed Zone'}</strong><br/>
            <small>Country: ${zone.country || 'N/A'}</small>
          </div>
        `
      })

      polygon.addListener('click', () => {
        infoWindow.setPosition(polygon.getPath().getAt(0))
        infoWindow.open(map)
      })
    })
  }

  // Redraw existing zones when zones data changes or map is ready
  useEffect(() => {
    if (!mapLoading && mapInstanceRef.current && existingZones.length > 0 && window.google) {
      drawExistingZonesOnMap(window.google, mapInstanceRef.current)
    }
  }, [existingZones, mapLoading])

  const drawEditablePolygon = (google, map, coords) => {
    const path = coords.map(c => {
      const lat = typeof c === 'object' ? (c.latitude || c.lat) : null
      const lng = typeof c === 'object' ? (c.longitude || c.lng) : null
      return new google.maps.LatLng(lat, lng)
    }).filter(Boolean)
    const polygon = new google.maps.Polygon({
      paths: path,
      strokeColor: "#9333ea",
      strokeOpacity: 0.8,
      strokeWeight: 3,
      fillColor: "#9333ea",
      fillOpacity: 0.35,
      editable: true,
      draggable: false,
      clickable: true,
      zIndex: 1000,
    });
    polygon.setMap(map);
    polygonRef.current = polygon;
    pathMarkersRef.current?.forEach(m => m.setMap(null));
    pathMarkersRef.current = []; // IMPORTANT: no circle markers — they block the drag handles

    let syncTimeout;
    const sync = () => {
      clearTimeout(syncTimeout);
      syncTimeout = setTimeout(() => {
        const p = polygon.getPath();
        const out = [];
        p.forEach(ll => out.push({ latitude: parseFloat(ll.lat().toFixed(6)), longitude: parseFloat(ll.lng().toFixed(6)) }));
        setCoordinates(out);
      }, 50);
    };
    const pp = polygon.getPath();
    google.maps.event.addListener(pp, 'set_at', sync);
    google.maps.event.addListener(pp, 'insert_at', sync);
    google.maps.event.addListener(pp, 'remove_at', sync);

    // Bind rightclick event to delete vertex
    google.maps.event.addListener(polygon, 'rightclick', (event) => {
      if (event.vertex !== undefined) {
        const p = polygon.getPath();
        if (p.getLength() > 3) {
          p.removeAt(event.vertex);
        } else {
          alert("A polygon must have at least 3 vertices.");
        }
      }
    });

    if (path.length > 0) {
      const bounds = new google.maps.LatLngBounds()
      path.forEach(latLng => bounds.extend(latLng))
      map.fitBounds(bounds)
    }
  };

  const drawExistingPolygon = (google, map, coords) => {
    if (!coords || coords.length < 3) return;
    if (polygonRef.current) polygonRef.current.setMap(null);
    pathMarkersRef.current?.forEach(m => m.setMap(null));
    drawEditablePolygon(google, map, coords);
  };

  const syncCircleState = useCallback(() => {
    if (!circleRef.current) return;
    const center = circleRef.current.getCenter();
    const radius = circleRef.current.getRadius();
    if (center) setCircleCenter({ lat: center.lat(), lng: center.lng() });
    if (Number.isFinite(radius)) setCircleRadiusMeters(String(Math.round(radius)));
  }, []);

  const drawEditableCircle = (google, map, center, radiusMeters) => {
    if (circleRef.current) { circleRef.current.setMap(null); circleRef.current = null; }
    circleListenersRef.current.forEach(l => google.maps.event.removeListener(l));
    circleListenersRef.current = [];
    
    const circle = new google.maps.Circle({
      center,
      radius: Number(radiusMeters) || 1000,
      fillColor: '#0f766e',
      strokeColor: '#0f766e',
      strokeWeight: 2,
      fillOpacity: 0.18,
      editable: true,
      draggable: true,
      zIndex: 1000
    });
    circle.setMap(map);
    circleRef.current = circle;
    
    circleListenersRef.current = [
      google.maps.event.addListener(circle, 'radius_changed', syncCircleState),
      google.maps.event.addListener(circle, 'center_changed', syncCircleState),
      google.maps.event.addListener(circle, 'dragend', syncCircleState)
    ];
    
    map.fitBounds(circle.getBounds());
  };

  const finishDrawing = () => {
    const google = window.google, map = mapInstanceRef.current;
    if (!google || !map) return false;

    const points = drawPointsRef.current;
    if (points.length < MIN_POINTS) {
      alert(`Please click at least ${MIN_POINTS} points on the map.`);
      return false;
    }

    if (polygonRef.current) { polygonRef.current.setMap(null); polygonRef.current = null; }
    pathMarkersRef.current?.forEach(m => m.setMap(null));
    pathMarkersRef.current = [];

    const ordered = points.length >= 3 
      ? orderPointsRadially(points) 
      : points.map(p => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng }));
    const coords = ordered.map(p => ({
      latitude: parseFloat(p.lat.toFixed(6)),
      longitude: parseFloat(p.lng.toFixed(6)),
    }));
    setCoordinates(coords);
    drawEditablePolygon(google, map, coords);
    return true;
  };

  const toggleDrawingMode = () => {
    const google = window.google, map = mapInstanceRef.current;
    if (!google || !map) { alert("Map is still loading."); return; }

    if (isDrawing) {
      if (finishDrawing() === false) return;
      isDrawingRef.current = false;
      setIsDrawing(false);
      map.setOptions({ draggableCursor: null });
      existingZonesPolygonsRef.current.forEach(p => p?.setOptions?.({ clickable: true }));
    } else {
      clearDrawing();
      drawPointsRef.current = [];
      isDrawingRef.current = true;
      setIsDrawing(true);
      map.setOptions({ draggableCursor: 'crosshair' });
      existingZonesPolygonsRef.current.forEach(p => p?.setOptions?.({ clickable: false }));
    }
  };

  const clearDrawing = () => {
    drawPointsRef.current = [];
    if (polygonRef.current) { polygonRef.current.setMap(null); polygonRef.current = null; }
    pathMarkersRef.current?.forEach(m => m.setMap(null));
    pathMarkersRef.current = [];
    if (circleRef.current) { circleRef.current.setMap(null); circleRef.current = null; }
    if (window.google) {
      circleListenersRef.current.forEach(l => window.google.maps.event.removeListener(l));
    }
    circleListenersRef.current = [];
    setCoordinates([]);
    setCircleCenter(null);
    setCircleRadiusMeters("");
  };

  const handleInputChange = (field, value) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setFormError("")

    if (!formData.zoneName) {
      alert("Please enter a zone name")
      return
    }

    if (!formData.country) {
      alert("Please select a country")
      return
    }

    if (boundaryMode === 'polygon' && coordinates.length < 3) {
      alert("Please draw at least 3 points on the map to create a zone")
      return
    }

    if (boundaryMode === 'circle' && (!circleCenter || !circleRadiusMeters)) {
      alert("Please draw a circle on the map to create a zone")
      return
    }

    try {
      setLoading(true)

      // Ensure coordinates have correct format
      const validCoordinates = coordinates.map(coord => {
        if (typeof coord === 'object' && coord.latitude !== undefined && coord.longitude !== undefined) {
          return {
            latitude: parseFloat(coord.latitude),
            longitude: parseFloat(coord.longitude)
          }
        }
        return coord
      })

      const zoneData = {
        name: formData.zoneName,
        zoneName: formData.zoneName,
        country: formData.country,
        unit: formData.unit || "kilometer",
        boundary_mode: boundaryMode,
        coordinates: validCoordinates,
        isActive: true
      }
      
      if (boundaryMode === 'circle') {
        zoneData.circle_center = circleCenter;
        zoneData.circle_radius_meters = Number(circleRadiusMeters);
      }

      debugLog("Sending zone data:", zoneData)

      if (isEditMode && id) {
        // Update existing zone
        const response = await adminAPI.updateZone(id, zoneData)
        debugLog("Zone updated successfully:", response)
        alert("Zone updated successfully!")
      } else {
        // Create new zone
        const response = await adminAPI.createZone(zoneData)
        debugLog("Zone created successfully:", response)
        alert("Zone created successfully!")
      }
      navigate(`${zoneSetupBase()}`)
    } catch (error) {
      debugError("Error creating zone:", error)
      
      // Handle different types of errors
      let errorMessage = "Failed to create zone. Please try again."
      
      if (error.code === 'ERR_NETWORK' || error.message === 'Network Error' || !error.response) {
        // Network error - backend not running or CORS issue
        errorMessage = "Cannot connect to server. Please make sure the backend server is running."
        debugError("Network error: Backend server might not be running")
      } else if (error.response) {
        // API error with response
        errorMessage = error.response.data?.message || 
                      error.response.data?.error || 
                      error.message || 
                      `Server error: ${error.response.status}`
        debugError("API error:", error.response.data)
        debugError("Error status:", error.response.status)
      } else {
        // Other errors
        errorMessage = error.message || errorMessage
      }
      
      setFormError(errorMessage)
    } finally {
      setLoading(false)
    }
  }

  const radiusNum = Number(circleRadiusMeters) || 0
  const unitLabel = formData.unit === "miles" ? "mi" : "km"
  const radiusInUnit = formData.unit === "miles" ? radiusNum / 1609.344 : radiusNum / 1000
  const shapeReady = boundaryMode === "polygon" ? coordinates.length >= MIN_POINTS : !!circleCenter && radiusNum >= 100
  const canSave = !loading && shapeReady && !!formData.zoneName.trim() && !!formData.country
  const setRadius = (m) => {
    setCircleRadiusMeters(String(m))
    if (circleRef.current) circleRef.current.setRadius(m)
  }
  const switchShape = (mode) => {
    if (mode === boundaryMode) return
    setBoundaryMode(mode)
    clearDrawing()
    isDrawingRef.current = false
    setIsDrawing(false)
    mapInstanceRef.current?.setOptions({ draggableCursor: null })
  }

  const inputCls = "w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm transition focus:border-indigo-500 focus:outline-none focus:ring-4 focus:ring-indigo-500/10"
  const labelCls = "mb-1.5 block text-sm font-semibold text-slate-700"
  const hintCls = "mt-1.5 flex items-start gap-1.5 text-xs text-slate-500"

  const shapeOptions = [
    { key: "polygon", title: "Polygon", icon: Hexagon, tag: "Recommended", desc: "Draw any shape by clicking points. Best for a city or a custom area." },
    { key: "circle", title: "Circle", icon: Circle, tag: "", desc: "One centre point and a radius. Best for a small, round area." },
  ]

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100/60 pb-28">
      <div className="mx-auto max-w-7xl p-4 lg:p-8">
        {/* Header */}
        <div className="mb-6 flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate(`${zoneSetupBase()}`)}
            className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-600 shadow-sm transition hover:bg-slate-50"
            aria-label="Back to zones"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-lg shadow-indigo-500/25">
            <MapPin className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{isEditMode ? "Edit Zone" : "Add New Zone"}</h1>
            <p className="text-sm text-slate-500">
              {isEditMode ? "Update the delivery area for customers" : "Define the area where customers can order and restaurants can deliver"}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left: form */}
            <div className="space-y-6 lg:col-span-4">
              {/* Step 1 */}
              <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="mb-5 flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">1</span>
                  <h2 className="text-base font-semibold text-slate-900">Basic details</h2>
                </div>
                <div className="space-y-5">
                  <div>
                    <label className={labelCls}>Zone name <span className="text-rose-500">*</span></label>
                    <input
                      type="text"
                      value={formData.zoneName}
                      onChange={(e) => handleInputChange("zoneName", e.target.value)}
                      placeholder="e.g. Indore, Vijay Nagar"
                      maxLength={80}
                      className={inputCls}
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className={labelCls}>Country <span className="text-rose-500">*</span></label>
                      <select value={formData.country} onChange={(e) => handleInputChange("country", e.target.value)} className={inputCls} required>
                        <option value="India">India</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>Distance unit <span className="text-rose-500">*</span></label>
                      <select value={formData.unit} onChange={(e) => handleInputChange("unit", e.target.value)} className={inputCls} required>
                        <option value="kilometer">Kilometers (km)</option>
                        <option value="miles">Miles (mi)</option>
                      </select>
                    </div>
                  </div>
                  <p className={hintCls}>
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    The unit is only how distances are shown. It does not change the zone's shape or size. Use km for India.
                  </p>
                </div>
              </section>

              {/* Step 2 */}
              <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="mb-5 flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">2</span>
                  <h2 className="text-base font-semibold text-slate-900">Boundary shape</h2>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {shapeOptions.map(({ key, title, icon: Icon, tag, desc }) => {
                    const active = boundaryMode === key
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => switchShape(key)}
                        aria-pressed={active}
                        className={`relative rounded-xl border-2 p-4 text-left transition ${
                          active ? "border-indigo-600 bg-indigo-50/60 ring-4 ring-indigo-600/10" : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"
                        }`}
                      >
                        {tag && <span className="absolute right-2 top-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">{tag}</span>}
                        <Icon className={`mb-2 h-6 w-6 ${active ? "text-indigo-600" : "text-slate-400"}`} />
                        <div className={`text-sm font-semibold ${active ? "text-indigo-700" : "text-slate-800"}`}>{title}</div>
                        <p className="mt-1 text-xs leading-snug text-slate-500">{desc}</p>
                      </button>
                    )
                  })}
                </div>

                {boundaryMode === "circle" && (
                  <div className="mt-5">
                    <label className={labelCls}>Radius (meters)</label>
                    <input
                      type="number"
                      min="100"
                      max="100000"
                      value={circleRadiusMeters}
                      onChange={(e) => {
                        setCircleRadiusMeters(e.target.value)
                        if (circleRef.current) circleRef.current.setRadius(Number(e.target.value) || 1000)
                      }}
                      className={inputCls}
                      placeholder="e.g. 3000"
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      {[1000, 3000, 5000, 10000].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setRadius(m)}
                          className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                            radiusNum === m ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          {m / 1000} km
                        </button>
                      ))}
                    </div>
                    <p className={hintCls}>
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      1000 meters = 1 km. Allowed: 100 m to 100 km.
                    </p>
                  </div>
                )}
              </section>

              {/* Summary */}
              <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <h2 className="mb-4 text-base font-semibold text-slate-900">Summary</h2>
                <dl className="space-y-3 text-sm">
                  <div className="flex justify-between"><dt className="text-slate-500">Name</dt><dd className="font-medium text-slate-900">{formData.zoneName.trim() || "—"}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">Shape</dt><dd className="font-medium capitalize text-slate-900">{boundaryMode}</dd></div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">{boundaryMode === "polygon" ? "Points" : "Radius"}</dt>
                    <dd className="font-medium text-slate-900">
                      {boundaryMode === "polygon"
                        ? (coordinates.length ? `${coordinates.length} drawn` : "—")
                        : (radiusNum ? `${radiusInUnit.toFixed(2)} ${unitLabel}` : "—")}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-500">Boundary</dt>
                    <dd className={`inline-flex items-center gap-1 font-medium ${shapeReady ? "text-emerald-600" : "text-amber-600"}`}>
                      {shapeReady ? <><CheckCircle2 className="h-4 w-4" /> Ready</> : "Not drawn yet"}
                    </dd>
                  </div>
                </dl>
              </section>
            </div>

            {/* Right: map */}
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">3</span>
                  <h2 className="text-base font-semibold text-slate-900">Draw the zone on the map</h2>
                </div>
                <div className="flex items-center gap-2">
                  {(coordinates.length > 0 || circleCenter) && (
                    <button
                      type="button"
                      onClick={clearDrawing}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      <X className="h-4 w-4" /> Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={toggleDrawingMode}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white shadow-sm transition ${
                      isDrawing ? "bg-rose-600 hover:bg-rose-700" : "bg-indigo-600 hover:bg-indigo-700"
                    }`}
                  >
                    <Shapes className="h-4 w-4" />
                    {isDrawing ? "Finish drawing" : (shapeReady ? "Redraw" : "Start drawing")}
                  </button>
                </div>
              </div>

              <div className="relative mb-3">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  ref={autocompleteInputRef}
                  type="text"
                  placeholder="Search a city or area to jump the map there…"
                  value={locationSearch}
                  onChange={(e) => handleLocationSearchChange(e.target.value)}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 120)}
                  className={`${inputCls} pl-10`}
                />
                {showSuggestions && searchSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-[999999] mt-1 max-h-60 overflow-auto rounded-xl border border-slate-200 bg-white shadow-xl">
                    {searchSuggestions.map((suggestion) => (
                      <button
                        key={suggestion.place_id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleSuggestionSelect(suggestion)}
                        className="block w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                      >
                        {suggestion.description}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Contextual instruction */}
              <div className={`mb-3 flex items-start gap-2 rounded-xl px-4 py-2.5 text-sm ${isDrawing ? "bg-indigo-50 text-indigo-800" : "bg-slate-50 text-slate-600"}`}>
                <MousePointerClick className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {isDrawing && boundaryMode === "polygon" && <>Click on the map to add points (minimum {MIN_POINTS}, now <b>{coordinates.length}</b>), then press <b>Finish drawing</b>.</>}
                  {isDrawing && boundaryMode === "circle" && <>Click once on the map to place the centre of the circle.</>}
                  {!isDrawing && boundaryMode === "polygon" && !coordinates.length && <>Press <b>Start drawing</b>, then click the corners of your delivery area.</>}
                  {!isDrawing && boundaryMode === "polygon" && coordinates.length > 0 && <><b>{coordinates.length}</b> points set. Drag a corner to adjust, right-click a corner to remove it.</>}
                  {!isDrawing && boundaryMode === "circle" && !circleCenter && <>Set a radius, press <b>Start drawing</b>, then click the centre on the map.</>}
                  {!isDrawing && boundaryMode === "circle" && circleCenter && <>Circle placed. Drag it to move, or use the handles to resize.</>}
                </span>
              </div>

              <div className="relative h-[560px] overflow-hidden rounded-xl border border-slate-200">
                <div ref={mapRef} className="h-full w-full" />

                {mapLoading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-100">
                    <div className="text-center">
                      <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-indigo-600" />
                      <p className="text-sm text-slate-600">Loading map…</p>
                    </div>
                  </div>
                )}

                {!googleMapsApiKey && !mapLoading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-100">
                    <div className="max-w-xs p-6 text-center">
                      <MapPin className="mx-auto mb-3 h-10 w-10 text-slate-400" />
                      <p className="text-sm font-medium text-slate-700">Google Maps is not configured</p>
                      <p className="mt-1 text-xs text-slate-500">Add the Maps API key in Settings → Map, then reload this page.</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-blue-500/60" /> Existing zones</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-violet-600" /> Polygon being drawn</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-teal-700" /> Circle being drawn</span>
              </div>
            </section>
          </div>

          {/* Sticky action bar */}
          <div className="fixed bottom-0 right-0 left-[var(--admin-sidebar,0px)] z-30 border-t border-slate-200 bg-white">
            <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 lg:px-8">
              <div className="min-w-0 text-sm">
                {formError ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-rose-600"><AlertCircle className="h-4 w-4 shrink-0" /><span className="truncate">{formError}</span></span>
                ) : canSave ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-600"><CheckCircle2 className="h-4 w-4" /> Ready to save</span>
                ) : (
                  <span className="text-slate-500">Add a name and draw the boundary to continue.</span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => navigate(`${zoneSetupBase()}`)}
                  className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canSave}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
                >
                  {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><Save className="h-4 w-4" /> {isEditMode ? "Update zone" : "Save zone"}</>}
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
