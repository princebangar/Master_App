package com.superapp.delivery

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Sends the phone's position to the server while the partner is on duty, whatever is on the screen: the app, Google Maps, WhatsApp, or nothing
 * (screen off). It reads the GPS itself and posts it itself (POST /location with the account's location tokens, see Backend-v2
 * core/tracking/locationSharing.js), because React Native's timers stop when the app leaves the screen.
 *
 *   moving      a new place is sent every few seconds
 *   standing    "still here" is sent every `idleMs`, so the server does not think the partner has gone
 *   honesty     every fix goes with its age; a fix older than a minute is not sent at all
 *   the end     the server answers how many accounts still want positions; at none (offline, signed out, suspended) the service stops
 *
 * The ongoing notification is what keeps Android from stopping it, and says plainly when the location is switched off. Started from the app
 * while it is on screen ("while using the app" permission is enough); if Android restarts it and refuses, the app starts it again when opened.
 */
class LocationShareService : Service(), LocationListener {
  private val handler = Handler(Looper.getMainLooper())
  private val network = Executors.newSingleThreadExecutor()
  private var manager: LocationManager? = null
  private var wake: PowerManager.WakeLock? = null
  private var best: Location? = null
  private var sentPlace: Location? = null
  private var sentAt = 0L
  @Volatile private var sending = false
  private var listening = false
  private var shownText = ""

  private var tickedAt = 0L

