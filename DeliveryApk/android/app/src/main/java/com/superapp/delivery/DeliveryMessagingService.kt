package com.superapp.delivery

import com.google.firebase.messaging.RemoteMessage
import io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService

/**
 * Takes the place of React Native Firebase's own messaging service (see AndroidManifest.xml) and does everything it did, plus one thing:
 * a push of type `new_order_available` (a delivery) or `ride_request` (a ride or parcel) rings the phone and opens the request full screen. This runs even when the app is completely closed,
 * because the backend sends a delivery request as a data-only push (Backend-v2 core/notifications/pushRules.js, RIDER_OFFER).
 */
class DeliveryMessagingService : ReactNativeFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    try {
      val type = remoteMessage.data["type"]
      if (type == "new_order_available" || type == "ride_request") {
        // Signed out on this phone: an old token the server still holds must not ring or show a request card.
        if (DeliveryAlertStore.signedIn(this)) DeliveryAlerts.show(this, remoteMessage.data, remoteMessage.sentTime)
      }
      else if (type == "request_closed") {
        val kind = if (remoteMessage.data["kind"] == "order") "order" else "ride"
        DeliveryAlerts.close(this, kind + ":" + (remoteMessage.data["key"] ?: ""), remoteMessage.sentTime)
      }
    } catch (e: Exception) {
      // a failed alert must never stop the push from reaching the app
    }
    super.onMessageReceived(remoteMessage)
  }
}
