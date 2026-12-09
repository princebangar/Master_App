package com.superapp.delivery

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

/**
 * The request card that floats over whatever the phone is showing (another app, the home screen) when a request arrives and the app is in the
 * background or closed: a ride, a parcel, or a food / grocery delivery. It shows the money, the pickup and the drop, the distance, how it is paid,
 * a countdown, and Reject / Accept. With this card on screen no notification is posted (see [DeliveryAlerts]); a locked phone, or one that has not
 * allowed "Display over other apps", gets the notification instead.
 *
 * Several requests wait in line: the oldest is on screen, the header says how many more there are, and each one runs out on its own time.
 * Accept opens the app and tells it to accept this request; Reject refuses it. The card goes away (and the ring stops) by itself when nothing is
 * left to answer. Built in code (no layout file) so it works with no JavaScript running.
 */
object DeliveryOverlay {
  private val main = Handler(Looper.getMainLooper())
  private var view: View? = null
  private var windows: WindowManager? = null
  private var countdown: Runnable? = null

  private class Entry(val alert: JSONObject, val endAt: Long)
  private val queue = LinkedHashMap<String, Entry>() // key (see DeliveryAlerts.keyOf) -> request, oldest first. Main thread only.
  private var onScreen = ""
  private var changedAt = 0L // when another request took the card's place: a tap already on its way must not answer it

  private val GREEN = Color.parseColor("#059669")
  private val RED = Color.parseColor("#EF4444")
  private val INK = Color.parseColor("#111827")
  private val MUTED = Color.parseColor("#6B7280")

