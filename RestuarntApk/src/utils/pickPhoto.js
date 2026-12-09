import { Alert } from '../components/AppAlert';
import ImageCropPicker from 'react-native-image-crop-picker';

// Opens the camera or gallery, then the cropper. Resolves to { uri, fileName, type }
// (the same shape the upload code already sends), or null when the user backs out.
export async function pickPhoto(source, { width = 1600, height = 1200 } = {}) {
  const opts = {
    mediaType: 'photo',
    cropping: true,
    freeStyleCropEnabled: true,
    width,
    height,
    compressImageMaxWidth: 1600,
    compressImageMaxHeight: 1600,
    compressImageQuality: 0.7,
    cropperToolbarTitle: 'Crop photo',
    cropperChooseText: 'Done',
    cropperCancelText: 'Cancel',
  };
  try {
    const img = source === 'camera' ? await ImageCropPicker.openCamera(opts) : await ImageCropPicker.openPicker(opts);
    if (!img?.path) return null;
    const ext = img.mime === 'image/png' ? 'png' : 'jpg';
    return { uri: img.path, fileName: `photo-${Date.now()}.${ext}`, type: img.mime || 'image/jpeg' };
  } catch (e) {
    if (e?.code === 'E_PICKER_CANCELLED') return null;
    if (e?.code === 'E_NO_CAMERA_PERMISSION' || e?.code === 'E_NO_LIBRARY_PERMISSION') {
      Alert.alert('Permission needed', `Allow ${source === 'camera' ? 'camera' : 'photos'} access in Settings to add a photo.`);
      return null;
    }
    Alert.alert('Could not add photo', e?.message || 'Please try again.');
    return null;
  }
}
