package com.superapp.delivery

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

/**
 * A woman's voice that reads a new request out loud, before the ring: what came (ride, parcel, outstation trip, food or grocery order), where from,
 * where to, how far, how it is paid and the fare. Works with no JavaScript running (the FCM service calls it when the app is closed).
 *
 * It speaks first; when it is done (or cannot speak at all) `then` runs, which starts the ring. A request that is answered or has run out while the
 * voice is still talking cancels it, and the ring is not started for it. One announcement at a time: a newer request replaces the one being read.
 */
object DeliveryVoice {
  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null
  private var appCache: java.io.File? = null
  private var ready = false
  private var generation = 0
  private var pending: Triple<Int, String, () -> Unit>? = null // waits for the speech engine to start

  /** Words for a request, from the push data. As short as it can be while still complete: a ride offer lasts only about 15 seconds. */
  fun describe(data: Map<String, String>): String {
    fun place(s: String?): String {
      val p = (s ?: "").split(",").map { it.trim() }.filter { it.isNotEmpty() }
      val two = p.take(2).joinToString(", ")
      return if (two.length <= 34) two else p.firstOrNull { it.length > 5 } ?: p.firstOrNull() ?: ""
    }
    fun rupees(s: String?): String = (s ?: "").toDoubleOrNull()?.let { if (it % 1.0 == 0.0) it.toLong().toString() else String.format(Locale.US, "%.2f", it) } ?: ""
    val parts = ArrayList<String>()
    if (data["type"] == "ride_request") {
      val kind = (data["kind"] ?: "ride").ifEmpty { "ride" }
      parts.add("New $kind.")
      place(data["pickup"]).takeIf { it.isNotEmpty() }?.let { parts.add("Pickup, $it.") }
      place(data["drop"]).takeIf { it.isNotEmpty() }?.let { parts.add("Drop, $it.") }
      rupees(data["fare"]).takeIf { it.isNotEmpty() }?.let { parts.add("Fare $it rupees.") }
      if (!data["pay"].isNullOrEmpty()) parts.add(if (data["pay"] == "cash") "Cash." else "Paid online.")
    } else {
      val shop = (data["restaurantName"] ?: "").trim()
      parts.add(if (shop.isNotEmpty()) "New order from $shop." else "New delivery order.")
      rupees(data["total"]).takeIf { it.isNotEmpty() }?.let { parts.add("Value $it rupees.") }
    }
    return parts.joinToString(" ")
  }

  /** Read `text` aloud, then run `then` (also when the voice is not available). */
  @Synchronized
  fun announce(ctx: Context, text: String, then: () -> Unit) {
    val gen = ++generation
    appCache = ctx.applicationContext.cacheDir
    releasePlayer()
    try { tts?.stop() } catch (e: Exception) { /* nothing was speaking */ }
    if (tts == null) {
      pending = Triple(gen, text, then)
      try {
        tts = TextToSpeech(ctx.applicationContext) { status -> main.post { onReady(status == TextToSpeech.SUCCESS) } }
      } catch (e: Exception) {
        tts = null; pending = null; then()
      }
      return
    }
    if (!ready) { pending = Triple(gen, text, then); return }
    speak(gen, text, then)
  }

  /** The request is answered or over: stop talking, and do not start the ring for it. */
  @Synchronized
  fun cancel() {
    generation++
    pending = null
    releasePlayer()
    try { tts?.stop() } catch (e: Exception) { /* nothing was speaking */ }
  }

  @Synchronized
  private fun onReady(ok: Boolean) {
    val engine = tts
    val p = pending
    pending = null
    if (!ok || engine == null) {
      ready = false; tts = null
      if (p != null && p.first == generation) p.third()
      return
    }
    try {
      engine.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
      val lang = engine.setLanguage(Locale("en", "IN"))
      if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) engine.setLanguage(Locale.ENGLISH)
      val voice = pickWomanVoice(engine)
      if (voice != null) engine.voice = voice else engine.setPitch(1.2f) // no named woman's voice on this phone: a higher pitch of the default
      engine.setSpeechRate(1.05f)
      ready = true
    } catch (e: Exception) { ready = false }
    if (p != null && p.first == generation) { if (ready) speak(p.first, p.second, p.third) else p.third() }
  }

  /** Google's text-to-speech names its voices like en-in-x-ena-network: ena and enc are women, enb and end are men. Any voice whose name says female is one too. */
  private fun pickWomanVoice(engine: TextToSpeech): Voice? {
    val voices = try { engine.voices?.toList() ?: emptyList() } catch (e: Exception) { emptyList() }
    val woman = Regex("-x-(ena|enc|hia|hic|taa|tea)\\b")
    val women = voices.filter { val n = it.name.lowercase(Locale.ROOT); n.contains("female") || woman.containsMatchIn(n) }
    return women.firstOrNull { it.locale.language == "en" && it.locale.country == "IN" && !it.isNetworkConnectionRequired }
        ?: women.firstOrNull { it.locale.language == "en" && it.locale.country == "IN" }
        ?: women.firstOrNull { it.locale.language == "en" && !it.isNetworkConnectionRequired }
        ?: women.firstOrNull { it.locale.language == "en" }
  }

  private var player: MediaPlayer? = null

  /**
   * The sentence is first made into a sound file by the speech engine, and that file is played by this app on the ALARM stream, the way the ring is.
   * (Played by the speech engine itself, a phone may mute it while the app is in the background.) If making the file fails, the engine speaks it directly.
   */
  private fun speak(gen: Int, text: String, then: () -> Unit) {
    val engine = tts ?: run { then(); return }
    var finished = false
    fun done() { main.post { synchronized(this) { if (!finished) { finished = true; releasePlayer(); if (gen == generation) then() } } } }
    // A stuck engine must not hold the ring back: after 12 seconds the ring starts anyway.
    main.postDelayed({ done() }, 12_000)
    try {
      val file = java.io.File(appCache ?: run { done(); return }, "announce-$gen.wav")
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { main.post { play(gen, file, ::done) } }
        @Deprecated("Deprecated in Java") override fun onError(utteranceId: String?) { main.post { speakDirect(gen, text, ::done) } }
      })
      val params = Bundle().apply { putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f) }
      if (engine.synthesizeToFile(text, params, file, "req-$gen") != TextToSpeech.SUCCESS) speakDirect(gen, text, ::done)
    } catch (e: Exception) { done() }
  }

  private fun play(gen: Int, file: java.io.File, done: () -> Unit) {
    synchronized(this) {
      if (gen != generation) return
      releasePlayer()
      try {
        player = MediaPlayer().apply {
          setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
          setDataSource(file.absolutePath)
          setOnCompletionListener { done() }
          setOnErrorListener { _, _, _ -> done(); true }
          prepare()
          start()
        }
      } catch (e: Exception) { done() }
    }
  }

  private fun speakDirect(gen: Int, text: String, done: () -> Unit) {
    val engine = tts ?: run { done(); return }
    try {
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) { done() }
        @Deprecated("Deprecated in Java") override fun onError(utteranceId: String?) { done() }
      })
      if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "direct-$gen") != TextToSpeech.SUCCESS) done()
    } catch (e: Exception) { done() }
  }

  private fun releasePlayer() {
    try { player?.stop() } catch (e: Exception) { /* not started */ }
    try { player?.release() } catch (e: Exception) { /* already released */ }
    player = null
  }
}
