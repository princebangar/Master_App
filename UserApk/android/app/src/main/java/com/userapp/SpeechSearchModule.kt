package com.userapp

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Voice search: turns what the customer says into text with the phone's own speech recogniser (Google's, on most phones).
 * JS: NativeModules.SpeechSearch.start('hi-IN' | 'en-IN') ... events speechStart, speechLevel, speechPartial, speechResults,
 * speechError, speechEnd. The recogniser must be driven from the main thread, hence the Handler.
 */
class SpeechSearchModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var lastLevelAt = 0L

  override fun getName() = "SpeechSearch"

  private fun emit(name: String, data: WritableMap = Arguments.createMap()) {
    if (!ctx.hasActiveReactInstance()) return
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(name, data)
  }

  private fun textMap(b: Bundle?): WritableMap {
    val m = Arguments.createMap()
    val list = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
    m.putString("text", list.firstOrNull() ?: "")
    val arr = Arguments.createArray()
    list.forEach { arr.pushString(it) }
    m.putArray("alternatives", arr)
    return m
  }

  private fun destroyNow() {
    recognizer?.let {
      try { it.cancel() } catch (_: Exception) {}
      try { it.destroy() } catch (_: Exception) {}
    }
    recognizer = null
  }

  @ReactMethod
  fun isAvailable(promise: Promise) {
    promise.resolve(SpeechRecognizer.isRecognitionAvailable(ctx))
  }

  @ReactMethod
  fun start(locale: String, promise: Promise) {
    main.post {
      if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
        promise.reject("UNAVAILABLE", "This phone has no speech recognition service.")
        return@post
      }
      destroyNow()
      val r = SpeechRecognizer.createSpeechRecognizer(ctx)
      recognizer = r
      r.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = emit("speechStart")
        override fun onBeginningOfSpeech() = emit("speechSpeaking")
        override fun onRmsChanged(rmsdB: Float) {
          val now = System.currentTimeMillis()
          if (now - lastLevelAt < 90) return
          lastLevelAt = now
          val m = Arguments.createMap()
          m.putDouble("level", rmsdB.toDouble())
          emit("speechLevel", m)
        }
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() = emit("speechEnd")
        override fun onError(error: Int) {
          val m = Arguments.createMap()
          m.putInt("code", error)
          emit("speechError", m)
        }
        override fun onResults(results: Bundle?) = emit("speechResults", textMap(results))
        override fun onPartialResults(partialResults: Bundle?) = emit("speechPartial", textMap(partialResults))
        override fun onEvent(eventType: Int, params: Bundle?) {}
      })
      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
      }
      try {
        r.startListening(intent)
        promise.resolve(true)
      } catch (e: Exception) {
        promise.reject("START_FAILED", e.message ?: "Could not start listening.")
      }
    }
  }

  /** Stop listening but still deliver what was heard so far. */
  @ReactMethod
  fun stop() {
    main.post { try { recognizer?.stopListening() } catch (_: Exception) {} }
  }

  /** Drop everything (the customer left the screen). */
  @ReactMethod
  fun cancel() {
    main.post { destroyNow() }
  }

  // NativeEventEmitter calls these
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  override fun invalidate() {
    main.post { destroyNow() }
    super.invalidate()
  }
}