  fun canShow(ctx: Context): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx.applicationContext)

  /** Put a request in line. `onFail` runs when the card cannot be drawn, so the caller can post the notification instead. */
  fun show(ctx: Context, alert: JSONObject, lastsMs: Long, onFail: () -> Unit) {
    val app = ctx.applicationContext
    main.post {
      val key = DeliveryAlerts.keyOf(alert)
      queue[key] = Entry(alert, System.currentTimeMillis() + lastsMs)
      if (!render(app)) { queue.remove(key); removeView(); onFail() }
    }
  }

  /** One request is gone (taken, cancelled, answered): its card leaves the line. Runs `after` with true when nothing is left on the card. */
  fun remove(ctx: Context, key: String, after: (Boolean) -> Unit = {}) {
    main.post {
      if (queue.remove(key) != null) { if (queue.isEmpty()) removeView() else render(ctx.applicationContext) }
      after(queue.isEmpty())
    }
  }

  /** Every request of one kind ('ride' or 'order') is gone. */
  fun removeKind(ctx: Context, kind: String, after: (Boolean) -> Unit = {}) {
    main.post {
      if (queue.entries.removeAll { it.value.alert.optString("kind").let { k -> if (kind == "order") k == "order" else k != "order" } }) {
        if (queue.isEmpty()) removeView() else render(ctx.applicationContext)
      }
      after(queue.isEmpty())
    }
  }

  /** Draw the oldest request still alive. False when the card cannot be put on screen. */
  private fun render(app: Context): Boolean {
      queue.entries.removeAll { it.value.endAt <= System.currentTimeMillis() }
      val head = queue.entries.firstOrNull() ?: run { removeView(); return true }
      val alert = head.value.alert
      val endAt = head.value.endAt
      if (onScreen.isNotEmpty() && onScreen != head.key) changedAt = System.currentTimeMillis()
      try {
        removeView()
        onScreen = head.key
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val density = app.resources.displayMetrics.density
        fun dp(v: Int) = (v * density).toInt()
        fun round(color: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
          setColor(color); cornerRadius = dp(radius).toFloat()
          if (stroke != null) setStroke(dp(1), stroke)
        }
        fun text(t: String, size: Float, color: Int, bold: Boolean = false, lines: Int = 1) = TextView(app).apply {
          this.text = t; textSize = size; setTextColor(color); maxLines = lines
          ellipsize = android.text.TextUtils.TruncateAt.END
          if (bold) typeface = Typeface.DEFAULT_BOLD
        }

        val isOrder = alert.optString("kind") == "order"
        val grocery = alert.optString("vertical") == "qc"
        val title = if (isOrder) (if (grocery) "New grocery delivery" else "New food delivery") else alert.optString("title").ifEmpty { "New ride request" }
        val earning = alert.optString("fare")
        // a delivery with no earning on it shows the order's value, and says which it is
        val fare = earning.ifEmpty { if (isOrder) alert.optString("total") else "" }
        val fareLabel = if (!isOrder) "" else if (earning.isNotEmpty()) "Your earning" else "Order value"
        val pickup = alert.optString("pickup").ifEmpty { "Pickup nearby" }
        val drop = alert.optString("drop").ifEmpty { "Drop location" }
        val stops = alert.optString("stops").toIntOrNull() ?: 0
        val km = alert.optString("km").toDoubleOrNull() ?: 0.0
        // "cash" or "online"; empty when the sender did not say (an older server), and then the card claims neither
        val pay = alert.optString("pay")
        val cash = pay == "cash"

        val card = LinearLayout(app).apply {
          orientation = LinearLayout.VERTICAL
          background = round(Color.WHITE, 24)
          elevation = dp(16).toFloat()
        }

        // header: green band with the title and the countdown
        val header = LinearLayout(app).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(dp(18), dp(12), dp(18), dp(12))
          background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(Color.parseColor("#047857"), Color.parseColor("#10B981"))).apply {
            cornerRadii = floatArrayOf(dp(24).toFloat(), dp(24).toFloat(), dp(24).toFloat(), dp(24).toFloat(), 0f, 0f, 0f, 0f)
          }
        }
        val more = queue.size - 1
        header.addView(text(title.uppercase() + (if (more > 0) "  +$more MORE" else ""), 13f, Color.WHITE, true), LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val timer = text("", 13f, Color.WHITE, true).apply { setPadding(dp(10), dp(3), dp(10), dp(3)); background = round(Color.parseColor("#33000000"), 12) }
        header.addView(timer)
        card.addView(header)

        val body = LinearLayout(app).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(18), dp(14), dp(18), dp(16)) }

        // price row: big fare on the left, distance and payment on the right
        val priceRow = LinearLayout(app).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        if (fare.isNotEmpty()) priceRow.addView(text("₹$fare", 34f, INK, true), LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        else priceRow.addView(View(app), LinearLayout.LayoutParams(0, 0, 1f))
        val chips = LinearLayout(app).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.END }
        if (km > 0) chips.addView(text(if (isOrder) "${km} km drop" else "${km} km trip", 13f, MUTED, true).apply { gravity = Gravity.END })
        if (pay.isNotEmpty()) chips.addView(text(if (cash) "Collect cash" else "Paid online", 12f, if (cash) Color.parseColor("#B45309") else GREEN, true).apply {
          setPadding(dp(10), dp(3), dp(10), dp(3))
          background = round(if (cash) Color.parseColor("#FEF3C7") else Color.parseColor("#D1FAE5"), 10)
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4); gravity = Gravity.END })
        priceRow.addView(chips)
        body.addView(priceRow)
        if (fareLabel.isNotEmpty() && fare.isNotEmpty()) body.addView(text(fareLabel, 12f, MUTED, true))

        // route: green dot, line, red dot, with the two addresses
        val route = LinearLayout(app).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(14), 0, dp(14)) }
        val rail = LinearLayout(app).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL }
        rail.addView(View(app).apply { background = round(GREEN, 6) }, LinearLayout.LayoutParams(dp(12), dp(12)).apply { topMargin = dp(4) })
        rail.addView(View(app).apply { setBackgroundColor(Color.parseColor("#D1D5DB")) }, LinearLayout.LayoutParams(dp(2), dp(30)).apply { topMargin = dp(2); bottomMargin = dp(2) })
        rail.addView(View(app).apply { background = round(RED, 6) }, LinearLayout.LayoutParams(dp(12), dp(12)))
        route.addView(rail, LinearLayout.LayoutParams(dp(24), LinearLayout.LayoutParams.WRAP_CONTENT))
        val places = LinearLayout(app).apply { orientation = LinearLayout.VERTICAL }
        places.addView(text("PICKUP", 11f, MUTED, true))
        places.addView(text(pickup, 16f, INK, true, 2))
        places.addView(text(if (stops > 0) "DROP  ·  VIA " + stops + (if (stops == 1) " STOP" else " STOPS") else "DROP", 11f, MUTED, true).apply { setPadding(0, dp(10), 0, 0) })
        places.addView(text(drop, 16f, INK, true, 2))
        route.addView(places, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        body.addView(route)

        // buttons
        val row = LinearLayout(app).apply { orientation = LinearLayout.HORIZONTAL }
        fun button(label: String, filled: Boolean, onClick: () -> Unit) = Button(app).apply {
          this.text = label; isAllCaps = false; textSize = 17f; typeface = Typeface.DEFAULT_BOLD
          setTextColor(if (filled) Color.WHITE else Color.parseColor("#374151"))
          background = if (filled) round(GREEN, 16) else round(Color.WHITE, 16, Color.parseColor("#D1D5DB"))
          stateListAnimator = null
          setOnClickListener { onClick() }
        }
        row.addView(button("Reject", false) { answer(app, alert, "reject") }, LinearLayout.LayoutParams(0, dp(54), 1f).apply { rightMargin = dp(8) })
        // A bidding vehicle: the passenger may take a higher price, which is chosen in the app (it opens on the request).
        if (alert.optString("bid") == "1") row.addView(button("Bid", false) { answer(app, alert, "bid") }, LinearLayout.LayoutParams(0, dp(54), 1f).apply { rightMargin = dp(8) })
        row.addView(button("Accept", true) { answer(app, alert, "accept") }, LinearLayout.LayoutParams(0, dp(54), 1.5f).apply { leftMargin = dp(8) })
        body.addView(row)
        card.addView(body)

        val wrap = FrameLayout(app).apply { setPadding(dp(12), 0, dp(12), 0); addView(card) }
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            PixelFormat.TRANSLUCENT).apply {
          gravity = Gravity.TOP
          y = dp(40)
        }
        wm.addView(wrap, lp)
        windows = wm
        view = wrap

        // countdown: when this request runs out the next one takes its place, or the card goes and the ring stops
        val tick = object : Runnable {
          override fun run() {
            val now = System.currentTimeMillis()
            if (now >= endAt || queue.values.any { it.endAt <= now }) {
              render(app)
              if (queue.isEmpty()) DeliveryAlerts.quietIfIdle(app)
              return
            }
            timer.text = "${(endAt - now + 999) / 1000}s"
            main.postDelayed(this, 500)
          }
        }
        countdown = tick
        tick.run()
        return true
      } catch (e: Exception) {
        removeView() // no overlay: DeliveryAlerts falls back to the notification
        return false
      }
  }

  /** Accept or reject from the card: hand the answer to the app, stop the ring, and take the card and the notification away. */
  private fun answer(app: Context, alert: JSONObject, action: String) {
    if (System.currentTimeMillis() - changedAt < 700) return // the card changed under the finger: not meant for this request
    val key = DeliveryAlerts.keyOf(alert)
    if (!queue.containsKey(key)) return // a second tap on an answered request
    val answered = JSONObject(alert.toString()).put("action", action).toString()
    if (action == "accept" || action == "bid") {
      val open = Intent(app, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        putExtra(DeliveryAlerts.EXTRA_ALERT, answered)
      }
      try { app.startActivity(open) } catch (e: Exception) { DeliveryAlertStore.add(answered) }
      DeliveryAlerts.dismiss(app) // the driver is busy with this one now: every other card goes
    } else {
      DeliveryAlertStore.add(answered)
      DeliveryAlertModule.emitPending(answered)
      refuseOnServer(app, alert) // the app may be closed: tell the server now so the next driver is tried at once
      DeliveryAlerts.close(app, key, 0L) // only this one goes; others stay in line
    }
  }

  /** Refuse the offer straight from native code with the signed pass of the push. Best effort: if it fails, the app sends the refusal when it next opens. */
  private fun refuseOnServer(app: Context, alert: JSONObject) {
    val pass = alert.optString("pass")
    val base = app.getSharedPreferences("delivery_api", Context.MODE_PRIVATE).getString("base", null)
    if (pass.isEmpty() || base.isNullOrEmpty()) return
    val path = if (alert.optString("kind") != "order") "/taxi/rides/offers/refuse" else "/" + (if (alert.optString("vertical") == "qc") "qc" else "food") + "/delivery/offers/refuse"
    Thread {
      try {
        val conn = java.net.URL(base.trimEnd('/') + path).openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"; conn.connectTimeout = 8000; conn.readTimeout = 8000; conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write(JSONObject().put("pass", pass).toString().toByteArray()) }
        conn.responseCode
        conn.disconnect()
      } catch (e: Exception) { /* the app retries when it opens */ }
    }.start()
  }

  /** Take the card and the whole line away (the app is on screen, or everything was answered). */
  fun hide() { main.post { queue.clear(); removeView() } }

  private fun removeView() {
    countdown?.let { main.removeCallbacks(it) }
    countdown = null
    val v = view
    if (v != null) { try { windows?.removeView(v) } catch (e: Exception) { /* already gone */ } }
    view = null
    if (queue.isEmpty()) onScreen = ""
  }
}
