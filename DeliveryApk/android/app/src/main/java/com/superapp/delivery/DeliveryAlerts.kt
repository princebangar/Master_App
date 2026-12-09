package com.superapp.delivery

import android.app.KeyguardManager
import android.app.Notification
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
 * A new delivery request, handled on the phone itself so it works whether the app is open, in the background, or completely closed:
 * the screen is woken, the phone rings, and a full-screen notification opens the app on the request (a heads-up banner with "Stop ringing"
 * when the phone is in use). Called by [DeliveryMessagingService] for a push of type `new_order_available`.
 */
object DeliveryAlerts {
  const val CHANNEL_ID = "delivery_requests_v1"
  const val EXTRA_ALERT = "delivery_alert"
  const val ACTION_STOP = "com.superapp.delivery.STOP_REQUEST_RING"
  private const val RING_NOTIFICATION_GROUP = 4200
  private const val ORDER_NOTIFICATION_GROUP = 204200

  private val notified = HashMap<String, Long>() // request key -> when its notification runs out
  private val closedAt = HashMap<String, Long>() // request key -> the send time of the push that closed it (0 = answered on this phone)
  @Volatile private var generation = 0 // bumped by dismiss(): a ring still waiting for the voice to finish must not start after it

  /** One id per request, whatever it is: the key the card line, the notification and the "request closed" push all use. */
  fun keyOf(alert: JSONObject): String = if (alert.optString("kind") == "order") "order:" + alert.optString("orderMongoId") else "ride:" + alert.optString("rideId")
  private fun idOf(key: String) = (if (key.startsWith("order:")) ORDER_NOTIFICATION_GROUP else RING_NOTIFICATION_GROUP) + (key.hashCode() and 0x7fffffff) % 100000

  /** True while the app's screen is in front (MainActivity sets it): a request then shows in the app itself, with no card and no notification. */
  @Volatile var appVisible = false

  fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "Delivery requests", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Rings and opens full screen when a new delivery request arrives"
      // The app rings itself (louder, repeating); the channel stays silent so the two never overlap.
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(channel)
  }

  fun show(ctx: Context, data: Map<String, String>, sentAt: Long = 0L) {
    val app = ctx.applicationContext
    val isRide = data["type"] == "ride_request"
    // A ride offer lasts seconds (the push says how many); a delivery request lasts a minute. The ring and the notification end with it.
    val lastsMs = ((data["expiresInSeconds"]?.toLongOrNull() ?: if (isRide) 30L else 60L).coerceIn(5L, 120L)) * 1000L
    val alert = JSONObject().apply {
      put("kind", if (isRide) "ride" else "order")
      put("offerId", data["offerId"] ?: "")
      put("rideId", data["rideId"] ?: "")
      put("pass", data["pass"] ?: "") // lets the card refuse this one offer with no sign-in (see DeliveryOverlay) // the ride or parcel the offer is for: what Accept / Reject answer
      put("pickup", data["pickup"] ?: "")
      put("drop", data["drop"] ?: "")
      put("stops", data["stops"] ?: "")
      put("km", data["km"] ?: "")
      put("pay", data["pay"] ?: "")
      put("fare", (if (isRide) data["fare"] else data["earning"]) ?: "")
      put("vertical", data["vertical"] ?: "")
      put("bid", data["bid"] ?: "") // "1" on a bidding vehicle: the card shows a Bid button
      put("orderId", data["orderId"] ?: "")
      put("orderMongoId", data["orderMongoId"] ?: "")
      put("restaurantName", data["restaurantName"] ?: "")
      put("total", data["total"] ?: "")
      put("title", data["title"] ?: "New delivery request")
      put("body", data["body"] ?: "")
    }
    // the shop's name leads the pickup line of a delivery
    if (!isRide) alert.put("pickup", listOf(data["restaurantName"], data["pickup"]).filter { !it.isNullOrEmpty() }.joinToString(", "))
    val key = keyOf(alert)
    // a push that was overtaken by its own "request closed" push shows nothing (a later offer of the same job has a later send time)
    synchronized(closedAt) { val c = closedAt[key]; if (c != null && sentAt in 1..c) return }
    synchronized(closedAt) { closedAt.remove(key) }
    val json = alert.toString()
    DeliveryAlertStore.add(json)

    wakeScreen(app)
    // A woman voice reads the request out first, then the ring (the ring starts at once if the phone cannot speak).
    val startedAt = System.currentTimeMillis()
    DeliveryRinger.raiseVolume(app) // so the voice is heard even when the phone is on silent
    val gen = generation
    DeliveryVoice.announce(app, DeliveryVoice.describe(data)) {
      if (gen == generation && synchronized(closedAt) { !closedAt.containsKey(key) }) DeliveryRinger.start(app, (lastsMs - (System.currentTimeMillis() - startedAt)).coerceAtLeast(3000L), isRide)
    }
    ensureChannel(app)

    val open = Intent(app, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(EXTRA_ALERT, json)
    }
    val code = idOf(key)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val openPi = PendingIntent.getActivity(app, code, open, flags)
    val stopPi = PendingIntent.getBroadcast(app, 1, Intent(app, DeliveryAlertReceiver::class.java).setAction(ACTION_STOP), flags)

    val title = data["title"] ?: (if (isRide) "New ride request" else "New delivery request")
    val body = data["body"] ?: (if (isRide) listOf(data["pickup"], data["fare"]?.let { "Rs $it" }).filter { !it.isNullOrEmpty() }.joinToString(" - ").ifEmpty { "Open the app to accept it" } else "Open the app to accept it")

    // A request can be accepted straight from the notification (it opens the app and the app accepts it).
    val acceptOpen = Intent(app, MainActivity::class.java).apply {
      this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(EXTRA_ALERT, JSONObject(json).put("action", "accept").toString())
    }
    val acceptPi = PendingIntent.getActivity(app, code + 400000, acceptOpen, flags)

    // Where the request is shown, with no notification where the phone allows it:
    //   the app is open on screen -> its own request sheet (the ring still plays)
    //   the app is closed / behind another app, the phone is unlocked and "Display over other apps" is allowed -> the floating card
    //   otherwise (locked, not allowed, or the card cannot be drawn) -> a full-screen notification with Accept / Stop ringing
    fun notifyIt() {
    val builder = NotificationCompat.Builder(app, CHANNEL_ID)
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
    builder.addAction(0, "Accept", acceptPi)
    builder.addAction(0, "Stop ringing", stopPi)
    synchronized(notified) { notified[key] = System.currentTimeMillis() + lastsMs }
    (app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(code, builder.build())
    }

    // A floating window cannot be drawn over the lock screen: a locked phone gets the full-screen notification.
    val locked = (app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked
    when {
      appVisible -> {}
      !locked && DeliveryOverlay.canShow(app) -> DeliveryOverlay.show(app, alert, lastsMs) { notifyIt() }
      else -> notifyIt()
    }

    // The app is already running: tell it now, so the request opens without waiting for the notification to be tapped.
    DeliveryAlertModule.emitPending(json)
  }

  /** Stop the ring and take every request card and notification away. */
  fun dismiss(ctx: Context) {
    generation++
    DeliveryRinger.stop()
    DeliveryOverlay.hide()
    synchronized(notified) { notified.clear() }
    cancelRange(ctx, RING_NOTIFICATION_GROUP)
    cancelRange(ctx, ORDER_NOTIFICATION_GROUP)
  }

  private fun cancelRange(ctx: Context, base: Int) {
    val nm = ctx.applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      nm.activeNotifications.filter { it.id >= base && it.id < base + 100000 }.forEach { nm.cancel(it.id) }
    }
  }

  /** One request is over (taken by someone else, cancelled, or refused here). The ring stops only when no other request is waiting. */
  fun close(ctx: Context, key: String, sentAt: Long) {
    val app = ctx.applicationContext
    synchronized(closedAt) { closedAt[key] = if (sentAt > 0) sentAt else System.currentTimeMillis() }
    DeliveryAlertStore.dropOffered(key)
    synchronized(notified) { notified.remove(key) }
    (app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(idOf(key))
    // with the app on screen the screens decide about the ring (they re-read the requests)
    DeliveryOverlay.remove(app, key) { empty -> if (empty && !appVisible) quietIfIdle(app) }
  }

  /** Every request of one kind ('ride' or 'order') is over: its cards and notifications go; with `quiet` the ring stops if nothing else waits. */
  fun dismissKind(ctx: Context, kind: String, quiet: Boolean) {
    val app = ctx.applicationContext
    val prefix = if (kind == "order") "order:" else "ride:"
    synchronized(notified) { notified.keys.removeAll { it.startsWith(prefix) } }
    cancelRange(app, if (kind == "order") ORDER_NOTIFICATION_GROUP else RING_NOTIFICATION_GROUP)
    DeliveryOverlay.removeKind(app, kind) { empty -> if (empty && quiet) quietIfIdle(app) }
  }

  /** Called when the card line is empty: stop the ring unless a request notification is still waiting. */
  fun quietIfIdle(ctx: Context) {
    val now = System.currentTimeMillis()
    val waiting = synchronized(notified) { notified.values.removeAll { it <= now }; notified.isNotEmpty() }
    if (!waiting) { generation++; DeliveryRinger.stop() }
  }

  @Suppress("DEPRECATION")
  private fun wakeScreen(app: Context) {
    try {
      val pm = app.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.newWakeLock(PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE, "delivery:new_request")
          .acquire(10_000)
    } catch (e: Exception) { /* the full-screen intent still wakes the phone */ }
  }
}
