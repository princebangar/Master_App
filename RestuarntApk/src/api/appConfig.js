import { publicApi } from './client';

export const fetchAppConfig = () => publicApi('/partner-app/config');
export const fetchLegal = kind => publicApi(`/partner-app/legal/${kind}`);
