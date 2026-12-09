import { uploadLimits } from '../../../../core/files/files.module.js';
import { createSettingsService } from './settings.service.js';
import { adminGuard } from './settings.guards.js';
import { createGeneralSettingsRouter, createIntegrationSettingsRouter, createUploadImageRouter } from './general.routes.js';
import { createLanguagesRouter, createCountriesAdminRouter, createCountriesPublicRouter, createPreferencesRouter } from './masters.routes.js';
import { createLandingAdminRouter, createLandingPublicRouter, createCommonSettingsRouter } from './landing.routes.js';
import { createOnboardingRouter } from './onboarding.routes.js';

/**
 * Taxi settings (Slice 1B). Paths are the ones the Taxi panel and apps already call, under /api/v1/taxi:
 *
 *   admin (sign-in + `taxi_*` permission, see each router):
 *     /admin/general-settings/:category    general, customize, transport-ride, bid-ride, wallet, tip
 *     /admin/integration-settings/{map,firebase}
 *     /admin/upload-image
 *     /admin/languages  /admin/countries  /admin/preferences
 *     /admin/landing-page/settings  (+ /header-footer)
 *   public:
 *     /on-boarding  /on-boarding-driver  /on-boarding-owner   (the panel's admin token also sees inactive slides)
 *     /countries    /common/settings    /common/landing-page/settings
 *
 * Settings keys. The dispatch and fare values live in the `general-settings` documents the panel edits (one place, no
 * second copy), and the rest of the backend reads them through `settingsService.transportRide() / bidRide() / wallet() /
 * tip()` (typed, clamped, cached 15 s). No keys were added to core/settings/registry.js: that store is for values that
 * can differ per zone or partner, and these pages are one global form; a registry key can be added later without
 * changing the pages.
 */
export const createSettingsMounts = ({ auth, limiters = {}, service = createSettingsService() } = {}) => {
    const guard = adminGuard(auth);
    const sensitive = limiters.sensitiveActionRateLimiter ? [limiters.sensitiveActionRateLimiter] : [];
    const limits = uploadLimits();
    return [
        { path: '/v1/taxi/admin/general-settings', handlers: [...guard, createGeneralSettingsRouter({ service })] },
        { path: '/v1/taxi/admin/integration-settings', handlers: [...guard, createIntegrationSettingsRouter()] },
        { path: '/v1/taxi/admin/upload-image', handlers: [...sensitive, ...guard, createUploadImageRouter({ service })] },
        { path: '/v1/taxi/admin/languages', handlers: [...guard, createLanguagesRouter()] },
        { path: '/v1/taxi/admin/countries', handlers: [...guard, createCountriesAdminRouter()] },
        { path: '/v1/taxi/admin/preferences', handlers: [...guard, createPreferencesRouter({ service, limits })] },
        { path: '/v1/taxi/admin/landing-page', handlers: [...guard, createLandingAdminRouter({ service })] },
        { path: '/v1/taxi/on-boarding', handlers: [createOnboardingRouter({ auth, audience: 'user' })] },
        { path: '/v1/taxi/on-boarding-driver', handlers: [createOnboardingRouter({ auth, audience: 'driver' })] },
        { path: '/v1/taxi/on-boarding-owner', handlers: [createOnboardingRouter({ auth, audience: 'owner' })] },
        { path: '/v1/taxi/countries', handlers: [createCountriesPublicRouter()] },
        { path: '/v1/taxi/common/settings', handlers: [createCommonSettingsRouter({ service })] },
        { path: '/v1/taxi/common/landing-page', handlers: [createLandingPublicRouter()] },
    ];
};

export { settingsService } from './settings.service.js';
