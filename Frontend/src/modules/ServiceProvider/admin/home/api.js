import apiClient from "@/services/api/axios.js"

/*
 * Home-services admin API (/api/v1/services/admin). Every call carries the admin token (contextModule: "admin").
 * Money is rupees on the wire (the server stores paise). Plan: Backend-v2/docs/services-vertical-plan.md.
 */
const opts = { contextModule: "admin" }
const crud = (path) => ({
  list: (params = {}) => apiClient.get(`/services/admin/${path}`, { params, ...opts }),
  get: (id) => apiClient.get(`/services/admin/${path}/${String(id)}`, opts),
  create: (body) => apiClient.post(`/services/admin/${path}`, body ?? {}, opts),
  update: (id, body) => apiClient.patch(`/services/admin/${path}/${String(id)}`, body ?? {}, opts),
  remove: (id) => apiClient.delete(`/services/admin/${path}/${String(id)}`, opts),
})

export const svAdmin = {
  zones: crud("zones"),
  categories: crud("categories"),
  services: crud("services"),
  workers: {
    ...crud("workers"),
    approve: (id) => apiClient.post(`/services/admin/workers/${String(id)}/approve`, {}, opts),
    reject: (id, reason) => apiClient.post(`/services/admin/workers/${String(id)}/reject`, { reason }, opts),
    suspend: (id, reason) => apiClient.post(`/services/admin/workers/${String(id)}/suspend`, { reason }, opts),
    reactivate: (id) => apiClient.post(`/services/admin/workers/${String(id)}/reactivate`, {}, opts),
    approveDoc: (id, key) => apiClient.post(`/services/admin/workers/${String(id)}/documents/${encodeURIComponent(key)}/approve`, {}, opts),
    rejectDoc: (id, key, reason) => apiClient.post(`/services/admin/workers/${String(id)}/documents/${encodeURIComponent(key)}/reject`, { reason }, opts),
    setServices: (id, serviceIds) => apiClient.put(`/services/admin/workers/${String(id)}/services`, { serviceIds }, opts),
  },
  bookings: {
    list: (params = {}) => apiClient.get("/services/admin/bookings", { params, ...opts }),
    get: (id) => apiClient.get(`/services/admin/bookings/${String(id)}`, opts),
    cancel: (id, reason) => apiClient.post(`/services/admin/bookings/${String(id)}/cancel`, { reason }, opts),
    waiveFee: (id, reason) => apiClient.post(`/services/admin/bookings/${String(id)}/waive-fee`, { reason }, opts),
  },
  reviews: { list: (params = {}) => apiClient.get("/services/admin/reviews", { params, ...opts }) },
  finance: {
    summary: () => apiClient.get("/services/admin/finance/summary", opts),
    payouts: (params = {}) => apiClient.get("/services/admin/payouts", { params, ...opts }),
    approve: (id) => apiClient.post(`/services/admin/payouts/${String(id)}/approve`, {}, opts),
    process: (id, reference) => apiClient.post(`/services/admin/payouts/${String(id)}/process`, { reference }, opts),
    reject: (id, reason) => apiClient.post(`/services/admin/payouts/${String(id)}/reject`, { reason }, opts),
    deposit: (workerId, body) => apiClient.post(`/services/admin/workers/${String(workerId)}/cash-deposit`, body, opts),
  },
  customers: {
    list: (params = {}) => apiClient.get("/services/admin/customers", { params, ...opts }),
    get: (id) => apiClient.get(`/services/admin/customers/${String(id)}`, opts),
    block: (id, reason) => apiClient.post(`/services/admin/customers/${String(id)}/block`, { reason }, opts),
    unblock: (id) => apiClient.post(`/services/admin/customers/${String(id)}/unblock`, {}, opts),
  },
  // kind: bookings | revenue | workers | cancellations; params: { from, to } as YYYY-MM-DD (India time)
  report: (kind, params = {}) => apiClient.get(`/services/admin/reports/${kind}`, { params, ...opts }),
  tickets: {
    list: (params = {}) => apiClient.get("/services/admin/support/tickets", { params, ...opts }),
    get: (id) => apiClient.get(`/services/admin/support/tickets/${String(id)}`, opts),
    reply: (id, text, attachments = []) => apiClient.post(`/services/admin/support/tickets/${String(id)}/reply`, { text, attachments }, opts),
    assignees: () => apiClient.get("/services/admin/support/assignees", opts),
    assign: (id, adminId) => apiClient.put(`/services/admin/support/tickets/${String(id)}/assign`, { adminId: adminId || null }, opts),
    /** One photo for a message: POST /uploads/image, answers { data: { url } }. */
    upload: (file) => { const f = new FormData(); f.append("file", file); f.append("folder", "support"); return apiClient.post("/uploads/image", f, { ...opts, headers: { "Content-Type": "multipart/form-data" } }) },
    update: (id, body) => apiClient.patch(`/services/admin/support/tickets/${String(id)}`, body ?? {}, opts),
  },
  getSettings: () => apiClient.get("/services/admin/settings", opts),
  saveSettings: (body) => apiClient.patch("/services/admin/settings", body ?? {}, opts),
}

export const apiError = (err, fallback) => err?.response?.data?.message || fallback
