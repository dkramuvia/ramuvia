package expo.modules.ramupingps.engine

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent

/**
 * OS 가 엔진을 깨우는 곳: 지오펜스 이탈, 활동 전환, 생존 신호 알람, 부팅 (설계서 14.1).
 * 받은 내용을 간단한 값으로 바꿔 엔진 서비스에 넘깁니다. 엔진이 꺼져 있으면 공유가 켜져 있을 때만 다시 띄웁니다.
 */
class EngineReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      LocationEngineService.ACTION_GEOFENCE_EXIT -> {
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return
        if (event.geofenceTransition == Geofence.GEOFENCE_TRANSITION_EXIT) {
          LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_GEOFENCE_EXIT))
        }
      }
      LocationEngineService.ACTION_TRANSITION -> {
        if (!ActivityTransitionResult.hasResult(intent)) return
        val result = ActivityTransitionResult.extractResult(intent) ?: return
        val events = result.transitionEvents
        if (events.isEmpty()) return
        LocationEngineService.deliver(
          context,
          Intent(LocationEngineService.ACTION_TRANSITION)
            .putExtra(LocationEngineService.EXTRA_TYPES, events.map { it.activityType }.toIntArray())
            .putExtra(LocationEngineService.EXTRA_ENTERS, events.map { it.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER }.toBooleanArray()),
        )
      }
      LocationEngineService.ACTION_HEARTBEAT -> LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_HEARTBEAT))
    }
  }
}

/** 부팅·앱 업데이트 뒤 다시 띄우기. 시스템 방송(BOOT_COMPLETED 등)만 받습니다 */
class EngineBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_START))
  }
}
