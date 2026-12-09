package com.superapp.restaurant

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the native side keeps for the order alert:
 *  - whether the phone should ring (the Settings switch in the app writes it; the FCM service reads it with no JavaScript running), and
 *  - the alerts that arrived and the app has not shown yet. A push that arrives while the app is closed is stored here, and the screen
 *    reads it as soon as it opens (a push cannot talk to JavaScript that is not running).
 */
object OrderAlertStore {
  private const val PREFS = "order_alert"
  private const val KEY_RING = "ring_enabled"
  private const val KEY_SIGNED_IN = "signed_in"
  private const val KEY_SOUND_URL = "sound_url"
  private const val MAX_SOUND_BYTES = 2 * 1024 * 1024
  private val pending = LinkedHashMap<String, String>() // orderMongoId -> alert JSON, oldest first

  fun ringEnabled(ctx: Context): Boolean =
      ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_RING, true)

  fun setRingEnabled(ctx: Context, on: Boolean) {
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_RING, on).apply()
  }

  /**
   * Whether someone is signed in on this phone (the app writes it on sign-in / sign-out). A request push for an account that signed out
   * here (a token the server still keeps) must not ring. Unknown (a build before this existed) counts as signed in, so no order is missed.
   */
  fun signedIn(ctx: Context): Boolean =
      ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_SIGNED_IN, true)

  fun setSignedIn(ctx: Context, on: Boolean) {
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_SIGNED_IN, on).commit()
  }

  /** 'food' (restaurant) | 'qc' (grocery store): what the floating card calls a new order. */
  fun businessLabel(ctx: Context): String = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("business", "food") ?: "food"

  /** The API address, kept for the floating card, which may have to talk to the server with the app closed. */
  fun apiBase(ctx: Context): String = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("api_base", "") ?: ""

  fun setContext(ctx: Context, business: String, apiBase: String) {
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("business", business).putString("api_base", apiBase).apply()
  }

  /** A closed request is not handed to the app (an answer given to it is kept, so the app can still send it). */
  @Synchronized
  fun dropOffered(key: String) {
    pending.values.removeAll { json ->
      try { val o = JSONObject(json); !o.has("action") && OrderAlerts.keyOf(o) == key } catch (e: Exception) { false }
    }
  }

  /** The admin's ring, downloaded to the phone, or null when there is none (the phone's own alarm tone is used then). */
  fun soundFile(ctx: Context): File? {
    val f = File(ctx.applicationContext.filesDir, "order_ring")
    return if (f.exists() && f.length() > 0) f else null
  }

  /**
   * Keep the phone's copy of the admin's ring in step with the link from Master settings. The ring must be on the phone, not streamed,
   * because a new order can arrive when the app is closed. An empty link removes the copy. Runs in the background; a failed download
   * leaves the previous ring (or the built-in tone) in place and is tried again the next time the app opens.
   */
  fun syncSound(ctx: Context, url: String) {
    val app = ctx.applicationContext
    val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val file = File(app.filesDir, "order_ring")
    if (url.isBlank()) {
      file.delete()
      prefs.edit().remove(KEY_SOUND_URL).apply()
      return
    }
    if (prefs.getString(KEY_SOUND_URL, null) == url && file.exists()) return
    Thread {
      val tmp = File(app.filesDir, "order_ring.tmp")
      try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout = 20_000
        if (conn.responseCode != 200) return@Thread
        var total = 0
        conn.inputStream.use { input ->
          tmp.outputStream().use { out ->
            val buf = ByteArray(8192)
            while (true) {
              val n = input.read(buf)
              if (n < 0) break
              total += n
              if (total > MAX_SOUND_BYTES) throw java.io.IOException("ring too large")
              out.write(buf, 0, n)
            }
          }
        }
        if (total == 0) return@Thread
        // Replace the ring only when no ring is playing from the old file.
        if (tmp.renameTo(file) || (file.delete() && tmp.renameTo(file))) prefs.edit().putString(KEY_SOUND_URL, url).apply()
      } catch (e: Exception) {
        /* keep what we have */
      } finally {
        tmp.delete()
      }
    }.start()
  }

  /** Remember an alert. The same order twice is one alert. */
  @Synchronized
  fun add(json: String) {
    val key = try { OrderAlerts.keyOf(JSONObject(json)) } catch (e: Exception) { json }
    pending[key] = json
  }

  /** Every alert not shown yet, as a JSON array string, or null when there is none. They are handed over once. */
  @Synchronized
  fun takeAll(): String? {
    if (pending.isEmpty()) return null
    val out = JSONArray()
    pending.values.forEach { out.put(JSONObject(it)) }
    pending.clear()
    return out.toString()
  }
}
