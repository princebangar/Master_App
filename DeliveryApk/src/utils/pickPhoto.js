import { Alert } from '../components/AppAlert';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { errorText } from './errorText';
import { ensureCameraPermission, CAMERA_DENIED } from './cameraPermission';

/**
 * Take or choose one photo. Resolves to { uri, name, type } (what FormData wants), or null when the rider backs out.
 * `source`: 'camera' | 'gallery'. Photos are shrunk before upload; the server converts every image to WebP.
 */
export async function pickPhoto(source = 'camera') {
  const opts = { mediaType: 'photo', quality: 0.7, maxWidth: 1600, maxHeight: 1600, includeBase64: false, saveToPhotos: false };
  try {
    if (source === 'camera' && !(await ensureCameraPermission())) {
      Alert.alert('Camera not allowed', CAMERA_DENIED);
      return null;
    }
    const r = source === 'camera' ? await launchCamera({ ...opts, cameraType: 'back' }) : await launchImageLibrary({ ...opts, selectionLimit: 1 });
    if (r.didCancel) return null;
    if (r.errorCode) {
      Alert.alert(r.errorCode === 'camera_unavailable' ? 'Camera not available' : 'Could not add photo', r.errorMessage || 'Please try again.');
      return null;
    }
    const a = r.assets?.[0];
    if (!a?.uri) return null;
    return { uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, type: a.type || 'image/jpeg' };
  } catch (e) {
    Alert.alert('Could not add photo', errorText(e, 'Please try again.'));
    return null;
  }
}

/**
 * Take or choose one photo and return it as a data URL (what the taxi driver documents API takes): { uri, dataUrl }, or null when the
 * rider backs out. Photos are shrunk first (about 1200 px) so a document stays well under the server's size limit.
 */
export async function pickPhotoDataUrl(source = 'camera') {
  const opts = { mediaType: 'photo', quality: 0.6, maxWidth: 1200, maxHeight: 1200, includeBase64: true, saveToPhotos: false };
  try {
    if (source === 'camera' && !(await ensureCameraPermission())) {
      Alert.alert('Camera not allowed', CAMERA_DENIED);
      return null;
    }
    const r = source === 'camera' ? await launchCamera({ ...opts, cameraType: 'back' }) : await launchImageLibrary({ ...opts, selectionLimit: 1 });
    if (r.didCancel) return null;
    if (r.errorCode) {
      Alert.alert(r.errorCode === 'camera_unavailable' ? 'Camera not available' : 'Could not add photo', r.errorMessage || 'Please try again.');
      return null;
    }
    const a = r.assets?.[0];
    if (!a?.uri || !a.base64) return null;
    return { uri: a.uri, dataUrl: `data:${a.type || 'image/jpeg'};base64,${a.base64}` };
  } catch (e) {
    Alert.alert('Could not add photo', errorText(e, 'Please try again.'));
    return null;
  }
}
