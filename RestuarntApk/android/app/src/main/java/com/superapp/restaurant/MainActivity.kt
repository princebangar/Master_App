package com.superapp.restaurant

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun attachBaseContext(newBase: Context) {
    super.attachBaseContext(FontScaleLock.wrap(newBase))
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    openedByOrderAlert(intent)
  }

  // The app is already open (or in the background) and a new order's full-screen alert opens it again.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    openedByOrderAlert(intent)
  }

  /**
   * An order alert opened the app: show it over the lock screen and light the screen, and hand the order to the screen.
   * It stays over the lock screen only for this visit (see onStop), so the partner's data is never left open on a locked phone.
   */
  private fun openedByOrderAlert(i: Intent?) {
    val alert = i?.getStringExtra(OrderAlerts.EXTRA_ALERT) ?: return
    OrderAlertStore.add(alert)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    OrderAlertModule.emitPending(alert)
    i.removeExtra(OrderAlerts.EXTRA_ALERT)
  }

  override fun onResume() {
    super.onResume()
    OrderAlerts.appVisible = true
    RequestOverlay.hide() // the app shows the requests itself
  }

  override fun onPause() {
    OrderAlerts.appVisible = false
    super.onPause()
  }

  override fun onStop() {
    super.onStop()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(false)
      setTurnScreenOn(false)
    }
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "RestaurantApp"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}

