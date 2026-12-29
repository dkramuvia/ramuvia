package expo.modules.ramupingps.engine

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * 위치 엔진 공통 타입 (라무핀 위치수집 최적화 설계서 v1.0, 2026-12-09).
 *
 * 엔진 상태는 설계서 3.2 그대로입니다. LIVE 는 상태가 아니라 덧씌움(live 필드)입니다.
 */
enum class EngineState { OFF, STATIONARY, MOTION_CHECK, MOVING, STOP_CHECK }

/** 설계서 8.4 motionState. 서버 location-events.ts 와 같은 값 */
enum class Motion { STATIONARY, WALKING, RUNNING, CYCLING, VEHICLE, UNKNOWN }

/** 이동 수단별 전송 거리 구분 (설계서 부록 4.2) */
enum class Mode { WALK, BIKE, VEHICLE_LOW, VEHICLE_HIGH }

/** 이동 확인을 시작한 신호 (설계서 부록 3.1) */
enum class Trigger(val strong: Boolean) {
  GEOFENCE(true),
  /** 집 Wi-Fi 끊김 (설계서 20장 Q8) */
  WIFI(true),
  VEHICLE(true),
  BICYCLE(true),
  WALK(false),
  START(false),
  /**
   * 머무는 중 재확인 (12-29). 생존 신호(15분)·앱 열기 때 한 번 잰 위치가 정지 지점에서 멀면 이동 확인을 합니다.
   * 실내에서 튄 좌표로 엉뚱한 곳에 '머무는 중' 이 되면, 움직이지 않는 한 지오펜스가 울리지 않아 5시간 굳었습니다
   */
  RECHECK(false),
}

/** 유효 좌표 하나. time = 측정 시각(epoch ms) */
data class Fix(
  val lat: Double,
  val lng: Double,
  val accuracy: Double,
  val time: Long,
  val speed: Double?,
  val bearing: Double?,
  val altitude: Double?,
  val altitudeAccuracy: Double?,
  val provider: String?,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("lat", lat).put("lng", lng).put("acc", accuracy).put("t", time)
    .put("spd", speed ?: JSONObject.NULL).put("brg", bearing ?: JSONObject.NULL)
    .put("alt", altitude ?: JSONObject.NULL).put("altAcc", altitudeAccuracy ?: JSONObject.NULL)
    .put("prov", provider ?: JSONObject.NULL)

  companion object {
    fun fromJson(o: JSONObject?): Fix? {
      if (o == null || !o.has("lat")) return null
      fun optD(k: String): Double? = if (o.isNull(k)) null else o.optDouble(k).takeUnless { it.isNaN() }
      return Fix(
        lat = o.getDouble("lat"),
        lng = o.getDouble("lng"),
        accuracy = o.optDouble("acc", 0.0),
        time = o.optLong("t"),
        speed = optD("spd"),
        bearing = optD("brg"),
        altitude = optD("alt"),
        altitudeAccuracy = optD("altAcc"),
        provider = if (o.isNull("prov")) null else o.optString("prov"),
      )
    }
  }
}

/** 설계서 8.2: 하버사인 거리와 방향 */
object Geo {
  private const val R = 6_371_000.0
  private const val RAD = Math.PI / 180

  fun distanceM(aLat: Double, aLng: Double, bLat: Double, bLng: Double): Double {
    val dLat = (bLat - aLat) * RAD
    val dLng = (bLng - aLng) * RAD
    val h = sin(dLat / 2) * sin(dLat / 2) + cos(aLat * RAD) * cos(bLat * RAD) * sin(dLng / 2) * sin(dLng / 2)
    return 2 * R * asin(min(1.0, sqrt(h)))
  }

  fun distanceM(a: Fix, b: Fix) = distanceM(a.lat, a.lng, b.lat, b.lng)

  /** a → b 진행 방향 (0~360도) */
  fun bearing(a: Fix, b: Fix): Double {
    val y = sin((b.lng - a.lng) * RAD) * cos(b.lat * RAD)
    val x = cos(a.lat * RAD) * sin(b.lat * RAD) - sin(a.lat * RAD) * cos(b.lat * RAD) * cos((b.lng - a.lng) * RAD)
    return (Math.toDegrees(atan2(y, x)) + 360) % 360
  }

  /** 두 방향의 차이 (0~180도) */
  fun angleDiff(a: Double, b: Double): Double {
    val d = abs(a - b) % 360
    return if (d > 180) 360 - d else d
  }

