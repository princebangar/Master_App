import { defineModule } from '../../platform/modules/defineModule.js';
import { createDeveloperMounts } from './developer.routes.js';

export const developerModule = defineModule({
    name: 'developer',
    mounts: (ctx) => createDeveloperMounts(ctx),
});
