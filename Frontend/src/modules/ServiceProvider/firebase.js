/**
 * Firebase Configuration
 * Initialize Firebase for push notifications
 */

import { initializeApp } from 'firebase/app';
import { getMessaging, getToken, onMessage } from 'firebase/messaging';
import { getDatabase } from 'firebase/database';
import { firebaseConfigFromEnv, loadRuntimeEnv } from '@/config/runtimeEnv';


// Initialize Firebase once the keys have arrived from the backend (the exports below are live bindings)
let app;
let messaging;
let db;

loadRuntimeEnv().then(() => {
  const firebaseConfig = firebaseConfigFromEnv();
  try {
    if (firebaseConfig.projectId) {
      app = initializeApp(firebaseConfig);

      try {
        db = getDatabase(app);
      } catch (dbErr) {
        console.error('❌ Firebase DB initialization failed:', dbErr);
      }

      try {
        messaging = getMessaging(app);
        console.log('✅ Firebase Messaging initialized successfully');
      } catch (msgErr) {
        console.warn('⚠️ Firebase Messaging unsupported or blocked in this context:', msgErr?.message || msgErr);
      }

      console.log('✅ Firebase initialized successfully');
    } else {
      console.warn('⚠️ Firebase initialization skipped: Firebase keys are not set');
    }
  } catch (error) {
    console.error('❌ Firebase initialization failed:', error);
  }
});

export { app, messaging, db, getToken, onMessage };

