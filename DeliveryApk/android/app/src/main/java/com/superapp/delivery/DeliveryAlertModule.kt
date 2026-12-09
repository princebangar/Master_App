package com.superapp.delivery

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager

/**
 * The bridge between the rider app's screens (JavaScript) and the phone's ringer and full-screen alert (native).
 * JavaScript asks for what arrived while it was not running (`consume`), stops the ring once the request is answered, and checks / opens the
 * "full-screen alerts" permission. A new request while the app is running comes as the `deliveryAlert` event.
 */
class DeliveryAlertModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName() = "DeliveryAlert"

  override fun initialize() {
    current = this
  }

  override fun invalidate() {
    if (current === this) current = null
    super.invalidate()
  }

  /** The requests that arrived since the last call, as a JSON array string, or null. */
  @ReactMethod
  fun consume(promise: Promise) {
    promise.resolve(DeliveryAlertStore.takeAll())
  }

  @ReactMethod
  fun startRinging(maxMs: Double, ride: Boolean) {
    DeliveryRinger.start(reactContext, if (maxMs > 0) maxMs.toLong() else 60_000L, ride)
  }

  /** Stops the ring and takes the request notification away. */
  @ReactMethod
  fun stopRinging() {
    DeliveryAlerts.dismiss(reactContext)
  }

  /** Sign-in / sign-out: a request push rings only while a rider is signed in (see DeliveryMessagingService). Signing out also takes any ring down. */
  @ReactMethod
  fun setSignedIn(on: Boolean) {
    DeliveryAlertStore.setSignedIn(reactContext, on)
    if (!on) { DeliveryAlerts.dismiss(reactContext); DeliveryAlertStore.takeAll() } // requests kept for this rider are not handed to the next one
  }

  /** The requests of one kind ('order' or 'ride') are over; the other kind's card and ring are left alone. */
  @ReactMethod
  fun dismissKind(kind: String, quiet: Boolean) {
    DeliveryAlerts.dismissKind(reactContext, kind, quiet)
  }

  /** The API address (e.g. http://host/api/v1), kept for the request card, which may have to talk to the server with the app closed. */
  @ReactMethod
  fun setApiBase(url: String) {
    reactContext.getSharedPreferences("delivery_api", Context.MODE_PRIVATE).edit().putString("base", url).apply()
  }

  /** The link to the ring the admin chose ('' = none): the phone keeps its own copy so it rings with the app closed. */
  @ReactMethod
  fun setSoundUrl(url: String) {
    DeliveryRingSound.sync(reactContext, url)
  }

  /** On duty: the background location service sends the position with these tokens (a JSON array), every `idleMs` while standing still. */
  @ReactMethod
  fun startSharing(tokens: String, apiBase: String, idleMs: Double) {
    LocationShareService.start(reactContext, tokens, apiBase, idleMs.toLong())
  }

  @ReactMethod
  fun stopSharing() {
    LocationShareService.stop(reactContext)
  }

  /**
   * Whether this phone is likely to stop the app when the screen goes off: { aggressive: a maker known to do it, frozenAt: when it was last
   * caught doing it (0 = never) }. The phone does not tell an app which battery choice its owner made.
   */
  @ReactMethod
  fun batteryState(promise: Promise) {
    val maker = (Build.MANUFACTURER ?: "").lowercase()
    val map = com.facebook.react.bridge.Arguments.createMap()
    map.putBoolean("aggressive", listOf("oppo", "realme", "oneplus", "vivo", "iqoo", "xiaomi", "redmi", "poco", "huawei", "honor").any { maker.contains(it) })
    map.putDouble("frozenAt", LocationShareService.frozenAt(reactContext).toDouble())
    promise.resolve(map)
  }

  /** This app's "App info" page: its battery choice ("Allow background activity" or the like) is one or two taps from there. */
  @ReactMethod
  fun openBatterySettings() {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${reactContext.packageName}"))
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { reactContext.startActivity(intent) } catch (e: Exception) { /* no settings screen to open */ }
  }

  /** The link to the taxi "Ride request ring" ('' = none). */
  @ReactMethod
  fun setRideSoundUrl(url: String) {
    DeliveryRingSound.sync(reactContext, url, true)
  }

  @ReactMethod
  fun isRinging(promise: Promise) {
    promise.resolve(DeliveryRinger.isRinging())
  }

  /** Whether the request card may float over other apps ("Display over other apps"). */
  @ReactMethod
  fun canDrawOverlays(promise: Promise) {
    promise.resolve(DeliveryOverlay.canShow(reactContext))
  }

  /**
   * As close to THIS app's "Display over other apps" switch as an app may go. Before Android 11 the ordinary request opens the switch itself.
   * From Android 11 it opens the list of every app (the switch page needs a system-only permission), so this app's "App info" page is opened
   * instead: "Display over other apps" is one tap from there, and the screens say so. The list is only the last resort.
   */
  @ReactMethod
  fun openOverlaySettings() {
    val me = Uri.parse("package:${reactContext.packageName}")
    val ordinary = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, me)
    val tries = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) listOf(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me),
        ordinary,
    ) else listOf(ordinary)
    for (intent in tries) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try { reactContext.startActivity(intent); return } catch (e: Exception) { /* not allowed or not there: the next one */ }
    }
  }

  /** Android 14+ lets the owner switch "full screen alerts" off for an app. Earlier versions always allow it. */
  @ReactMethod
  fun canUseFullScreenIntent(promise: Promise) {
    val ok = if (Build.VERSION.SDK_INT >= 34) {
      (reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).canUseFullScreenIntent()
    } else true
    promise.resolve(ok)
  }

  @ReactMethod
  fun openFullScreenSettings() {
    val intent = if (Build.VERSION.SDK_INT >= 34) {
      Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${reactContext.packageName}"))
    } else {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName)
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { reactContext.startActivity(intent) } catch (e: Exception) { /* no settings screen to open */ }
  }

  // Required by NativeEventEmitter.
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Double) {}

  private fun emit(json: String) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("deliveryAlert", json)
  }

  companion object {
    @Volatile private var current: DeliveryAlertModule? = null

    /** Tell the running app about a request now. Does nothing when the app's JavaScript is not running (it reads the store when it starts). */
    fun emitPending(json: String) {
      try { current?.emit(json) } catch (e: Exception) { /* the store still holds it */ }
    }
  }
}

class DeliveryAlertPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(DeliveryAlertModule(reactContext))
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
