package com.superapp.restaurant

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
 * The request card that floats over whatever the phone is showing (another app, the home screen) when a new order (restaurant or store) or a new
 * job (home-services worker) arrives and the app is in the background or closed. With this card on screen no notification is posted (see
 * [OrderAlerts]); a locked phone, or one that has not allowed "Display over other apps", gets the full-screen notification instead.
 *
 * Several requests wait in line: the oldest is on screen, the header says how many more there are, and each one has its own countdown.
 *   Order: Stop ringing / View / Accept. Job: Pass / Accept.
 * Accept and View open the app, which does the work; Pass tells the server at once. Built in code (no layout file) so it works with no
 * JavaScript running.
 */
object RequestOverlay {
  private val main = Handler(Looper.getMainLooper())
  private var view: View? = null
  private var windows: WindowManager? = null
  private var countdown: Runnable? = null

  private class Entry(val alert: JSONObject, val endAt: Long)
  private val queue = LinkedHashMap<String, Entry>() // key (see OrderAlerts.keyOf) -> request, oldest first. Main thread only.
  private var onScreen = ""
  private var changedAt = 0L // when another request took the card's place: a tap already on its way must not answer it

  private val GREEN = Color.parseColor("#059669")
  private val INK = Color.parseColor("#111827")
  private val MUTED = Color.parseColor("#6B7280")

