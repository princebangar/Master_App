package com.superapp.restaurant

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.ReactPackage
import com.facebook.react.uimanager.ViewManager

/**
 * The bridge between the order alert screen (JavaScript) and the phone's ringer and full-screen alert (native).
 * JavaScript asks for what arrived while it was not running (`consume`), starts and stops the ring, and tells the phone whether to ring.
 * A new alert while the app is running comes as the `orderAlert` event.
 */
class OrderAlertModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName() = "OrderAlert"

  override fun initialize() {
    current = this
  }

  override fun invalidate() {
    if (current === this) current = null
    super.invalidate()
  }

  /** The alerts that arrived since the last call, as a JSON array string, or null. */
  @ReactMethod
  fun consume(promise: Promise) {
    promise.resolve(OrderAlertStore.takeAll())
  }

  @ReactMethod
  fun startRinging(maxMs: Double) {
    OrderRinger.start(reactContext, if (maxMs > 0) maxMs.toLong() else 60_000L)
  }

  @ReactMethod
  fun stopRinging() {
    OrderAlerts.dismiss(reactContext)
  }

  /** Sign-in / sign-out: a request push rings only while someone is signed in (see OrderMessagingService). Signing out also takes any ring down. */
  @ReactMethod
  fun setSignedIn(on: Boolean) {
    OrderAlertStore.setSignedIn(reactContext, on)
    if (!on) { OrderAlerts.dismiss(reactContext); OrderAlertStore.takeAll() } // orders kept for this account are not handed to the next one
  }

  /** The link to the ring the admin chose in Master settings ('' = none): the phone keeps its own copy so it rings with the app closed. */
  @ReactMethod
  fun setSoundUrl(url: String) {
    OrderAlertStore.syncSound(reactContext, url)
  }

  @ReactMethod
  fun isRinging(promise: Promise) {
    promise.resolve(OrderRinger.isRinging())
  }

  @ReactMethod
  fun getRingEnabled(promise: Promise) {
    promise.resolve(OrderAlertStore.ringEnabled(reactContext))
  }

  @ReactMethod
  fun setRingEnabled(enabled: Boolean) {
    OrderAlertStore.setRingEnabled(reactContext, enabled)
    if (!enabled) OrderRinger.stop()
  }

  /** Online or on the way to a job (a home-services worker): the background location service sends the position with these tokens. */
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

  /** Whether the request card may float over other apps ("Display over other apps"). */
  @ReactMethod
  fun canDrawOverlays(promise: Promise) {
    promise.resolve(RequestOverlay.canShow(reactContext))
  }

  /**
   * As close to THIS app's "Display over other apps" switch as an app may go. Before Android 11 the ordinary request opens the switch itself.
   * From Android 11 it opens the "Display over other apps" list (the switch page needs a system-only permission): this app is one tap away
   * there. If the partner comes back without allowing it, the next try opens this app's "App info" page instead: an app installed from a file
   * can find the switch greyed out in the list on Android 13+, and App info is where "Allow restricted settings" lives.
   */
  @ReactMethod
  fun openOverlaySettings() {
    val me = Uri.parse("package:${reactContext.packageName}")
    val list = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, me)
    val appInfo = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me)
    val tries = when {
      Build.VERSION.SDK_INT < Build.VERSION_CODES.R -> listOf(list)
      overlayListShown -> listOf(appInfo, list)
      else -> listOf(list, appInfo)
    }
    overlayListShown = !overlayListShown // the two take turns while it is still off
    for (intent in tries) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try { reactContext.startActivity(intent); return } catch (e: Exception) { /* not there: the next one */ }
    }
  }

  private var overlayListShown = false

  /** What the floating card needs with no JavaScript running: the kind of business and the API address. */
  @ReactMethod
  fun setCardContext(business: String, apiBase: String) {
    OrderAlertStore.setContext(reactContext, business, apiBase)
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
    reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("orderAlert", json)
  }

  companion object {
    @Volatile private var current: OrderAlertModule? = null

    /** Tell the running app about an alert now. Does nothing when the app's JavaScript is not running (it reads the store when it starts). */
    fun emitPending(json: String) {
      try { current?.emit(json) } catch (e: Exception) { /* the store still holds it */ }
    }
  }
}

class OrderAlertPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(OrderAlertModule(reactContext))
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
