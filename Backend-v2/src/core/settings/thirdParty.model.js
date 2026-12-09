import mongoose from 'mongoose';

/**
 * The third-party settings document the admin panel writes (Firebase, maps, mail, SMS, payment,
 * notification channels). ONE document (scope 'default'). The model name and the collection
 * (`taxiadminthirdpartysettings`, what Mongoose derived for it) match the live data, which is why it
 * is called "Taxi..." even though every vertical reads it.
 */
const schema = new mongoose.Schema(
    {
        scope: { type: String, required: true, unique: true, default: 'default' },
        firebase: { type: mongoose.Schema.Types.Mixed, default: {} },
        map_apis: { type: mongoose.Schema.Types.Mixed, default: {} },
        mail: { type: mongoose.Schema.Types.Mixed, default: {} },
        sms: { type: mongoose.Schema.Types.Mixed, default: {} },
        payment: { type: mongoose.Schema.Types.Mixed, default: {} },
        notification_channels: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    { collection: 'taxiadminthirdpartysettings', timestamps: true, minimize: false },
);

export const ThirdPartySetting = mongoose.models.TaxiAdminThirdPartySetting
    || mongoose.model('TaxiAdminThirdPartySetting', schema);
