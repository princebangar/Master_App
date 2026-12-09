package com.superapp.delivery

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The ring the admin chose in Master settings > Delivery app look. The phone keeps its own copy, because a request can arrive while the app is
 * closed and nothing can be streamed then. [soundFile] is null when there is none, and [DeliveryRinger] uses the phone's alarm tone instead.
 */
object DeliveryRingSound {
  private const val PREFS = "delivery_ring"
  private const val KEY_URL = "sound_url"
  private const val MAX_BYTES = 2 * 1024 * 1024

  /** [ride] = the taxi ride request ring (admin's "Ride request ring"); otherwise the delivery request ring. */
  private fun nameOf(ride: Boolean) = if (ride) "ride_ring" else "delivery_ring"
  private fun keyOf(ride: Boolean) = if (ride) "ride_sound_url" else KEY_URL

  fun soundFile(ctx: Context, ride: Boolean = false): File? {
    val f = File(ctx.applicationContext.filesDir, nameOf(ride))
    return if (f.exists() && f.length() > 0) f else null
  }

  /**
   * Keep the phone's copy in step with the link from the admin. An empty link removes the copy. Runs in the background; a failed or oversize
   * download keeps the previous ring (or the built-in tone) and is tried again the next time the app opens.
   */
  fun sync(ctx: Context, url: String, ride: Boolean = false) {
    val app = ctx.applicationContext
    val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val file = File(app.filesDir, nameOf(ride))
    val key = keyOf(ride)
    if (url.isBlank()) {
      file.delete()
      prefs.edit().remove(key).apply()
      return
    }
    if (prefs.getString(key, null) == url && file.exists()) return
    Thread {
      val tmp = File(app.filesDir, nameOf(ride) + ".tmp")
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
              if (total > MAX_BYTES) throw java.io.IOException("ring too large")
              out.write(buf, 0, n)
            }
          }
        }
        if (total == 0) return@Thread
        if (tmp.renameTo(file) || (file.delete() && tmp.renameTo(file))) prefs.edit().putString(key, url).apply()
      } catch (e: Exception) {
        /* keep what we have */
      } finally {
        tmp.delete()
      }
    }.start()
  }
}
