package com.superapp.restaurant

import com.google.firebase.messaging.RemoteMessage
import io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService

/**
 * Takes the place of React Native Firebase's own messaging service (see AndroidManifest.xml) and does everything it did, plus one thing:
 * a push of type `new_order` or `new_job` rings the phone and shows the request (see [OrderAlerts]); `request_closed` takes it down. This runs even when the app is completely closed,
 * because the backend sends a new order as a data-only push (Backend-v2 core/notifications/push.js, `dataOnly`).
 */
class OrderMessagingService : ReactNativeFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    try {
      val type = remoteMessage.data["type"]
      if (type == "new_order" || type == "new_job") {
        // Signed out on this phone: an old token the server still holds must not ring or show a request card.
        if (OrderAlertStore.signedIn(this)) OrderAlerts.show(this, remoteMessage.data, remoteMessage.sentTime)
      }
      else if (type == "request_closed") {
        val kind = if (remoteMessage.data["kind"] == "job") "job" else "order"
        OrderAlerts.close(this, kind + ":" + (remoteMessage.data["key"] ?: ""), remoteMessage.sentTime)
      }
    } catch (e: Exception) {
      // a failed alert must never stop the push from reaching the app
    }
    super.onMessageReceived(remoteMessage)
  }
}