  /** 점 p 에서 선분 ab 까지 거리(m). 큐 줄이기(경로 단순화)에 씁니다 */
  fun segmentDistanceM(p: Fix, a: Fix, b: Fix): Double {
    val c = cos(a.lat * RAD)
    fun x(lng: Double) = (lng - a.lng) * RAD * c * R
    fun y(lat: Double) = (lat - a.lat) * RAD * R
    val px = x(p.lng)
    val py = y(p.lat)
    val bx = x(b.lng)
    val by = y(b.lat)
    val len2 = bx * bx + by * by
    if (len2 == 0.0) return sqrt(px * px + py * py)
    val t = ((px * bx + py * by) / len2).coerceIn(0.0, 1.0)
    val dx = px - t * bx
    val dy = py - t * by
    return sqrt(dx * dx + dy * dy)
  }
}

/**
 * 설계서 7장 파라미터. 서버 원격 설정(GET /locations/engine-config, 등급 정책 engine.*)에서 받습니다.
 * 이름은 서버 ENGINE_DEFAULTS(engine-params.ts)와 같습니다. 못 받았으면 설계서 초깃값
 */
data class EngineParams(
  val stationaryGeofenceRadiusM: Double = 150.0,
  val heartbeatIntervalSec: Long = 1800,
  val motionCheckTimeoutSec: Long = 30,
  val departMinDistanceM: Double = 40.0,
  val sendDistanceWalkM: Double = 40.0,
  val sendDistanceBikeM: Double = 100.0,
  val sendDistanceVehicleLowM: Double = 150.0,
  val sendDistanceVehicleHighM: Double = 400.0,
  val headingChangeDeg: Double = 30.0,
  val maxNoUpdateMovingSec: Long = 120,
  val batchIntervalSec: Long = 90,
  val stopSpeedKmh: Double = 2.0,
  val stopSpeedDurationSec: Long = 30,
  val stopConfirmWalkSec: Long = 90,
  val stopConfirmVehicleSec: Long = 180,
  val stopRadiusM: Double = 50.0,
  val liveIntervalSec: Long = 5,
  val liveMaxDurationSec: Long = 300,
  val liveKeepaliveSec: Long = 60,
  val accuracyRejectM: Double = 100.0,
  val speedOutlierKmh: Double = 300.0,
) {
  companion object {
    fun from(json: JSONObject?): EngineParams {
      val d = EngineParams()
      if (json == null) return d
      fun dbl(k: String, v: Double) = if (json.has(k)) json.optDouble(k, v).takeUnless { it.isNaN() } ?: v else v
      fun lng(k: String, v: Long) = dbl(k, v.toDouble()).toLong()
      return EngineParams(
        stationaryGeofenceRadiusM = dbl("stationaryGeofenceRadiusM", d.stationaryGeofenceRadiusM),
        heartbeatIntervalSec = lng("heartbeatIntervalSec", d.heartbeatIntervalSec),
        motionCheckTimeoutSec = lng("motionCheckTimeoutSec", d.motionCheckTimeoutSec),
        departMinDistanceM = dbl("departMinDistanceM", d.departMinDistanceM),
        sendDistanceWalkM = dbl("sendDistanceWalkM", d.sendDistanceWalkM),
        sendDistanceBikeM = dbl("sendDistanceBikeM", d.sendDistanceBikeM),
        sendDistanceVehicleLowM = dbl("sendDistanceVehicleLowM", d.sendDistanceVehicleLowM),
        sendDistanceVehicleHighM = dbl("sendDistanceVehicleHighM", d.sendDistanceVehicleHighM),
        headingChangeDeg = dbl("headingChangeDeg", d.headingChangeDeg),
        maxNoUpdateMovingSec = lng("maxNoUpdateMovingSec", d.maxNoUpdateMovingSec),
        batchIntervalSec = lng("batchIntervalSec", d.batchIntervalSec),
        stopSpeedKmh = dbl("stopSpeedKmh", d.stopSpeedKmh),
        stopSpeedDurationSec = lng("stopSpeedDurationSec", d.stopSpeedDurationSec),
        stopConfirmWalkSec = lng("stopConfirmWalkSec", d.stopConfirmWalkSec),
        stopConfirmVehicleSec = lng("stopConfirmVehicleSec", d.stopConfirmVehicleSec),
        stopRadiusM = dbl("stopRadiusM", d.stopRadiusM),
        liveIntervalSec = lng("liveIntervalSec", d.liveIntervalSec),
        liveMaxDurationSec = lng("liveMaxDurationSec", d.liveMaxDurationSec),
        liveKeepaliveSec = lng("liveKeepaliveSec", d.liveKeepaliveSec),
        accuracyRejectM = dbl("accuracyRejectM", d.accuracyRejectM),
        speedOutlierKmh = dbl("speedOutlierKmh", d.speedOutlierKmh),
      )
    }
  }
}
