package com.superapp.restaurant

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * The loud, repeating ring for a new order. It plays the phone's alarm tone on the ALARM stream (so it is heard even with the ringer
 * on silent), at full alarm volume, with the phone vibrating, until it is stopped or `maxMs` passes. One ring at a time: starting
 * while it already rings only extends it. Works with no JavaScript running (the FCM service calls it when the app is closed).
 */
object OrderRinger {
  private const val DEFAULT_MAX_MS = 60_000L
  private val handler = Handler(Looper.getMainLooper())
  private val stopLater = Runnable { stop() }
  private var player: MediaPlayer? = null
  private var audio: AudioManager? = null
  private var volumeBefore: Int? = null
  private var vibrator: Vibrator? = null

  @Synchronized
  fun isRinging(): Boolean = player != null

  @Synchronized
  fun start(ctx: Context, maxMs: Long = DEFAULT_MAX_MS) {
    handler.removeCallbacks(stopLater)
    handler.postDelayed(stopLater, maxMs)
    if (player != null) return
    val app = ctx.applicationContext
    try {
      val am = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      audio = am
      volumeBefore = am.getStreamVolume(AudioManager.STREAM_ALARM)
      am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
      val tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
      // The ring the admin uploaded, if it is on the phone and plays; otherwise the phone's own alarm tone.
      val custom = OrderAlertStore.soundFile(app)?.let { Uri.fromFile(it) }
      player = (custom?.let { tryPlayer(app, it) }) ?: tryPlayer(app, tone)
    } catch (e: Exception) {
      releasePlayer()
    }
    vibrate(app)
  }

  @Synchronized
  fun stop() {
    handler.removeCallbacks(stopLater)
    releasePlayer()
    try { vibrator?.cancel() } catch (e: Exception) { /* nothing to stop */ }
    vibrator = null
    val before = volumeBefore
    if (before != null) {
      try { audio?.setStreamVolume(AudioManager.STREAM_ALARM, before, 0) } catch (e: Exception) { /* volume is the user's */ }
    }
    volumeBefore = null
  }

  private fun tryPlayer(app: Context, uri: Uri): MediaPlayer? {
    val mp = MediaPlayer()
    return try {
      mp.apply {
        setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build())
        setDataSource(app, uri)
        isLooping = true
        prepare()
        start()
      }
    } catch (e: Exception) {
      try { mp.release() } catch (x: Exception) { /* already released */ }
      null
    }
  }

  private fun releasePlayer() {
    try { player?.stop() } catch (e: Exception) { /* not started */ }
    try { player?.release() } catch (e: Exception) { /* already released */ }
    player = null
  }

  private fun vibrate(app: Context) {
    try {
      val v: Vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (app.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION") app.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      }
      vibrator = v
      val pattern = longArrayOf(0, 800, 500, 800, 500)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) v.vibrate(VibrationEffect.createWaveform(pattern, 0))
      else @Suppress("DEPRECATION") v.vibrate(pattern, 0)
    } catch (e: Exception) { /* a phone without a vibrator still rings */ }
  }
}
