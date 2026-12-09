import { PermissionsAndroid, Platform } from 'react-native';

/**
 * The app lists the camera in its manifest, so Android also wants the app to ask the person at the moment it opens the camera. The photo library
 * refuses to open the camera otherwise ("This library does not require Manifest.permission.CAMERA ..."). true = the camera may be used.
 */
export async function ensureCameraPermission() {
  if (Platform.OS !== 'android') return true;
  try {
    const g = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
      title: 'Camera access',
      message: 'Allow the camera to take a photo of your document or profile.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not now',
    });
    return g === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}
export const CAMERA_DENIED = 'Allow the camera in your phone settings (Apps > this app > Permissions) to take a photo, or choose one from your gallery.';
