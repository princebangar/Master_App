package com.superapp.restaurant

import android.content.Context
import android.content.res.Configuration

/**
 * The app draws its text at one fixed size, whatever "Font size" the phone is set to in Settings.
 * 1.0 is the size the screens were designed for; a little above it makes the text easier to read.
 * Change this one number to make every piece of text in the app larger or smaller.
 */
object FontScaleLock {
  const val APP_FONT_SCALE = 1.1f

  /** The same context, but with the font scale fixed. Used by the Application and the Activity. */
  fun wrap(base: Context): Context {
    val config = Configuration(base.resources.configuration)
    config.fontScale = APP_FONT_SCALE
    return base.createConfigurationContext(config)
  }
}
