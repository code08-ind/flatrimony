import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { resizeFor } from '../profile/logic';

/**
 * FR-CHAT-02: a photo from the library (the system photo picker: no storage permission needed on
 * Android 13+), scaled down and saved as JPEG on the device; null when the member cancels. The API
 * re-encodes it and removes all metadata (EXIF, GPS) before the other member sees it.
 */
export async function pickChatPhoto(): Promise<string | null> {
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    quality: 1,
    exif: false,
  });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  const context = ImageManipulator.manipulate(asset.uri);
  const size = resizeFor(asset.width, asset.height);
  if (size) context.resize(size);
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
  return saved.uri;
}
