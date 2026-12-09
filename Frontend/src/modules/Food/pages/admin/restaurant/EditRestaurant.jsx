import { useEffect, useMemo, useRef, useState } from "react"
import { verticalAdminPath } from "../../../components/admin/AdminSidebar"
import { useNavigate, useParams } from "react-router-dom"
import { adminAPI } from "@food/api"
import { useZoneForLocation, zoneOptionsFor, zoneIdOf } from "@food/hooks/useZoneForLocation"
import { Input } from "@food/components/ui/input"
import { Button } from "@food/components/ui/button"
import { Label } from "@food/components/ui/label"
import { getGoogleMapsApiKey } from "@food/utils/googleMapsApiKey"
import { ArrowLeft, Loader2 } from "lucide-react"
import AdminRestaurantDocuments from "@food/components/admin/AdminRestaurantDocuments"
import RestaurantBrandCard from "@food/components/admin/RestaurantBrandCard"
import AdminOutletCard from "@food/components/admin/AdminOutletCard"
import { isQuickCommerceAdminPath } from "@food/utils/quickCommerceStoreType"

const debugError = (..._args) => {}

const toNumberOrEmpty = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : ""
}

const isNearZero = (n) => Math.abs(Number(n) || 0) < 0.000001

const normalizeRestaurantId = (r) => r?._id || r?.id || r?.restaurantId || ""

const normalizeZoneId = (zoneId) => {
  if (!zoneId) return ""
  if (typeof zoneId === "string") return zoneId
  return zoneId?._id || zoneId?.id || ""
}

const normalizeLocationFormFromRestaurant = (restaurant) => {
  const loc =
    restaurant?.location ||
    restaurant?.onboarding?.step1?.location ||
    {}

  const lat =
    toNumberOrEmpty(loc?.latitude ?? restaurant?.latitude)
  const lng =
    toNumberOrEmpty(loc?.longitude ?? restaurant?.longitude)

  const hasValidCoords =
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng)) &&
    !isNearZero(lat) &&
    !isNearZero(lng)

  const formattedAddress =
    loc?.formattedAddress ||
    loc?.addressLine1 ||
    restaurant?.formattedAddress ||
    restaurant?.addressLine1 ||
    restaurant?.address ||
    ""

  return {
    zoneId: normalizeZoneId(restaurant?.zoneId),
    formattedAddress,
    addressLine1: loc?.addressLine1 || restaurant?.addressLine1 || formattedAddress,
    addressLine2: loc?.addressLine2 || restaurant?.addressLine2 || "",
    area: loc?.area || restaurant?.area || "",
    city: loc?.city || restaurant?.city || "",
    state: loc?.state || restaurant?.state || "",
    pincode: loc?.pincode || restaurant?.pincode || "",
    landmark: loc?.landmark || restaurant?.landmark || "",
    latitude: hasValidCoords ? lat : "",
    longitude: hasValidCoords ? lng : "",
  }
}

const normalizeDetailsFormFromRestaurant = (restaurant) => {
  return {
    name: restaurant?.name || restaurant?.restaurantName || "",
    pureVegRestaurant:
      typeof restaurant?.pureVegRestaurant === "boolean"
        ? restaurant.pureVegRestaurant
        : false,
    // Unset means exclusive -- how the bill treats it.
    priceIncludesGst: restaurant?.priceIncludesGst === true,
    ownerName: restaurant?.ownerName || "",
    ownerEmail: restaurant?.ownerEmail || "",
    ownerPhone: restaurant?.ownerPhone || "",
    primaryContactNumber: restaurant?.primaryContactNumber || "",
    email: restaurant?.email || "",
    cuisinesText: Array.isArray(restaurant?.cuisines) ? restaurant.cuisines.join(", ") : "",
    estimatedDeliveryTimeMinutes:
      restaurant?.estimatedDeliveryTimeMinutes ??
      (Number.parseInt(String(restaurant?.estimatedDeliveryTime ?? ""), 10) || ""),
    offer: restaurant?.offer || "",
    description: restaurant?.description || "",
    openingTime: restaurant?.openingTime || restaurant?.deliveryTimings?.openingTime || "",
    closingTime: restaurant?.closingTime || restaurant?.deliveryTimings?.closingTime || "",
    // The on/off switch is `isAcceptingOrders`; a restaurant has no `isActive`.
    isActive: restaurant?.isAcceptingOrders !== false,
  }
}

