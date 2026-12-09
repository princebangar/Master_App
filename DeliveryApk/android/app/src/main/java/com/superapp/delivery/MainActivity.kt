package com.superapp.delivery

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    openedByDeliveryAlert(intent)
  }

  // The app is already open (or in the background) and a new request's full-screen alert opens it again.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    openedByDeliveryAlert(intent)
  }

  /**
   * A delivery request's alert opened the app: show it over the lock screen and light the screen, and hand the request to the screen.
   * It stays over the lock screen only for this visit (see onStop), so the rider's data is never left open on a locked phone.
   */
  private fun openedByDeliveryAlert(i: Intent?) {
    val alert = i?.getStringExtra(DeliveryAlerts.EXTRA_ALERT) ?: return
    DeliveryAlertStore.add(alert)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    DeliveryAlertModule.emitPending(alert)
    i.removeExtra(DeliveryAlerts.EXTRA_ALERT)
  }

  override fun onResume() {
    super.onResume()
    DeliveryAlerts.appVisible = true
    DeliveryOverlay.hide() // the app shows the requests itself
  }

  override fun onPause() {
    DeliveryAlerts.appVisible = false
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
  override fun getMainComponentName(): String = "DeliveryPartnerApp"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
