import { useEffect, useMemo, useState } from "react"
import { Check, Eye, Loader2, Plus, Search, Trash2, Pencil, X } from "lucide-react"
import { Switch } from "@food/components/ui/switch"
import { adminAPI, uploadAPI } from "@food/api"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@food/components/ui/dialog"
import { PLACEHOLDER_40, PLACEHOLDER_64 } from "@food/utils/imagePlaceholder"
import ConfirmModal from "@/core/components/confirm/ConfirmModal"
import { IMAGE_SIZES } from "@food/constants/imageSizes"

const debugError = (...args) => {}

const getItemCreatedMs = (item = {}) => {
  const direct = [item.requestedAt, item.createdAt, item.updatedAt]
    .map((v) => new Date(v).getTime())
    .find((ms) => Number.isFinite(ms) && ms > 0)
  return direct || 0
}

const formatAddonId = (id) => {
  if (!id) return "ADDON000000"
  const idString = String(id)
  const digits = idString.match(/\d+/g)
  const combined = digits ? digits.join("") : ""
  const lastDigits = combined ? combined.slice(-6).padStart(6, "0") : "000000"
  return `ADDON${lastDigits}`
}

const getAddonTitle = (addon) => addon?.draft?.name || addon?.name || "Unnamed Add-on"
const getAddonImage = (addon) =>
  addon?.draft?.image ||
  addon?.draft?.images?.[0] ||
  addon?.published?.image ||
  addon?.published?.images?.[0] ||
  PLACEHOLDER_40

const STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
]

const STATUS_BADGE = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  approved: "bg-emerald-50 text-emerald-700 border-emerald-200",
  rejected: "bg-rose-50 text-rose-700 border-rose-200",
}

