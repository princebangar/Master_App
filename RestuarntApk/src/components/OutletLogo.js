import React, { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import AppText from './AppText';
import { imageUri } from '../utils/imageUri';
import { fs, fw } from '../theme/typography';

const initials = name => String(name || 'RS').split(' ').filter(Boolean).map(n => n[0]).slice(0, 2).join('').toUpperCase();

/**
 * Outlet logo. The picture is centre-cropped to the square box, painted on a neutral
 * background while it loads, and swapped for the outlet's initials if it cannot be loaded.
 * `style` carries the size, radius and border (same as the old <Image style>).
 */
export default function OutletLogo({ logo, name, style, background, color = '#FFFFFF', textSize = fs.title }) {
  const uri = logo ? imageUri(logo) : '';
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [uri]);

  if (!uri || failed) {
    return (
      <View style={[style, { backgroundColor: background, alignItems: 'center', justifyContent: 'center' }]}>
        <AppText style={{ color, fontSize: textSize, fontWeight: fw.bold }}>{initials(name)}</AppText>
      </View>
    );
  }
  return (
    <View style={[style, { overflow: 'hidden', backgroundColor: '#FFFFFF' }]}>
      <Image
        source={{ uri }}
        style={{ width: '100%', height: '100%' }}
        resizeMode="cover"
        onError={() => setFailed(true)}
        accessibilityIgnoresInvertColors
        accessibilityLabel={name ? `${name} logo` : 'Outlet logo'}
      />
    </View>
  );
}
