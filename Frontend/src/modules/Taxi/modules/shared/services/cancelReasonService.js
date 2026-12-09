import api from '../../../shared/api/axiosInstance';

export const adminCancelReasonService = {
  list: () => api.get('/admin/cancel-reasons'),
  create: (payload) => api.post('/admin/cancel-reasons', payload),
  update: (id, payload) => api.patch(`/admin/cancel-reasons/${encodeURIComponent(id)}`, payload),
  remove: (id) => api.delete(`/admin/cancel-reasons/${encodeURIComponent(id)}`),
};