export default function AddonsList() {
  const [statusFilter, setStatusFilter] = useState("all")
  const [refreshKey, setRefreshKey] = useState(0)
  const [searchQuery, setSearchQuery] = useState("")
  const [addons, setAddons] = useState([])
  const [loading, setLoading] = useState(true)
  const [submittingAction, setSubmittingAction] = useState(false)

  const [selectedAddon, setSelectedAddon] = useState(null)
  const [showDetailModal, setShowDetailModal] = useState(false)
  const [editingAddon, setEditingAddon] = useState(null)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [addForm, setAddForm] = useState({ restaurantId: "", name: "", price: "", description: "" })
  const [addRestaurants, setAddRestaurants] = useState([])
  const [editForm, setEditForm] = useState({ name: "", price: "", description: "", isAvailable: true })
  const [editImagePreview, setEditImagePreview] = useState("")
  const [editImageFile, setEditImageFile] = useState(null)

  useEffect(() => {
    const fetchAddons = async () => {
      try {
        setLoading(true)
        const response = await adminAPI.getRestaurantAddons({
          // "all" omits the filter so pending submissions are visible here too.
          approvalStatus: statusFilter === "all" ? undefined : statusFilter,
          search: searchQuery?.trim() ? searchQuery.trim() : undefined,
          limit: 200,
          page: 1,
        })
        const data = response?.data?.data?.addons || response?.data?.addons || []
        setAddons(Array.isArray(data) ? data : [])
      } catch (error) {
        debugError("Error fetching addons:", error)
        toast.error("Failed to load restaurant add-ons")
        setAddons([])
      } finally {
        setLoading(false)
      }
    }

    const t = setTimeout(fetchAddons, 250)
    return () => clearTimeout(t)
  }, [searchQuery, statusFilter, refreshKey])

  const filteredAddons = useMemo(() => {
    const result = Array.isArray(addons) ? [...addons] : []
    result.sort((a, b) => getItemCreatedMs(b) - getItemCreatedMs(a))
    return result
  }, [addons])

  const countLabel = filteredAddons.length

  const handleViewDetails = (addon) => {
    setSelectedAddon(addon)
    setShowDetailModal(true)
  }

  const handleEdit = (addon) => {
    setEditingAddon(addon)
    setEditForm({
      name: addon?.draft?.name || addon?.name || "",
      price: addon?.draft?.price ?? addon?.price ?? "",
      description: addon?.draft?.description || addon?.description || "",
      isAvailable: addon?.isAvailable !== false,
    })
    const img =
      addon?.draft?.image ||
      (Array.isArray(addon?.draft?.images) && addon.draft.images[0]) ||
      addon?.image ||
      (Array.isArray(addon?.images) && addon.images[0]) ||
      ""
    setEditImagePreview(img || "")
    setEditImageFile(null)
    setShowEditModal(true)
  }

  const handleSaveEdit = async () => {
    const id = editingAddon?.id || editingAddon?._id
    if (!id) return
    if (!editForm.name.trim()) {
      toast.error("Name is required")
      return
    }
    const priceNum = Number(editForm.price)
    if (Number.isNaN(priceNum) || priceNum < 0) {
      toast.error("Enter a valid price")
      return
    }
    try {
      setSubmittingAction(true)
      let imageUrl = editImagePreview || ""
      // If a new file selected, upload it
      if (editImageFile) {
        const uploadRes = await uploadAPI.uploadMedia(editImageFile, { folder: "admin/addons" })
        imageUrl = uploadRes?.data?.data?.url || uploadRes?.data?.url || imageUrl
      }

      await adminAPI.updateRestaurantAddon(String(id), {
        name: editForm.name.trim(),
        price: priceNum,
        description: editForm.description.trim(),
        isAvailable: editForm.isAvailable,
        image: imageUrl,
        images: imageUrl ? [imageUrl] : [],
      })
      // read the list again: the row shows the saved draft / published copy, which a local patch of the top-level fields did not change
      setRefreshKey((k) => k + 1)
      toast.success("Add-on updated")
      setShowEditModal(false)
      setEditingAddon(null)
      setEditImageFile(null)
    } catch (error) {
      debugError("Update add-on failed:", error)
      toast.error(error?.response?.data?.message || "Failed to update add-on")
    } finally {
      setSubmittingAction(false)
    }
  }

  const handleApprove = async (addon) => {
    const id = addon?.id || addon?._id
    try {
      setSubmittingAction(true)
      await adminAPI.approveRestaurantAddon(String(id))
      toast.success(`"${getAddonTitle(addon)}" approved`)
      setRefreshKey((k) => k + 1)
    } catch (error) {
      debugError("Approve add-on failed:", error)
      toast.error(error?.response?.data?.message || "Failed to approve add-on")
    } finally {
      setSubmittingAction(false)
    }
  }

  const handleReject = async (addon) => {
    const id = addon?.id || addon?._id
    const reason = window.prompt(`Why is "${getAddonTitle(addon)}" being rejected?`, "")
    if (reason === null) return
    try {
      setSubmittingAction(true)
      await adminAPI.rejectRestaurantAddon(String(id), reason.trim() || "Rejected by admin")
      toast.success(`"${getAddonTitle(addon)}" rejected`)
      setRefreshKey((k) => k + 1)
    } catch (error) {
      debugError("Reject add-on failed:", error)
      toast.error(error?.response?.data?.message || "Failed to reject add-on")
    } finally {
      setSubmittingAction(false)
    }
  }

  const [pendingDelete, setPendingDelete] = useState(null)

  const confirmDelete = async () => {
    if (!pendingDelete) return
    const id = pendingDelete?.id || pendingDelete?._id
    try {
      setSubmittingAction(true)
      await adminAPI.deleteRestaurantAddon(String(id))
      setAddons((prev) => (prev || []).filter((a) => String(a.id || a._id) !== String(id)))
      toast.success("Add-on deleted")
    } catch (error) {
      debugError("Delete add-on failed:", error)
      toast.error(error?.response?.data?.message || "Failed to delete add-on")
    } finally {
      setSubmittingAction(false)
      setPendingDelete(null)
    }
  }

  const handleDelete = (addon) => {
    setPendingDelete(addon)
  }

  const openAdd = async () => {
    setAddForm({ restaurantId: "", name: "", price: "", description: "" })
    setShowAddModal(true)
    if (addRestaurants.length) return
    try {
      const res = await adminAPI.getRestaurants({ limit: 1000 })
      const list = res?.data?.data?.restaurants || []
      setAddRestaurants(
        list
          .filter((r) => r?.status === "approved")
          .map((r) => ({ id: String(r._id || r.id), name: r.restaurantName || r.name || "Restaurant" }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      )
    } catch {
      toast.error("Could not load restaurants")
    }
  }

  const handleCreate = async () => {
    const price = Number(addForm.price)
    if (!addForm.restaurantId) return toast.error("Pick a restaurant")
    if (!addForm.name.trim()) return toast.error("Name is required")
    if (addForm.price === "" || !Number.isFinite(price) || price < 0) return toast.error("Enter a valid price")
    try {
      setSubmittingAction(true)
      await adminAPI.createRestaurantAddon({
        restaurantId: addForm.restaurantId,
        name: addForm.name.trim(),
        price,
        description: addForm.description.trim(),
      })
      toast.success("Add-on created")
      setShowAddModal(false)
      setRefreshKey((k) => k + 1)
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to create add-on")
    } finally {
      setSubmittingAction(false)
    }
  }

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-6">
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Restaurant add-ons</h1>
            <div className="text-sm text-slate-500 mt-1">Manage add-ons submitted by restaurants, or add one for a restaurant yourself.</div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              Add add-on
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setStatusFilter(tab.value)}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                statusFilter === tab.value
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="relative w-full sm:w-96">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search add-ons or restaurant..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-400 focus:border-slate-400"
            />
          </div>
          <div className="text-sm text-slate-600">
            Showing <span className="font-semibold">{countLabel}</span>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  SL
                </th>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Image
                </th>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Name
                </th>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Restaurant
                </th>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Price
                </th>
                <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Status
                </th>
                <th className="px-6 py-4 text-center text-[10px] font-bold text-slate-700 uppercase tracking-wider">
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-20 text-center">
                    <div className="flex flex-col items-center justify-center">
                      <Loader2 className="w-8 h-8 animate-spin text-blue-600 mb-2" />
                      <p className="text-sm text-slate-500">Loading add-ons...</p>
                    </div>
                  </td>
                </tr>
              ) : filteredAddons.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-20 text-center">
                    <div className="flex flex-col items-center justify-center">
                      <p className="text-lg font-semibold text-slate-700 mb-1">No Data Found</p>
                      <p className="text-sm text-slate-500">No add-ons match your search</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredAddons.map((addon, index) => (
                  <tr key={String(addon.id || addon._id)} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="text-sm font-medium text-slate-700">{index + 1}</span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-100 flex items-center justify-center">
                        <img
                          src={getAddonImage(addon)}
                          alt={getAddonTitle(addon)}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            e.target.src = PLACEHOLDER_40
                          }}
                        />
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex flex-col">
                        <span className="text-sm font-medium text-slate-900">{getAddonTitle(addon)}</span>
                        <span className="text-xs text-slate-500">ID #{formatAddonId(addon.id || addon._id)}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex flex-col">
                        <span className="text-sm text-slate-900">{addon?.restaurant?.name || "-"}</span>
                        {addon?.restaurant?.ownerPhone ? (
                          <span className="text-xs text-slate-500">{addon.restaurant.ownerPhone}</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="text-sm font-medium text-slate-900">
                        ₹{Number(addon?.draft?.price ?? addon?.price ?? 0).toFixed(2)}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {(() => {
                        const status = String(addon?.approvalStatus || "pending").toLowerCase()
                        return (
                          <span
                            className={`inline-block rounded-full border px-2.5 py-1 text-[11px] font-semibold capitalize ${
                              STATUS_BADGE[status] || "bg-slate-50 text-slate-600 border-slate-200"
                            }`}
                            title={status === "rejected" ? addon?.rejectionReason || "" : undefined}
                          >
                            {status}
                          </span>
                        )
                      })()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-center">
                      <div className="flex items-center justify-center gap-2 flex-wrap">
                        {String(addon?.approvalStatus || "").toLowerCase() === "pending" && (
                          <>
                            <button
                              onClick={() => handleApprove(addon)}
                              disabled={submittingAction}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                            >
                              <Check className="w-4 h-4" />
                              Approve
                            </button>
                            <button
                              onClick={() => handleReject(addon)}
                              disabled={submittingAction}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
                            >
                              <X className="w-4 h-4" />
                              Reject
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => handleViewDetails(addon)}
                          className="p-1.5 rounded text-blue-600 hover:bg-blue-50 transition-colors"
                          title="View"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleEdit(addon)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                          Edit
                        </button>
                        <button
                          onClick={() => handleDelete(addon)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog open={showDetailModal} onOpenChange={setShowDetailModal}>
        <DialogContent aria-describedby={undefined} className="max-w-xl p-0 overflow-hidden">
          <DialogHeader className="px-6 py-4 border-b border-slate-200 bg-slate-50">
            <DialogTitle className="text-lg font-semibold text-slate-900">Add-on Details</DialogTitle>
          </DialogHeader>
          {selectedAddon && (
            <div className="p-6 space-y-5">
              <div className="flex items-center gap-4">
                <img
                  src={getAddonImage(selectedAddon)}
                  alt={getAddonTitle(selectedAddon)}
                  className="w-20 h-20 rounded-xl object-cover border border-slate-200"
                  onError={(e) => {
                    e.target.src = PLACEHOLDER_64
                  }}
                />
                <div>
                  <p className="text-lg font-semibold text-slate-900">{getAddonTitle(selectedAddon)}</p>
                  <p className="text-sm text-slate-500 mt-0.5">
                    ID #{formatAddonId(selectedAddon.id || selectedAddon._id)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 text-sm bg-slate-50 border border-slate-200 rounded-lg p-4">
                <p>
                  <span className="font-semibold text-slate-700">Restaurant:</span>{" "}
                  <span className="text-slate-900">{selectedAddon?.restaurant?.name || "-"}</span>
                </p>
                <p>
                  <span className="font-semibold text-slate-700">Price:</span>{" "}
                  <span className="text-slate-900">₹{Number(selectedAddon?.draft?.price ?? 0).toFixed(2)}</span>
                </p>
                <p>
                  <span className="font-semibold text-slate-700">Available:</span>{" "}
                  <span className="text-slate-900">{selectedAddon?.isAvailable ? "Yes" : "No"}</span>
                </p>
              </div>

              {selectedAddon?.draft?.description ? (
                <p className="text-sm text-slate-700 leading-relaxed">
                  <span className="font-semibold text-slate-800">Description:</span> {selectedAddon.draft.description}
                </p>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showAddModal} onOpenChange={setShowAddModal}>
        <DialogContent aria-describedby={undefined} className="max-w-md p-0 overflow-hidden">
          <DialogHeader className="px-6 py-4 border-b border-slate-200 bg-slate-50">
            <DialogTitle>Add add-on</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 px-6 py-5">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Restaurant</label>
              <select
                value={addForm.restaurantId}
                onChange={(e) => setAddForm((f) => ({ ...f, restaurantId: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-slate-900"
              >
                <option value="">Select a restaurant</option>
                {addRestaurants.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Name</label>
              <input
                value={addForm.name}
                onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Extra cheese"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-slate-900"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Price (₹)</label>
              <input
                type="number"
                min="0"
                value={addForm.price}
                onChange={(e) => setAddForm((f) => ({ ...f, price: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-slate-900"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700">Description (optional)</label>
              <input
                value={addForm.description}
                onChange={(e) => setAddForm((f) => ({ ...f, description: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-slate-900"
              />
            </div>
            <p className="text-xs text-slate-500">An add-on you create goes live straight away; it needs no approval.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" disabled={submittingAction} onClick={handleCreate} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60">
                {submittingAction ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Create
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showEditModal} onOpenChange={setShowEditModal}>
        <DialogContent aria-describedby={undefined} className="max-w-md p-0 overflow-hidden">
          <DialogHeader className="px-6 py-4 border-b border-slate-200 bg-slate-50">
            <DialogTitle className="text-lg font-semibold text-slate-900">Edit Add-on</DialogTitle>
          </DialogHeader>
          <div className="p-6 space-y-4">
            <div className="flex items-start gap-3">
              {editImagePreview ? (
                <img
                  src={editImagePreview}
                  alt="Preview"
                  className="w-16 h-16 rounded-md object-cover border"
                  onError={(e) => (e.target.style.display = "none")}
                />
              ) : (
                <div className="w-16 h-16 rounded-md border border-dashed border-slate-300 flex items-center justify-center text-xs text-slate-500">
                  No image
                </div>
              )}
              <div className="flex-1">
                <label className="block text-sm font-medium text-slate-700 mb-1">Change Image</label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    const preview = URL.createObjectURL(file)
                    setEditImageFile(file)
                    setEditImagePreview(preview)
                  }}
                  className="text-sm"
                />
                <p className="text-xs text-slate-500">{IMAGE_SIZES.addon} Up to 5 MB.</p>
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Name</label>
              <input
                type="text"
                value={editForm.name}
                onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Price</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={editForm.price}
                onChange={(e) => setEditForm((prev) => ({ ...prev, price: e.target.value }))}
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={3}
                value={editForm.description}
                onChange={(e) => setEditForm((prev) => ({ ...prev, description: e.target.value }))}
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch
                checked={editForm.isAvailable}
                onCheckedChange={(checked) => setEditForm((prev) => ({ ...prev, isAvailable: checked }))}
              />
              <span className="text-sm text-slate-700">Available</span>
            </div>
          </div>
          <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowEditModal(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveEdit}
              disabled={submittingAction}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submittingAction ? "Saving..." : "Save"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmModal
        open={Boolean(pendingDelete)}
        tone="danger"
        icon="trash"
        title="Delete add-on?"
        message="This action cannot be undone."
        confirmText="Yes, delete"
        loadingText="Deleting..."
        loading={submittingAction}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

    </div>
  )
}