  fun canShow(ctx: Context): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx.applicationContext)

  /** Put a request in line. `onFail` runs when the card cannot be drawn, so the caller can post the notification instead. */
  fun show(ctx: Context, alert: JSONObject, lastsMs: Long, onFail: () -> Unit) {
    val app = ctx.applicationContext
    main.post {
      val key = OrderAlerts.keyOf(alert)
      queue[key] = Entry(alert, System.currentTimeMillis() + lastsMs)
      if (!render(app)) { queue.remove(key); removeView(); onFail() }
    }
  }

  /** One request is gone: its card leaves the line. Runs `after` with true when nothing is left on the card. */
  fun remove(ctx: Context, key: String, after: (Boolean) -> Unit = {}) {
    main.post {
      if (queue.remove(key) != null) { if (queue.isEmpty()) removeView() else render(ctx.applicationContext) }
      after(queue.isEmpty())
    }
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
      fun line(top: Int = 0) = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

      val isJob = alert.optString("kind") == "job"
      val title = if (isJob) "New job request" else if (OrderAlertStore.businessLabel(app) == "qc") "New grocery order" else "New food order"
      val total = alert.optString("total")

      val card = LinearLayout(app).apply { orientation = LinearLayout.VERTICAL; background = round(Color.WHITE, 24); elevation = dp(16).toFloat() }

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
      if (total.isNotEmpty()) body.addView(text("₹$total", 34f, INK, true))

      if (isJob) {
        val qty = alert.optString("quantity").toIntOrNull() ?: 1
        val km = alert.optString("km")
        body.addView(text(alert.optString("service").ifEmpty { "Home service" } + (if (qty > 1) "  x$qty" else ""), 18f, INK, true, 2), line(6))
        body.addView(text("Now" + (if (km.isNotEmpty()) "  ·  $km km away" else ""), 13f, MUTED, true), line(4))
        val area = alert.optString("area")
        if (area.isNotEmpty()) body.addView(text(area, 14f, INK, false, 2), line(8))
      } else {
        val count = alert.optString("itemCount").toIntOrNull() ?: 0
        val facts = listOf("#" + alert.optString("orderId"), if (count > 0) "$count " + (if (count == 1) "item" else "items") else "", alert.optString("customerName"))
        body.addView(text(facts.filter { it.isNotEmpty() && it != "#" }.joinToString("  ·  "), 14f, MUTED, true, 2), line(4))
        val items = alert.optString("itemsSummary")
        if (items.isNotEmpty()) body.addView(text(items, 16f, INK, true, 3), line(8))
      }

      fun button(label: String, filled: Boolean, onClick: () -> Unit) = Button(app).apply {
        this.text = label; isAllCaps = false; textSize = 16f; typeface = Typeface.DEFAULT_BOLD
        setPadding(dp(4), 0, dp(4), 0)
        setTextColor(if (filled) Color.WHITE else Color.parseColor("#374151"))
        background = if (filled) round(GREEN, 16) else round(Color.WHITE, 16, Color.parseColor("#D1D5DB"))
        stateListAnimator = null
        setOnClickListener { onClick() }
      }
      val row = LinearLayout(app).apply { orientation = LinearLayout.HORIZONTAL }
      fun cell(weight: Float, gap: Boolean = true) = LinearLayout.LayoutParams(0, dp(54), weight).apply { if (gap) rightMargin = dp(8) }
      if (isJob) {
        row.addView(button("Pass", false) { answer(app, alert, "reject") }, cell(1f))
      } else {
        val quiet = button("Mute", false) {}
        quiet.setOnClickListener { OrderRinger.stop(); quiet.text = "Muted" }
        row.addView(quiet, cell(1f))
        row.addView(button("View", false) { answer(app, alert, "view") }, cell(1f))
      }
      row.addView(button("Accept", true) { answer(app, alert, "accept") }, cell(1.4f, false))
      body.addView(row, line(14))
      card.addView(body)

      val wrap = FrameLayout(app).apply { setPadding(dp(12), 0, dp(12), 0); addView(card) }
      val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
      val lp = WindowManager.LayoutParams(
          WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
          PixelFormat.TRANSLUCENT).apply {
        gravity = Gravity.TOP
        y = dp(40)
      }
      wm.addView(wrap, lp)
      windows = wm
      view = wrap

      // countdown: when this request's time is up the next one takes its place, or the card goes and the ring stops
      val tick = object : Runnable {
        override fun run() {
          val now = System.currentTimeMillis()
          if (now >= endAt || queue.values.any { it.endAt <= now }) {
            render(app)
            if (queue.isEmpty()) OrderAlerts.quietIfIdle(app)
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
      removeView() // no overlay: OrderAlerts falls back to the notification
      return false
    }
  }

  /** A button on the card: hand the answer to the app (Accept / View open it; Pass also tells the server at once). */
  private fun answer(app: Context, alert: JSONObject, action: String) {
    if (System.currentTimeMillis() - changedAt < 700) return // the card changed under the finger: not meant for this request
    val key = OrderAlerts.keyOf(alert)
    if (!queue.containsKey(key)) return // a second tap on an answered request
    val answered = JSONObject(alert.toString()).put("action", action).toString()
    if (action == "reject") {
      OrderAlertStore.add(answered)
      OrderAlertModule.emitPending(answered)
      passOnServer(app, alert) // the app may be closed
      OrderAlerts.close(app, key, 0L)
    } else {
      val open = Intent(app, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        putExtra(OrderAlerts.EXTRA_ALERT, answered)
      }
      try { app.startActivity(open) } catch (e: Exception) { OrderAlertStore.add(answered) }
      OrderAlerts.dismiss(app) // the app is opening: it shows whatever else is waiting
    }
  }

  /** Pass on a job straight from native code with the signed pass of the push. Best effort: if it fails, the app sends it when it next opens. */
  private fun passOnServer(app: Context, alert: JSONObject) {
    val pass = alert.optString("pass")
    val base = OrderAlertStore.apiBase(app)
    if (pass.isEmpty() || base.isEmpty()) return
    Thread {
      try {
        val conn = java.net.URL(base.trimEnd('/') + "/services/worker/offers/refuse").openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"; conn.connectTimeout = 8000; conn.readTimeout = 8000; conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write(JSONObject().put("pass", pass).toString().toByteArray()) }
        conn.responseCode
        conn.disconnect()
      } catch (e: Exception) { /* the app retries when it opens */ }
    }.start()
  }
}
