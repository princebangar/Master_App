import React, { useMemo, useState } from 'react';
import { Image, View } from 'react-native';
/**
 * Remote image with a soft placeholder while loading / on failure.
 * resizeMethod="resize": Android decodes the photo at the size it is drawn, not at its full size (a 1600 px photo in a 200 px card is
 * ~60x less memory). The failed state is cleared when the address changes, so a card that is reused for another dish tries its own photo.
 */
// a neutral grey that reads on both light and dark, so this component does not depend on the theme: a light/dark switch used to re-render
// every photo on the screen (hundreds) just to repaint this placeholder
const PLACEHOLDER = 'rgba(128, 128, 128, 0.18)';
function NetImage({ uri, style, resizeMode = 'cover', onLoad, instant = false }) {
  // the failure is remembered together with the address it belongs to, so a reused card tries its new photo in the same render (no extra pass, no flash of the grey block)
  const [failedUri, setFailedUri] = useState(null);
  const failed = !uri || failedUri === uri;
  const source = useMemo(() => ({ uri }), [uri]);
  if (failed) return <View style={[style, { backgroundColor: PLACEHOLDER }]} />;
  return (
    <Image
      source={source}
      style={[{ backgroundColor: PLACEHOLDER }, style]}
      resizeMode={resizeMode}
      resizeMethod="resize"
      fadeDuration={instant ? 0 : 150}
      onLoad={onLoad}
      onError={() => setFailedUri(uri)}
    />
  );
}
export default React.memo(NetImage);
