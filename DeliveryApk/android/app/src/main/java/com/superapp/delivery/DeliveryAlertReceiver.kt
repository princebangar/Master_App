package com.superapp.delivery

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The "Stop ringing" button on the delivery-request notification. */
class DeliveryAlertReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == DeliveryAlerts.ACTION_STOP) DeliveryAlerts.dismiss(context)
  }
}
