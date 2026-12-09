package com.superapp.restaurant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The "Stop ringing" button on the new-order notification. */
class OrderAlertReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == OrderAlerts.ACTION_STOP) OrderAlerts.dismiss(context)
  }
}
