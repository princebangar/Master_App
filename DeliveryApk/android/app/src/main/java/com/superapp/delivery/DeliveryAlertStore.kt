package com.superapp.delivery

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * The delivery requests that arrived while the app was closed and the app has not shown yet. A push cannot talk to JavaScript that is not
 * running, so [DeliveryAlerts] keeps the request here and the screen reads it as soon as it opens.
 */
object DeliveryAlertStore {
  private val pending = LinkedHashMap<String, String>() // orderMongoId -> alert JSON, oldest first
  private const val PREFS = "delivery_session"
  private const val KEY_SIGNED_IN = "signed_in"

  /**
   * Whether a rider is signed in on this phone (the app writes it on sign-in / sign-out). A request push for an account that signed out
   * here (a token the server still keeps) must not ring. Unknown (a build before this existed) counts as signed in, so no request is missed.
   */
  fun signedIn(ctx: Context): Boolean =
      ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_SIGNED_IN, true)

  fun setSignedIn(ctx: Context, on: Boolean) {
    ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_SIGNED_IN, on).commit()
  }

  /** Remember a request. The same order twice is one alert. */
  @Synchronized
  fun add(json: String) {
    val key = try { DeliveryAlerts.keyOf(JSONObject(json)) } catch (e: Exception) { json }
    pending[key] = json
  }

  /** A closed request is not handed to the app (an answer the rider gave to it is kept, so the app can still send it). */
  @Synchronized
  fun dropOffered(key: String) {
    pending.values.removeAll { json ->
      try { val o = JSONObject(json); !o.has("action") && DeliveryAlerts.keyOf(o) == key } catch (e: Exception) { false }
    }
  }

  /** Every request not shown yet, as a JSON array string, or null when there is none. They are handed over once. */
  @Synchronized
  fun takeAll(): String? {
    if (pending.isEmpty()) return null
    val out = JSONArray()
    pending.values.forEach { out.put(JSONObject(it)) }
    pending.clear()
    return out.toString()
  }
}
