package com.userapp

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.common.assets.ReactFontManager

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          add(SpeechSearchPackage()) // voice search (the phone's own speech recogniser)
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // App font: res/font/plus_jakarta_sans.xml, used from JS as fontFamily "PlusJakartaSans"
    ReactFontManager.getInstance().addCustomFont(this, "PlusJakartaSans", R.font.plus_jakarta_sans)
    loadReactNative(this)
  }
}