const normalizeBankFormFromRestaurant = (restaurant) => ({
  bankName: restaurant?.bankName || "",
  ifscCode: restaurant?.ifscCode || "",
  accountNumber: restaurant?.accountNumber || "",
  accountHolderName: restaurant?.accountHolderName || "",
  accountType: String(restaurant?.accountType || "").toLowerCase(), // the apps store "savings", older admin rows "Savings"
  upiId: restaurant?.upiId || "",
})

async function loadGooglePlaces() {
  if (window.google?.maps?.places?.Autocomplete) return true
  const apiKey = await getGoogleMapsApiKey()
  if (!apiKey) return false

  window.gm_authFailure = () => {}

  const existing = document.getElementById("admin-google-maps-script")
  if (existing) {
    await new Promise((resolve, reject) => {
      if (window.google?.maps?.places?.Autocomplete) {
        resolve()
        return
      }
      existing.addEventListener("load", resolve, { once: true })
      existing.addEventListener("error", reject, { once: true })
    })
    return !!window.google?.maps?.places?.Autocomplete
  }

  await new Promise((resolve, reject) => {
    const script = document.createElement("script")
    script.id = "admin-google-maps-script"
    script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places&v=weekly`
    script.async = true
    script.defer = true
    script.onload = resolve
    script.onerror = reject
    document.head.appendChild(script)
  })

  return !!window.google?.maps?.places?.Autocomplete
}

// Quick-commerce store types that can sell food, so "pure veg" means something. Same list as the partner app sign-up.
const FOOD_STORE_TYPES = ["grocery", "kirana", "supermarket"]

export default function EditRestaurant() {
  const { id } = useParams()
  const navigate = useNavigate()
  // Food restaurants keep where they cook (food type, cuisines, hours, delivery time) on the outlet card below; quick-commerce stores keep them here.
  const isQC = isQuickCommerceAdminPath()

  const [loading, setLoading] = useState(true)
  const [savingDetails, setSavingDetails] = useState(false)
  const [savingLocation, setSavingLocation] = useState(false)
  const [error, setError] = useState("")

  const [restaurant, setRestaurant] = useState(null)
  const [zones, setZones] = useState([])
  const [zonesLoading, setZonesLoading] = useState(false)

  const [detailsForm, setDetailsForm] = useState(() => normalizeDetailsFormFromRestaurant(null))
  const [bankForm, setBankForm] = useState(() => normalizeBankFormFromRestaurant(null))
  const [savingBank, setSavingBank] = useState(false)
  const [locationForm, setLocationForm] = useState(() => normalizeLocationFormFromRestaurant(null))
  const [locationError, setLocationError] = useState("")
  const [portalPassword, setPortalPassword] = useState("")
  const [savingPortalPassword, setSavingPortalPassword] = useState(false)

  const locationSearchInputRef = useRef(null)
  const placesAutocompleteRef = useRef(null)

  const restaurantId = useMemo(() => {
    if (id) return id
    return normalizeRestaurantId(restaurant)
  }, [id, restaurant])

  useEffect(() => {
    let mounted = true
    const run = async () => {
      if (!restaurantId) return
      try {
        setLoading(true)
        setError("")

        const res = await adminAPI.getRestaurantById(restaurantId)
        const data = res?.data?.data?.restaurant || res?.data?.data || null
        if (!mounted) return
        if (!res?.data?.success || !data) {
          setError(res?.data?.message || "Failed to load restaurant")
          setRestaurant(null)
          return
        }

        setRestaurant(data)
        setDetailsForm(normalizeDetailsFormFromRestaurant(data))
        setBankForm(normalizeBankFormFromRestaurant(data))
        setLocationForm(normalizeLocationFormFromRestaurant(data))
      } catch (e) {
        debugError(e)
        if (!mounted) return
        setError(e?.response?.data?.message || "Failed to load restaurant")
      } finally {
        if (mounted) setLoading(false)
      }
    }
    run()
    return () => {
      mounted = false
    }
  }, [restaurantId])

  useEffect(() => {
    let mounted = true
    setZonesLoading(true)
    adminAPI
      .getZones({ limit: 1000 })
      .then((res) => {
        const list =
          res?.data?.data?.zones ||
          res?.data?.data?.data?.zones ||
          res?.data?.data ||
          []
        if (!mounted) return
        setZones(Array.isArray(list) ? list : [])
      })
      .catch(() => {
        if (!mounted) return
        setZones([])
      })
      .finally(() => {
        if (!mounted) return
        setZonesLoading(false)
      })

    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!locationSearchInputRef.current) return
    if (placesAutocompleteRef.current) return

    let cancelled = false
    const init = async () => {
      setLocationError("")
      const loaded = await loadGooglePlaces()
      if (cancelled) return
      if (!loaded || !window.google?.maps?.places?.Autocomplete) {
        setLocationError("Unable to load Google Places Autocomplete.")
        return
      }

      placesAutocompleteRef.current = new window.google.maps.places.Autocomplete(
        locationSearchInputRef.current,
        {
          fields: ["formatted_address", "address_components", "geometry"],
          // Omit `types: ["geocode"]` — that biases Autocomplete toward Geocoding API (geocode/json) traffic.
          componentRestrictions: { country: "in" },
        },
      )

      const parsePlace = (place) => {
        const formattedAddress = place?.formatted_address || ""
        const comps = Array.isArray(place?.address_components) ? place.address_components : []
        const get = (types) =>
          comps.find((c) => types.some((t) => c.types?.includes(t)))?.long_name || ""
        const area =
          get(["sublocality_level_1", "sublocality", "neighborhood"]) ||
          get(["locality"])
        const city =
          get(["locality"]) ||
          get(["administrative_area_level_2"])
        const state = get(["administrative_area_level_1"])
        const pincode = get(["postal_code"])
        const lat = place?.geometry?.location?.lat?.()
        const lng = place?.geometry?.location?.lng?.()

        return {
          formattedAddress,
          area,
          city,
          state,
          pincode,
          latitude: Number.isFinite(lat) ? Number(lat.toFixed(6)) : "",
          longitude: Number.isFinite(lng) ? Number(lng.toFixed(6)) : "",
        }
      }

      placesAutocompleteRef.current.addListener("place_changed", () => {
        const place = placesAutocompleteRef.current.getPlace()
        const parsed = parsePlace(place)
        setLocationForm((prev) => ({
          ...prev,
          formattedAddress: parsed.formattedAddress || prev.formattedAddress,
          addressLine1: parsed.formattedAddress || prev.addressLine1,
          area: parsed.area || prev.area,
          city: parsed.city || prev.city,
          state: parsed.state || prev.state,
          pincode: parsed.pincode || prev.pincode,
          latitude: parsed.latitude !== "" ? parsed.latitude : prev.latitude,
          longitude: parsed.longitude !== "" ? parsed.longitude : prev.longitude,
        }))
      })
    }

    requestAnimationFrame(init)
    return () => {
      cancelled = true
      placesAutocompleteRef.current = null
    }
  }, [])

  const currentZoneLabel = useMemo(() => {
    const zid = normalizeZoneId(locationForm.zoneId)
    if (!zid) return ""
    const z = zones.find((x) => normalizeZoneId(x?._id || x?.id) === zid)
    return z?.name || z?.zoneName || ""
  }, [locationForm.zoneId, zones])

  // The zone follows the position: the zone that covers it is the only one on offer.
  const zoneCheck = useZoneForLocation(locationForm.latitude, locationForm.longitude)
  useEffect(() => {
    if (zoneCheck.status === "found") {
      const id = zoneIdOf(zoneCheck.zone)
      setLocationForm((prev) => (normalizeZoneId(prev.zoneId) === id ? prev : { ...prev, zoneId: id }))
    }
  }, [zoneCheck.status, zoneCheck.zone])

  const handleSaveDetails = async () => {
    if (!restaurantId) return
    try {
      setSavingDetails(true)

      const cuisines = String(detailsForm.cuisinesText || "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)

      const payload = {
        name: detailsForm.name,
        pureVegRestaurant: detailsForm.pureVegRestaurant === true,
        priceIncludesGst: detailsForm.priceIncludesGst === true,
        ownerName: detailsForm.ownerName,
        ownerEmail: detailsForm.ownerEmail,
        ownerPhone: detailsForm.ownerPhone,
        primaryContactNumber: detailsForm.primaryContactNumber,
        email: detailsForm.email,
        cuisines,
        estimatedDeliveryTimeMinutes:
          detailsForm.estimatedDeliveryTimeMinutes === ""
            ? undefined
            : Number(detailsForm.estimatedDeliveryTimeMinutes),
        offer: detailsForm.offer,
        description: detailsForm.description,
        openingTime: detailsForm.openingTime,
        closingTime: detailsForm.closingTime,
        isAcceptingOrders: detailsForm.isActive !== false,
      }
      // Not sent for a food restaurant: the outlet card owns these, and a stale copy here would overwrite what it saved.
      if (isQC) {
        delete payload.cuisines
        if (!FOOD_STORE_TYPES.includes(restaurant?.storeType)) delete payload.pureVegRestaurant
      }
      if (!isQC) {
        delete payload.pureVegRestaurant
        delete payload.cuisines
        delete payload.estimatedDeliveryTimeMinutes
        delete payload.openingTime
        delete payload.closingTime
      }

      const res = await adminAPI.updateRestaurant(restaurantId, payload)
      const updated = res?.data?.data?.restaurant || res?.data?.data || null
      if (updated) {
        setRestaurant((prev) => ({ ...(prev || {}), ...updated }))
      }
      alert("Restaurant details updated successfully")
    } catch (e) {
      alert(e?.response?.data?.message || "Failed to update restaurant details")
    } finally {
      setSavingDetails(false)
    }
  }

  const handleSaveBank = async () => {
    if (!restaurantId) return
    const b = bankForm
    if (b.ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifscCode)) return alert("IFSC looks wrong (like SBIN0001234)")
    if (b.accountNumber && !/^\d{9,18}$/.test(b.accountNumber)) return alert("Account number must be 9 to 18 digits")
    if (b.upiId && !/^[\w.-]{2,64}@[\w.-]{2,64}$/.test(b.upiId)) return alert("UPI ID looks wrong (like name@bank)")
    try {
      setSavingBank(true)
      // Only what has a value is sent: a blank is "leave as is", and the stored account number is never overwritten by a mask.
      const payload = Object.fromEntries(Object.entries(b).filter(([, v]) => String(v || "").trim() !== ""))
      if (!Object.keys(payload).length) return alert("Nothing to save")
      const res = await adminAPI.updateRestaurant(restaurantId, payload)
      const updated = res?.data?.data?.restaurant || res?.data?.data || null
      if (updated) setRestaurant((prev) => ({ ...(prev || {}), ...updated }))
      alert("Bank details updated successfully")
    } catch (e) {
      alert(e?.response?.data?.message || "Failed to update bank details")
    } finally {
      setSavingBank(false)
    }
  }

  const handleSavePortalPassword = async () => {
    if (!restaurantId) return
    if (portalPassword.length < 8) {
      alert("Password must be at least 8 characters")
      return
    }
    try {
      setSavingPortalPassword(true)
      const res = await adminAPI.setRestaurantPortalPassword(restaurantId, portalPassword)
      const portalPasswordSetAt = res?.data?.data?.portalPasswordSetAt || new Date().toISOString()
      setRestaurant((prev) => ({ ...(prev || {}), portalPasswordSetAt }))
      setPortalPassword("")
      alert("Web portal password saved")
    } catch (e) {
      alert(e?.response?.data?.message || "Failed to save web portal password")
    } finally {
      setSavingPortalPassword(false)
    }
  }

  const handleSaveLocation = async () => {
    if (!restaurantId) return

    const latitude = Number(locationForm.latitude)
    const longitude = Number(locationForm.longitude)

    if (!locationForm.zoneId) {
      alert("Please select a zone")
      return
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !locationForm.formattedAddress) {
      alert("Please select a location from dropdown")
      return
    }

    try {
      setSavingLocation(true)
      const payload = {
        zoneId: locationForm.zoneId,
        latitude,
        longitude,
        coordinates: [longitude, latitude],
        formattedAddress: locationForm.formattedAddress || "",
        address: locationForm.formattedAddress || "",
        addressLine1: locationForm.addressLine1 || locationForm.formattedAddress || "",
        addressLine2: locationForm.addressLine2 || "",
        area: locationForm.area || "",
        city: locationForm.city || "",
        state: locationForm.state || "",
        landmark: locationForm.landmark || "",
        pincode: locationForm.pincode || "",
        zipCode: locationForm.pincode || "",
        postalCode: locationForm.pincode || "",
      }

      const res = await adminAPI.updateRestaurantLocation(restaurantId, payload)
      const updatedRestaurant = res?.data?.data?.restaurant || null
      if (updatedRestaurant) {
        setRestaurant((prev) => ({ ...(prev || {}), ...updatedRestaurant }))
      }
      alert("Restaurant location updated successfully")
    } catch (e) {
      alert(e?.response?.data?.message || "Failed to update restaurant location")
    } finally {
      setSavingLocation(false)
    }
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-5xl mx-auto">
        <div className="flex items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate(verticalAdminPath("/admin/food/restaurants"))}
              className="p-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4 text-slate-700" />
            </button>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Edit Restaurant</h1>
              <p className="text-sm text-slate-500">
                {restaurant?.name || restaurant?.restaurantName || restaurantId}
              </p>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center gap-2 text-slate-600">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading...
          </div>
        ) : error ? (
          <div className="bg-white rounded-xl border border-slate-200 p-6">
            <p className="text-red-600 text-sm">{error}</p>
          </div>
        ) : (
          <div className="space-y-6">
            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <h2 className="text-lg font-semibold text-slate-900">Basic Details</h2>
                <Button onClick={handleSaveDetails} disabled={savingDetails}>
                  {savingDetails ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving...
                    </span>
                  ) : (
                    "Save Details"
                  )}
                </Button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label>Restaurant Name</Label>
                  <Input value={detailsForm.name} onChange={(e) => setDetailsForm((p) => ({ ...p, name: e.target.value }))} />
                </div>
                <div className={isQC && FOOD_STORE_TYPES.includes(restaurant?.storeType) ? "" : "hidden"}>
                  <Label>Pure Veg shop</Label>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailsForm((p) => ({ ...p, pureVegRestaurant: true }))}
                      className={`px-3 py-1.5 text-xs rounded-full border ${
                        detailsForm.pureVegRestaurant === true
                          ? "bg-green-600 text-white border-green-600"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailsForm((p) => ({ ...p, pureVegRestaurant: false }))}
                      className={`px-3 py-1.5 text-xs rounded-full border ${
                        detailsForm.pureVegRestaurant === false
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      No
                    </button>
                  </div>
                </div>
                {/*
                  Set here and only here: the restaurant panel no longer offers it.
                  It decides what every price on this menu means on the bill.
                */}
                <div>
                  <Label>{isQC ? "Product prices include GST?" : "Menu prices include GST?"}</Label>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailsForm((p) => ({ ...p, priceIncludesGst: true }))}
                      className={`px-3 py-1.5 text-xs rounded-full border ${
                        detailsForm.priceIncludesGst === true
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      Inclusive
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailsForm((p) => ({ ...p, priceIncludesGst: false }))}
                      className={`px-3 py-1.5 text-xs rounded-full border ${
                        detailsForm.priceIncludesGst === false
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      Exclusive
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">
                    {detailsForm.priceIncludesGst
                      ? `A ${isQC ? "product" : "dish"} listed at ₹200 is billed at ₹200. The GST inside it is shown on the bill, and the ${isQC ? "seller" : "restaurant"} earns the price less that tax.`
                      : `GST is added on top: a ${isQC ? "product" : "dish"} listed at ₹200 is billed at ₹200 plus GST.`}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    The GST rate itself is set in Fee Settings and applies to every restaurant.
                  </p>
                </div>
                <div>
                  <Label>Primary Email</Label>
                  <Input value={detailsForm.email} onChange={(e) => setDetailsForm((p) => ({ ...p, email: e.target.value }))} />
                </div>
                <div>
                  <Label>Owner Name</Label>
                  <Input value={detailsForm.ownerName} onChange={(e) => setDetailsForm((p) => ({ ...p, ownerName: e.target.value }))} />
                </div>
                <div>
                  <Label>Owner Email</Label>
                  <Input value={detailsForm.ownerEmail} onChange={(e) => setDetailsForm((p) => ({ ...p, ownerEmail: e.target.value }))} />
                </div>
                <div>
                  <Label>Owner Phone</Label>
                  <Input value={detailsForm.ownerPhone} onChange={(e) => setDetailsForm((p) => ({ ...p, ownerPhone: e.target.value }))} />
                </div>
                <div>
                  <Label>Primary Contact Number</Label>
                  <Input value={detailsForm.primaryContactNumber} onChange={(e) => setDetailsForm((p) => ({ ...p, primaryContactNumber: e.target.value }))} />
                </div>
                <div className={isQC ? "" : "hidden"}>
                  <Label>Estimated Delivery Time (minutes)</Label>
                  <Input
                    type="number"
                    value={detailsForm.estimatedDeliveryTimeMinutes}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, estimatedDeliveryTimeMinutes: e.target.value }))}
                  />
                </div>
                <div>
                  <Label>Offer</Label>
                  <Input value={detailsForm.offer} onChange={(e) => setDetailsForm((p) => ({ ...p, offer: e.target.value }))} />
                </div>
                <div className="md:col-span-2">
                  <Label>Description</Label>
                  <textarea
                    value={detailsForm.description}
                    onChange={(e) => setDetailsForm((p) => ({ ...p, description: e.target.value.slice(0, 500) }))}
                    rows={3}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">Bank &amp; payout</h2>
                  <p className="text-xs text-slate-500 mt-1">Where this restaurant&apos;s earnings are paid out.</p>
                </div>
                <Button onClick={handleSaveBank} disabled={savingBank}>
                  {savingBank ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving...
                    </span>
                  ) : (
                    "Save Bank Details"
                  )}
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label>Bank Name</Label>
                  <Input value={bankForm.bankName} onChange={(e) => setBankForm((p) => ({ ...p, bankName: e.target.value }))} />
                </div>
                <div>
                  <Label>IFSC Code</Label>
                  <Input value={bankForm.ifscCode} maxLength={11} onChange={(e) => setBankForm((p) => ({ ...p, ifscCode: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") }))} />
                </div>
                <div>
                  <Label>Account Number</Label>
                  <Input value={bankForm.accountNumber} inputMode="numeric" maxLength={18} onChange={(e) => setBankForm((p) => ({ ...p, accountNumber: e.target.value.replace(/\D/g, "") }))} />
                </div>
                <div>
                  <Label>Account Holder Name</Label>
                  <Input value={bankForm.accountHolderName} onChange={(e) => setBankForm((p) => ({ ...p, accountHolderName: e.target.value }))} />
                </div>
                <div>
                  <Label>Account Type</Label>
                  <select
                    value={bankForm.accountType}
                    onChange={(e) => setBankForm((p) => ({ ...p, accountType: e.target.value }))}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Select</option>
                    <option value="savings">Savings</option>
                    <option value="current">Current</option>
                  </select>
                </div>
                <div>
                  <Label>UPI ID</Label>
                  <Input value={bankForm.upiId} placeholder="name@bank" onChange={(e) => setBankForm((p) => ({ ...p, upiId: e.target.value.trim() }))} />
                </div>
              </div>
            </section>

            {!isQC && (
              <AdminOutletCard
                restaurantId={restaurantId}
                onSaved={async () => {
                  // The outlet writes the restaurant record too: reload so the Location form below is not left holding the old address.
                  try {
                    const res = await adminAPI.getRestaurantById(restaurantId)
                    const data = res?.data?.data?.restaurant || res?.data?.data || null
                    if (!data) return
                    setRestaurant(data)
                    setLocationForm(normalizeLocationFormFromRestaurant(data))
                  } catch (e) {
                    debugError(e)
                  }
                }}
              />
            )}

            <AdminRestaurantDocuments
              restaurantId={restaurantId}
              restaurant={restaurant}
              onSaved={(updated) => setRestaurant((prev) => ({ ...(prev || {}), ...(updated || {}) }))}
            />

            {!isQuickCommerceAdminPath() && (
              <RestaurantBrandCard
                restaurantId={restaurantId}
                restaurant={restaurant}
                onSaved={(updated) => {
                  if (!updated) return
                  setRestaurant((prev) => ({ ...(prev || {}), ...updated }))
                  setDetailsForm((prev) => ({ ...prev, name: updated.restaurantName || updated.name || prev.name }))
                }}
              />
            )}

            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">Web Portal Login</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    On the website the restaurant signs in with the Owner Email ({restaurant?.ownerEmail || "not set"}) and this
                    password, then enters an OTP sent to the Owner Phone. The mobile app keeps the phone OTP login.
                  </p>
                  <p className="text-xs mt-1 font-medium text-slate-700">
                    {restaurant?.portalPasswordSetAt
                      ? `Password set on ${new Date(restaurant.portalPasswordSetAt).toLocaleString()}`
                      : "No password set yet"}
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                <div className="flex-1">
                  <Label>{restaurant?.portalPasswordSetAt ? "New password" : "Password"}</Label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={portalPassword}
                    onChange={(e) => setPortalPassword(e.target.value)}
                  />
                </div>
                <Button onClick={handleSavePortalPassword} disabled={savingPortalPassword || portalPassword.length < 8}>
                  {savingPortalPassword ? <Loader2 className="w-4 h-4 animate-spin" /> : restaurant?.portalPasswordSetAt ? "Change Password" : "Set Password"}
                </Button>
              </div>
            </section>

            <section className="bg-white rounded-xl border border-slate-200 p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">Location</h2>
                  {currentZoneLabel ? (
                    <p className="text-xs text-slate-500 mt-1">Current Zone: {currentZoneLabel}</p>
                  ) : null}
                </div>
                <Button onClick={handleSaveLocation} disabled={savingLocation}>
                  {savingLocation ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving...
                    </span>
                  ) : (
                    "Save Location"
                  )}
                </Button>
              </div>

              {locationError ? (
                <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  {locationError}
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="md:col-span-2">
                  <Label>Service Zone</Label>
                  <select
                    value={locationForm.zoneId || ""}
                    onChange={(e) => setLocationForm((p) => ({ ...p, zoneId: e.target.value }))}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-white px-3 text-sm"
                    disabled={zonesLoading}
                  >
                    <option value="">{zonesLoading ? "Loading zones..." : zoneCheck.status === "none" ? "No zone covers this location" : "Select a zone"}</option>
                    {zoneOptionsFor(zoneCheck, zones).map((z) => {
                      const zid = normalizeZoneId(z?._id || z?.id)
                      const label = z?.name || z?.zoneName || zid
                      return (
                        <option key={zid} value={zid}>
                          {label}
                        </option>
                      )
                    })}
                  </select>
                  {zoneCheck.status === "none" ? (
                    <p className="mt-1.5 text-xs text-amber-700">No zone covers this location. Pick another location, or create a zone that covers it.</p>
                  ) : zoneCheck.status === "found" ? (
                    <p className="mt-1.5 text-xs text-emerald-700">Zone found from the location: {zoneCheck.zone?.name || zoneCheck.zone?.zoneName}.</p>
                  ) : null}
                </div>

                <div className="md:col-span-2">
                  <Label>Search location</Label>
                  <Input
                    ref={locationSearchInputRef}
                    onChange={(e) => {
                      // Emptying the search takes the picked position, and the zone found from it, away with it.
                      if (!e.target.value.trim()) setLocationForm((p) => ({ ...p, zoneId: "", latitude: "", longitude: "", formattedAddress: "" }))
                    }}
                    placeholder="Start typing your restaurant address..."
                    className="mt-1 bg-white text-sm text-black! dark:text-white! placeholder:text-gray-500 dark:placeholder:text-gray-400 caret-black dark:caret-white"
                    style={{ color: "#000", WebkitTextFillColor: "#000" }}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Select a suggestion from the dropdown to fill address + coordinates.
                  </p>
                </div>

                <div className="md:col-span-2">
                  <Label>Formatted Address</Label>
                  <Input value={locationForm.formattedAddress} readOnly className="mt-1 bg-slate-50" />
                </div>
                <div>
                  <Label>Area</Label>
                  <Input value={locationForm.area} readOnly className="mt-1 bg-slate-50" />
                </div>
                <div>
                  <Label>City</Label>
                  <Input value={locationForm.city} readOnly className="mt-1 bg-slate-50" />
                </div>
                <div>
                  <Label>State</Label>
                  <Input value={locationForm.state} readOnly className="mt-1 bg-slate-50" />
                </div>
                <div>
                  <Label>Pincode</Label>
                  <Input value={locationForm.pincode} readOnly className="mt-1 bg-slate-50" />
                </div>
                <div className="md:col-span-2">
                  <Label>Landmark</Label>
                  <Input
                    value={locationForm.landmark}
                    onChange={(e) => setLocationForm((p) => ({ ...p, landmark: e.target.value }))}
                    className="mt-1"
                  />
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

