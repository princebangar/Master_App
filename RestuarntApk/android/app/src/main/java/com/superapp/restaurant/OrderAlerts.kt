package com.superapp.restaurant

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/**
 * A new order (restaurant / store) or a new job (home-services worker), handled on the phone itself so it works whether the app is open, in the
 * background, or completely closed. The screen is woken and the phone rings, then:
 *   the app is on screen                                          -> the app's own alert
 *   the phone is unlocked and "Display over other apps" allowed   -> the floating card ([RequestOverlay]), no notification
 *   otherwise (locked, not allowed, or the card cannot be drawn)  -> a full-screen notification
 * Called by [OrderMessagingService] for a push of type `new_order` or `new_job`.
 */
object OrderAlerts {
  const val CHANNEL_ID = "new_orders_v1"
  const val EXTRA_ALERT = "order_alert"
  const val ACTION_STOP = "com.superapp.restaurant.STOP_ORDER_RING"
  private const val RING_NOTIFICATION_GROUP = 4100
  private const val CARD_MS = 60_000L

  /** True while the app's screen is in front (MainActivity sets it). */
  @Volatile var appVisible = false
  private val notified = HashMap<String, Long>() // request key -> when its notification runs out
  private val closedAt = HashMap<String, Long>() // request key -> the send time of the push that closed it

  /** One id per request: the key the card line, the notification and the "request closed" push all use. */
  fun keyOf(alert: JSONObject): String = if (alert.optString("kind") == "job") "job:" + alert.optString("bookingId") else "order:" + alert.optString("orderMongoId")
  private fun idOf(key: String) = RING_NOTIFICATION_GROUP + (key.hashCode() and 0x7fffffff) % 100000

  fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "New orders", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Rings and opens full screen when a new order arrives"
      // The app rings itself (louder, repeating); the channel stays silent so the two never overlap.
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(channel)
  }

  fun show(ctx: Context, data: Map<String, String>, sentAt: Long = 0L) {
    val app = ctx.applicationContext
    val isJob = data["type"] == "new_job"
    val lastsMs = if (isJob) ((data["expiresInSeconds"]?.toLongOrNull() ?: 60L).coerceIn(5L, 120L)) * 1000L else CARD_MS
    val alert = JSONObject().apply {
      put("kind", if (isJob) "job" else "order")
      listOf("bookingId", "service", "quantity", "area", "km", "pass", "itemsSummary").forEach { put(it, data[it] ?: "") }
      put("orderId", data["orderId"] ?: "")
      put("orderMongoId", data["orderMongoId"] ?: "")
      put("itemCount", data["itemCount"] ?: "")
      put("total", data["total"] ?: "")
      put("customerName", data["customerName"] ?: "")
      put("title", data["title"] ?: "New order received")
      put("body", data["body"] ?: "")
    }
    val key = keyOf(alert)
    // a push that was overtaken by its own "request closed" push shows nothing (a later offer of the same job has a later send time)
    synchronized(closedAt) { val c = closedAt[key]; if (c != null && sentAt in 1..c) return; closedAt.remove(key) }
    val json = alert.toString()
    OrderAlertStore.add(json)

    wakeScreen(app)
    if (OrderAlertStore.ringEnabled(app)) OrderRinger.start(app, lastsMs)
    ensureChannel(app)

    val open = Intent(app, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(EXTRA_ALERT, json)
    }
    val code = idOf(key)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val openPi = PendingIntent.getActivity(app, code, open, flags)
    val stopPi = PendingIntent.getBroadcast(app, 1, Intent(app, OrderAlertReceiver::class.java).setAction(ACTION_STOP), flags)

    val title = data["title"] ?: (if (isJob) "New job nearby" else "New order received")
    val body = data["body"] ?: "Open the app to accept it"
    val acceptOpen = Intent(app, MainActivity::class.java).apply {
      this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(EXTRA_ALERT, JSONObject(json).put("action", "accept").toString())
    }
    val acceptPi = PendingIntent.getActivity(app, code + 200000, acceptOpen, flags)

    fun notifyIt() {
    val n = NotificationCompat.Builder(app, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_order)
        .setContentTitle(title)
        .setContentText(body)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setCategory(NotificationCompat.CATEGORY_ALARM)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setOngoing(true)
        .setTimeoutAfter(lastsMs)
        .setContentIntent(openPi)
        .setFullScreenIntent(openPi, true)
        .addAction(0, "Accept", acceptPi)
        .addAction(0, "Stop ringing", stopPi)
        .build()
    synchronized(notified) { notified[key] = System.currentTimeMillis() + lastsMs }
    (app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(code, n)
    }

    // A floating window cannot be drawn over the lock screen: a locked phone gets the full-screen notification.
    val locked = (app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
    when {
      appVisible -> {}
      !locked && RequestOverlay.canShow(app) -> RequestOverlay.show(app, alert, lastsMs) { notifyIt() }
      else -> notifyIt()
    }

    // The app is already running: tell it now, so the alert opens without waiting for the notification to be tapped.
    OrderAlertModule.emitPending(json)
  }

  /** One request is over (taken by someone else, cancelled, or passed here). The ring stops only when no other request is waiting. */
  fun close(ctx: Context, key: String, sentAt: Long) {
    val app = ctx.applicationContext
    synchronized(closedAt) { closedAt[key] = if (sentAt > 0) sentAt else System.currentTimeMillis() }
    OrderAlertStore.dropOffered(key)
    synchronized(notified) { notified.remove(key) }
    (app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(idOf(key))
    // with the app on screen the screens decide about the ring (they re-read the requests)
    RequestOverlay.remove(app, key) { empty -> if (empty && !appVisible) quietIfIdle(app) }
  }

  /** Called when the card line is empty: stop the ring unless a request notification is still waiting. */
  fun quietIfIdle(ctx: Context) {
    val now = System.currentTimeMillis()
    val waiting = synchronized(notified) { notified.values.removeAll { it <= now }; notified.isNotEmpty() }
    if (!waiting) OrderRinger.stop()
  }

  /** Stop the ring and take every request card and notification away. */
  fun dismiss(ctx: Context) {
    OrderRinger.stop()
    RequestOverlay.hide()
    synchronized(notified) { notified.clear() }
    val nm = ctx.applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      nm.activeNotifications.filter { it.id >= RING_NOTIFICATION_GROUP && it.id < RING_NOTIFICATION_GROUP + 100000 }.forEach { nm.cancel(it.id) }
    }
  }

  @Suppress("DEPRECATION")
  private fun wakeScreen(app: Context) {
    try {
      val pm = app.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.newWakeLock(PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE, "restaurant:new_order")
          .acquire(10_000)
    } catch (e: Exception) { /* the full-screen intent still wakes the phone */ }
  }
}