  private val tick = object : Runnable {
    override fun run() {
      // The tick runs every few seconds. A long hole means the phone itself stopped the app (battery saving froze it): remember when, so the
      // app can tell the partner to allow it to run in the background.
      val now = SystemClock.elapsedRealtime()
      if (tickedAt > 0 && now - tickedAt > FROZEN_MS) getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("frozenAt", System.currentTimeMillis()).apply()
      tickedAt = now
      sendIfDue()
      handler.postDelayed(this, TICK_MS)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val ok = goForeground(TEXT_ON)
    if (!ok || tokens().length() == 0) { stopSelf(); return START_NOT_STICKY }
    if (!listening) listen()
    if (wake == null) {
      wake = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:location").apply { setReferenceCounted(false); acquire() }
    }
    handler.removeCallbacks(tick)
    tickedAt = 0L
    handler.post(tick)
    return START_STICKY
  }

  private fun listen() {
    val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
    manager = lm
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
        && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) { show(TEXT_NO_PERMISSION); return }
    for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
      try {
        if (lm.allProviders.contains(provider)) {
          lm.requestLocationUpdates(provider, 4000L, 0f, this, Looper.getMainLooper())
          listening = true
        }
      } catch (e: SecurityException) { show(TEXT_NO_PERMISSION) } catch (e: Exception) { /* this provider is not usable */ }
    }
  }

  override fun onLocationChanged(location: Location) {
    val now = best
    // a satellite fix wins; a network fix is taken when there is nothing recent or it is the sharper one
    if (now == null || location.provider == LocationManager.GPS_PROVIDER || ageOf(now) > 15_000L || location.accuracy <= now.accuracy) best = location
  }

  // needed on Android versions before 11
  override fun onProviderEnabled(provider: String) {}
  override fun onProviderDisabled(provider: String) {}
  @Deprecated("Deprecated in Java")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

  private fun ageOf(l: Location) = (SystemClock.elapsedRealtimeNanos() - l.elapsedRealtimeNanos) / 1_000_000L

  private fun sendIfDue() {
    if (!listening) { listen(); if (!listening) return }
    val lm = manager ?: return
    val on = try { lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) } catch (e: Exception) { true }
    val fix = best
    if (!on) { show(TEXT_OFF); return }
    if (fix == null || ageOf(fix) > MAX_AGE_MS) { show(TEXT_WAITING); return }
    show(TEXT_ON)
    val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val idleMs = prefs.getLong("idleMs", 25_000L)
    val since = SystemClock.elapsedRealtime() - sentAt
    val moved = sentPlace?.let { fix.distanceTo(it) >= MOVED_M } ?: true
    if (sending || !(since >= idleMs - TICK_MS / 2 || (moved && since >= MOVING_MS - 500))) return
    val base = prefs.getString("base", null) ?: return
    val body = JSONObject().put("tokens", tokens()).put("latitude", fix.latitude).put("longitude", fix.longitude).put("ageMs", ageOf(fix).coerceAtLeast(0L))
    if (fix.hasAccuracy()) body.put("accuracy", fix.accuracy.toDouble())
    if (fix.hasBearing()) body.put("heading", fix.bearing.toDouble().coerceIn(0.0, 360.0))
    if (fix.hasSpeed()) body.put("speed", fix.speed.toDouble().coerceIn(0.0, 200.0))
    sending = true
    network.execute { post(base, body.toString(), fix) }
  }

  /** Only the newest fix is ever sent: one that fails is not queued, the next tick sends where the partner is then. */
  private fun post(base: String, body: String, fix: Location) {
    try {
      val conn = java.net.URL(base.trimEnd('/') + "/location").openConnection() as java.net.HttpURLConnection
      conn.requestMethod = "POST"; conn.connectTimeout = 8000; conn.readTimeout = 8000; conn.doOutput = true
      conn.setRequestProperty("Content-Type", "application/json")
      conn.outputStream.use { it.write(body.toByteArray()) }
      val code = conn.responseCode
      if (code in 200..299) {
        val active = JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optJSONObject("data")?.optInt("active", 1) ?: 1
        handler.post { sentAt = SystemClock.elapsedRealtime(); sentPlace = fix; if (active == 0) end() }
      } else if (code == 401) {
        handler.post { end() } // the tokens ran out: the app gets new ones the next time it is opened
      }
      conn.disconnect()
    } catch (e: Exception) { /* no connection: tried again on the next tick */ } finally { sending = false }
  }

  private fun tokens(): JSONArray = try { JSONArray(getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("tokens", "[]")) } catch (e: Exception) { JSONArray() }

  private fun end() {
    getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("tokens").apply()
    stopSelf()
  }

  private fun notification(text: String): Notification {
    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL_ID) else @Suppress("DEPRECATION") Notification.Builder(this)
    return builder.setSmallIcon(R.drawable.ic_stat_order).setContentTitle("You are online").setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open).build()
  }

  private fun goForeground(text: String): Boolean {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL_ID) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Online status", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shown while you are online and your location is shared"
        setShowBadge(false)
      })
    }
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTIFICATION_ID, notification(text), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
      else startForeground(NOTIFICATION_ID, notification(text))
      shownText = text
      true
    } catch (e: Exception) { false } // refused (no location permission, or started from the background)
  }

  private fun show(text: String) {
    if (text == shownText) return
    shownText = text
    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, notification(text))
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    try { manager?.removeUpdates(this) } catch (e: Exception) { /* not listening */ }
    try { wake?.release() } catch (e: Exception) { /* not held */ }
    wake = null
    network.shutdown()
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL_ID = "driver_online_v1"
    private const val NOTIFICATION_ID = 7421
    private const val PREFS = "location_share"
    private const val TICK_MS = 5_000L
    private const val FROZEN_MS = 60_000L

    /** When the phone last froze this app while on duty (ms since 1970), 0 = never seen. */
    fun frozenAt(ctx: Context): Long = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("frozenAt", 0L)
    private const val MOVING_MS = 5_000L
    private const val MOVED_M = 15f
    private const val MAX_AGE_MS = 60_000L
    private const val TEXT_ON = "Your location is shared so requests can reach you."
    private const val TEXT_WAITING = "Waiting for GPS. Requests may not reach you."
    private const val TEXT_OFF = "Location is OFF. Turn it on to get requests."
    private const val TEXT_NO_PERMISSION = "Location is not allowed. Open the app and allow it."

    /** `tokens`: a JSON array of location tokens. Calling it again just hands over the newest ones. */
    fun start(ctx: Context, tokens: String, apiBase: String, idleMs: Long) {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("tokens", tokens).putString("base", apiBase).putLong("idleMs", idleMs.coerceIn(10_000L, 120_000L)).apply()
      try {
        val i = Intent(ctx, LocationShareService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
      } catch (e: Exception) { /* not allowed right now (app in the background): the app asks again when it is on screen */ }
    }

    fun stop(ctx: Context) {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("tokens").apply()
      try { ctx.stopService(Intent(ctx, LocationShareService::class.java)) } catch (e: Exception) { /* not running */ }
    }
  }
}
