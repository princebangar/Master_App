import React, { useContext, useMemo } from 'react';
import { ThemeContext, lightPalette } from '../context/ThemeContext';
import { PaperThemeProvider } from './PaperTheme';

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ');

/**
 * Everything inside is drawn in the LIGHT theme, whatever the phone or the partner chose (sign-in, sign-up and every form on the way to the app).
 * The admin's brand colour still applies.
 */
export default function ForceLight({ children }) {
  const ctx = useContext(ThemeContext);
  const value = useMemo(() => {
    if (!ctx || !ctx.isDark) return ctx;
    return {
      ...ctx,
      isDark: false,
      mode: 'light',
      colors: {
        ...lightPalette,
        primary: ctx.accent.color,
        primaryDark: ctx.accent.dark,
        primaryLight: ctx.accent.light,
        primaryGlow: `rgba(${rgb(ctx.accent.color)}, 0.25)`,
      },
    };
  }, [ctx]);
  // The SAME tree whether the theme is light or dark: a screen that switches the theme while it is open (the home-services sign-up follows the phone's
  // theme) must not make React rebuild everything below, which would throw away what the partner already typed and send them back to the login.
  // The Material controls read the theme again, so they get a provider of their own.
  return (
    <ThemeContext.Provider value={value}>
      <PaperThemeProvider>{children}</PaperThemeProvider>
    </ThemeContext.Provider>
  );
}
