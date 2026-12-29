package expo.modules.ramupingps.engine

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min

/** 엔진이 바라는 위치 요청. null = 위치를 받지 않음(GPS 꺼짐) */
data class LocRequest(val high: Boolean, val intervalMs: Long)

data class BatteryInfo(val level: Int?, val charging: Boolean, val powerSaving: Boolean)

enum class EngineTimer { MOTION_TIMEOUT, MOTION_RETRY, STOP_CONFIRM, BATCH, LIVE_END, BOOST_END }

/** 상태 머신이 바깥(안드로이드 서비스)에 시키는 일 */
interface EngineHost {
  fun now(): Long
  fun params(): EngineParams
  fun battery(): BatteryInfo
  /** core.desiredRequest() 대로 위치 요청을 다시 겁니다 */
  fun applyLocationRequest()
  /** 정지 지점 지오펜스. null = 지움 */
  fun setGeofence(center: Fix?, radiusM: Double)
  fun schedule(timer: EngineTimer, delayMs: Long)
  fun cancel(timer: EngineTimer)
  /** 위치를 큐에 넣습니다. immediate = 묶지 않고 바로 보냄 (설계서 8.3) */
  fun enqueuePoint(fix: Fix, event: String, immediate: Boolean)
  fun enqueueEvent(event: String, immediate: Boolean)
  /** 위치 한 번만 (정지 지점이 아직 없을 때) */
  fun requestSingleFix()
  /** CPU 를 잠깐 깨워 둡니다 (이동·정지 확인 타이머가 늦지 않게). 0 = 놓음 */
  fun hold(ms: Long)
  fun log(message: String)
  /** 상태가 바뀜 → 저장하고 앱 화면에 알림 */
  fun changed()
}

/**
 * 위치 엔진 상태 머신 (설계서 4장·5장 상태 전환표, 부록 3~5장).
 *
 * 표에 없는 전환은 하지 않습니다. 모든 수치는 EngineParams(서버 원격 설정)에서 읽습니다.
 * 안드로이드 API 를 직접 부르지 않고 EngineHost 를 통해서만 일을 시킵니다.
 */
class EngineCore(private val host: EngineHost) {
  var state = EngineState.OFF
    private set
  /** 정지 지점 (STATIONARY 의 지오펜스 중심, MOTION_CHECK 의 기준점) */
  var anchor: Fix? = null
    private set
  var stationarySince: Long? = null
    private set
  var lastValid: Fix? = null
    private set
  private var prevValid: Fix? = null
  var motion = Motion.STATIONARY
    private set
  var mode = Mode.WALK
    private set

  // 활동 인식 (설계서 6장)
  private var activityHint: Motion? = null
  private var activityAt = 0L

  // MOTION_CHECK (부록 3장)
  private var trigger = Trigger.START
  private var checkStartedAt = 0L
  private var checkPrevDist: Double? = null
  private var checkRetries = 0
  /** 이번 이동 확인에서 거리 조건(A·C)만 맞은 좌표가 연달아 몇 개인지. 거리만으로는 2개가 맞아야 출발 */
  private var checkFarCount = 0
  /** 머무는 중 재확인으로 한 번 측정을 부탁한 시각. 0 = 없음 (좌표를 받으면 0) */
  private var recheckAt = 0L
  /** 마지막으로 재확인을 부탁한 시각 (앱을 여닫을 때마다 재지 않게) */
  private var recheckAskedAt = 0L
  private var retryWaiting = false
  private val falseChecks = ArrayList<Long>()
  private var suppressUntil = 0L

  // MOVING (부록 4장)
  private var lastSent: Fix? = null
  private var lastSentAt = 0L
  private var lastSentHeading: Double? = null
  private var slowSince: Long? = null
  private var lowAccBest: Fix? = null
  private var boostUntil = 0L
  private var departAt = 0L
  /** 다음 묶음 전송 시각 (벽시계). 0 = 없음 */
  private var batchDueAt = 0L

  // STOP_CHECK (부록 5장)
  private var stopCenter: Fix? = null
  private var stopStartedAt = 0L
  private var stopMode = Mode.WALK
  /** 마지막으로 차량 모드였던 시각. 정지 확인 기준(차량 180초·도보 90초)을 정할 때 씁니다 */
  private var vehicleSeenAt = 0L

  // LIVE 덧씌움 (설계서 4.5·10장)
  var liveUntil = 0L
    private set
  var liveReason: String? = null
    private set
  private var liveIntervalSec = 5L
  private var lastLiveSentAt = 0L

  /** 서버가 '보는 친구 있음' 이라고 알려 준 시각 (위치 응답의 watched) */
  private var watchedAt = 0L

  /** 이번 LIVE 에서 마지막으로 '보는 중'이 확인된 시각 (LIVE 시작도 포함). 끄기 전 여유를 재는 기준 */
  private var liveWatchedAt = 0L

  private var lowBatterySent = false

  /**
   * 집 Wi-Fi (설계서 6장 "등록된 집 Wi-Fi 연결 시 '집에 있음' 확정", 20장 Q8 — 12-10 대표 결정 1차 포함).
   * homeFix = 등록할 때 잰 집 위치. 연결돼 있는 동안은 집에 있는 것으로 보고 걷기·지오펜스 같은 약한 신호로 GPS 를 켜지 않습니다.
   * 연결이 끊기면 집을 나선 것일 수 있어 바로 이동 확인을 합니다
   */
  var homeFix: Fix? = null
    private set
  var onHomeWifi = false
    private set

  /** 지표 (설계서 17.1). 생존 신호에 실어 보내고 비웁니다 */
  val stats = HashMap<String, Long>()

  val liveActive get() = liveReason != null && host.now() < liveUntil
  private val watched get() = host.now() - watchedAt < WATCHED_FRESH_MS
  private val p get() = host.params()

  // ───────────────────────── 켜기·끄기 ─────────────────────────

  /** 공유 켜기 / 앱 시작 (설계서 4.6 복귀: 이동 확인 1회 후 정지 또는 이동) */
  fun enable() {
    if (state != EngineState.OFF) return
    log("엔진 켜짐")
    startMotionCheck(Trigger.START)
  }

  /** 공유 끄기 (설계서 4.6). sendOff = 'SHARING_OFF' 1건 보냄 */
  fun disable(sendOff: Boolean) {
    if (sendOff) host.enqueueEvent("SHARING_OFF", true)
    state = EngineState.OFF
    liveReason = null
    stopCenter = null
    retryWaiting = false
    for (t in EngineTimer.values()) host.cancel(t)
    batchDueAt = 0
    host.setGeofence(null, 0.0)
    host.hold(0)
    host.applyLocationRequest()
    log("엔진 꺼짐 (공유 끔 ${if (sendOff) "알림" else "조용히"})")
    host.changed()
  }

  // ───────────────────────── 바라는 위치 요청 ─────────────────────────

  fun desiredRequest(): LocRequest? {
    if (state == EngineState.OFF) return null
    if (liveActive) return LocRequest(true, liveIntervalSec * 1000)
    val minimal = minimalMode()
    return when (state) {
      EngineState.STATIONARY -> null
      EngineState.MOTION_CHECK -> if (retryWaiting) null else LocRequest(true, 2_000)
      EngineState.MOVING -> when {
        minimal -> LocRequest(false, 60_000)
        mode == Mode.WALK -> LocRequest(host.now() < boostUntil, 10_000)
        mode == Mode.BIKE -> LocRequest(true, 5_000)
        else -> LocRequest(true, 3_000)
      }
      EngineState.STOP_CHECK -> LocRequest(false, if (minimal) 60_000 else 15_000)
      EngineState.OFF -> null
    }
  }

  // ───────────────────────── 위치 수신 ─────────────────────────

  fun onFix(fix: Fix) {
    if (state == EngineState.OFF) return
    val now = host.now()
    // 8.1 유효 좌표 필터
    if (now - fix.time > STALE_FIX_MS) return log("오래된 캐시 좌표 버림 (${(now - fix.time) / 1000}초 전)")
    if (fix.lat == 0.0 && fix.lng == 0.0 || fix.lat !in -90.0..90.0 || fix.lng !in -180.0..180.0) return log("범위 밖 좌표 버림")
    val prev = lastValid
    if (prev != null) {
      val dt = (fix.time - prev.time) / 1000.0
      val d = Geo.distanceM(prev, fix)
      if (dt > 0 && d / dt * 3.6 > p.speedOutlierKmh) return log("튀는 좌표 버림 (${(d / dt * 3.6).toInt()}km/h)")
      if (dt <= 0 && d > 1000) return log("시각이 거꾸로인 먼 좌표 버림")
    }
    val good = fix.accuracy <= p.accuracyRejectM
    if (good) {
      prevValid = lastValid
      lastValid = fix
    }

    // LIVE: 좌표를 바로 보냅니다 (설계서 4.5). 이동 중이면 마지막 전송 위치도 이걸로
    if (liveActive && now - lastLiveSentAt >= liveIntervalSec * 800) {
      lastLiveSentAt = now
      host.enqueuePoint(fix, "LIVE", true)
      if (state == EngineState.MOVING && good) markSent(fix, headingOf(fix))
    }

    flushBatchIfDue()

    when (state) {
      EngineState.MOTION_CHECK -> if (good) onMotionCheckFix(fix)
      EngineState.MOVING -> onMovingFix(fix, good)
      EngineState.STOP_CHECK -> if (good) onStopCheckFix(fix)
      EngineState.STATIONARY -> if (good && anchor == null && !onHomeWifi) {
        // 정지 지점이 아직 없음 (켜자마자 좌표를 못 받았던 경우)
        anchor = fix
        host.setGeofence(fix, p.stationaryGeofenceRadiusM)
        log("정지 지점 잡음 (오차 ${fix.accuracy.toInt()}m)")
      } else if (good && recheckAt > 0 && now - recheckAt < RECHECK_WAIT_MS) {
        onRecheckFix(fix)
      }
      EngineState.OFF -> Unit
    }
    host.changed()
  }

  // ───────────────────────── STATIONARY → MOTION_CHECK ─────────────────────────

  fun onGeofenceExit() {
    if (state != EngineState.STATIONARY) return
    // 집 Wi-Fi 에 붙어 있으면 실내 좌표가 흔들려 생긴 이탈입니다
    if (onHomeWifi) return log("지오펜스 이탈 — 집 Wi-Fi 연결 중이라 건너뜀")
    log("지오펜스 이탈")
    startMotionCheck(Trigger.GEOFENCE)
  }

  /** 활동 인식 전환 (Activity Recognition Transition API). enter = 그 활동이 시작됨 */
  fun onActivity(activity: Motion, enter: Boolean) {
    if (!enter) return
    activityHint = activity
    activityAt = host.now()
    when (state) {
      EngineState.STATIONARY -> if (onHomeWifi) {
        // 집 Wi-Fi 연결 중: 집 안에서 움직이는 것. 나가면 Wi-Fi 가 끊기면서 이동 확인을 합니다
        if (activity != Motion.STATIONARY) log("${activity.name} 감지 — 집 Wi-Fi 연결 중이라 건너뜀")
      } else when (activity) {
        Motion.VEHICLE -> startMotionCheck(Trigger.VEHICLE)
        Motion.CYCLING -> startMotionCheck(Trigger.BICYCLE)
        Motion.WALKING, Motion.RUNNING ->
          // 3.6 재확인 억제: 걷기 감지만 막고 지오펜스·차량은 막지 않습니다
          if (host.now() < suppressUntil) log("걷기 감지 — 재확인 억제 중이라 건너뜀") else startMotionCheck(Trigger.WALK)
        else -> Unit
      }
      // 3.4: 걷기를 잠깐 보냈다가 곧 정지 → 집 안 이동
      EngineState.MOTION_CHECK -> if (activity == Motion.STATIONARY && !trigger.strong) nonMove("활동 인식이 곧 정지로 돌아옴")
      EngineState.MOVING -> {
        if (activity == Motion.STATIONARY) lastValid?.let { toStopCheck(it, "활동 인식 정지") }
        else updateMode(lastValid)
      }
      else -> Unit
    }
    host.changed()
  }

  /**
   * 집 Wi-Fi 연결 상태가 바뀜 (서비스가 Wi-Fi 연결·끊김마다 부름). home = 등록된 집 (없으면 null)
   */
  fun onWifi(connectedHome: Boolean, home: Fix?) {
    homeFix = home
    val was = onHomeWifi
    onHomeWifi = connectedHome && home != null
    if (state == EngineState.OFF || was == onHomeWifi) return
    val h = home
    if (onHomeWifi && h != null) {
      val atHome = h.copy(time = host.now(), speed = null, bearing = null, provider = "wifi")
      log("집 Wi-Fi 연결")
      when (state) {
        // 이동 중·정지 확인 중에 집 Wi-Fi 가 잡힘 → 집 도착 확정
        EngineState.MOVING, EngineState.STOP_CHECK -> {
          host.enqueuePoint(atHome, "ARRIVE", true)
          bump("arrives")
          bump("transitions")
          stopCenter = null
          log("집 도착 (Wi-Fi)")
          enterStationary(atHome, fromStop = true)
        }
        EngineState.MOTION_CHECK -> {
          host.cancel(EngineTimer.MOTION_TIMEOUT)
          host.cancel(EngineTimer.MOTION_RETRY)
          enterStationary(atHome, fromStop = trigger == Trigger.START)
        }
        EngineState.STATIONARY -> {
          // 다른 곳을 정지 지점으로 잡고 있었으면(실내 오차) 집으로 바로잡습니다
          val a = anchor
          if (a == null || Geo.distanceM(a, atHome) > p.stationaryGeofenceRadiusM) {
            if (a != null) host.enqueuePoint(atHome, "ARRIVE", true)
            enterStationary(atHome, fromStop = a != null)
          }
        }
        EngineState.OFF -> Unit
      }
    } else if (!onHomeWifi) {
      log("집 Wi-Fi 끊김")
      if (state == EngineState.STATIONARY) startMotionCheck(Trigger.WIFI)
    }
    host.changed()
  }

  private fun startMotionCheck(t: Trigger) {
    if (state != EngineState.STATIONARY && state != EngineState.OFF) return
    state = EngineState.MOTION_CHECK
    trigger = t
    checkStartedAt = host.now()
    checkPrevDist = null
    checkFarCount = 0
    checkRetries = 0
    retryWaiting = false
    bump("motionChecks")
    bump("transitions")
    host.schedule(EngineTimer.MOTION_TIMEOUT, p.motionCheckTimeoutSec * 1000)
    host.hold(p.motionCheckTimeoutSec * 1000 + 10_000)
    host.applyLocationRequest()
    log("이동 확인 시작 (${t.name})")
    host.changed()
  }

  /** 부록 3.3 이동 판정 조건 A~D */
  private fun onMotionCheckFix(fix: Fix) {
    val a = anchor
    if (a == null) {
      // 기준점이 없으면(처음 켬) 첫 좌표가 기준점입니다
      anchor = fix
      return
    }
    // 첫 좌표 기준점이 나빴으면 더 좋은 좌표로 바꿉니다 (처음 켤 때만)
    if (trigger == Trigger.START && fix.accuracy < a.accuracy && Geo.distanceM(a, fix) < a.accuracy) {
      anchor = fix
      return
    }
    val d = Geo.distanceM(a, fix)
    val reasons = ArrayList<String>()
    // A. 거리: max(40m, 두 정확도 합)
    if (d > max(p.departMinDistanceM, a.accuracy + fix.accuracy)) reasons.add("A")
    // B. 연속 멀어짐: 30m 이상인 좌표가 두 번, 두 번째가 더 멂
    val prevD = checkPrevDist
    if (d >= 30 && prevD != null && prevD >= 30 && d > prevD) reasons.add("B")
    checkPrevDist = if (d >= 30) d else null
    // C. 지오펜스 이탈로 시작했고 좌표도 반경 밖
    if ((trigger == Trigger.GEOFENCE || trigger == Trigger.WIFI || trigger == Trigger.RECHECK) && d > p.stationaryGeofenceRadiusM) reasons.add("C")
    // D. 차량(최근 활동 인식) + 속도 3m/s 이상
    if (activityHint == Motion.VEHICLE && host.now() - activityAt < 5 * 60_000 && (fix.speed ?: 0.0) >= 3.0) reasons.add("D")
    if (reasons.isEmpty()) {
      checkFarCount = 0
      return
    }
    // 12-29: 도착 4분 뒤 실내에서 튄 좌표 하나로 '출발' → 엉뚱한 곳에 도착. 거리 조건만 맞았으면 다음 좌표도 멀어야 출발합니다.
    // 차량 속도(D)·연속 멀어짐(B)은 이미 근거가 둘이라 바로 출발. 처음 켬(START)은 원래대로
    checkFarCount++
    val distanceOnly = "B" !in reasons && "D" !in reasons
    if (distanceOnly && trigger != Trigger.START && checkFarCount < 2) {
      log("이동 확인 — 멀리 찍힌 좌표 1개 (${d.toInt()}m, 오차 ${fix.accuracy.toInt()}m), 다음 좌표로 확인")
      return
    }
    toMoving(fix, "조건 ${reasons.joinToString("")}, ${d.toInt()}m")
  }

  /**
   * 머무는 중 재확인 (12-29). 15분마다(생존 신호)·앱을 열 때 한 번 잽니다.
   * 정지 지점에서 멀리 찍히면 이동 확인으로 넘어가 GPS 로 다시 봅니다 (거기서도 좌표 2개가 멀어야 출발).
   * 엉뚱한 곳에 굳어 있었으면 이걸로 실제 자리로 옮겨집니다. 가까우면 아무것도 하지 않습니다
   */
  fun recheck(why: String) {
    if (state != EngineState.STATIONARY || anchor == null || onHomeWifi) return
    // 앱을 여닫을 때마다 재지 않게, 기다리는 중이면 건너뜁니다
    if (recheckAskedAt > 0 && host.now() - recheckAskedAt < RECHECK_WAIT_MS) return
    recheckAt = host.now()
    recheckAskedAt = recheckAt
    host.requestSingleFix()
    log("머무는 중 재확인 ($why)")
  }

  private fun onRecheckFix(fix: Fix) {
    recheckAt = 0
    val a = anchor ?: return
    val d = Geo.distanceM(a, fix)
    bump("rechecks")
    if (d > max(p.stationaryGeofenceRadiusM, a.accuracy + fix.accuracy)) {
      bump("recheckMoves")
      log("재확인 — 정지 지점에서 ${d.toInt()}m (오차 ${fix.accuracy.toInt()}m), 이동 확인")
      startMotionCheck(Trigger.RECHECK)
    }
  }

  /** 3.4 비이동 → 정지로 복귀. 지오펜스는 그대로, 서버 전송 없음 */
  private fun nonMove(reason: String) {
    if (state != EngineState.MOTION_CHECK) return
    val now = host.now()
    if (trigger != Trigger.START) {
      bump("falseMotionChecks")
      falseChecks.add(now)
      falseChecks.removeAll { now - it > 10 * 60_000 }
      // 3.6: 10분 안에 3회 → 5분 동안 걷기 감지 무시
      if (falseChecks.size >= 3) {
        suppressUntil = now + 5 * 60_000
        falseChecks.clear()
        log("헛걸림 3회 — 5분 동안 걷기 감지 억제")
      }
    }
    host.cancel(EngineTimer.MOTION_TIMEOUT)
    host.cancel(EngineTimer.MOTION_RETRY)
    log("이동 아님: $reason")
    enterStationary(if (trigger == Trigger.START) bestStopFix() else anchor, fromStop = trigger == Trigger.START)
  }

  // ───────────────────────── MOVING ─────────────────────────

  private fun toMoving(fix: Fix, reason: String) {
    state = EngineState.MOVING
    host.cancel(EngineTimer.MOTION_TIMEOUT)
    host.cancel(EngineTimer.MOTION_RETRY)
    host.hold(0)
    retryWaiting = false
    stationarySince = null
    slowSince = null
    lowAccBest = null
    host.setGeofence(null, 0.0)
    // 지난 이동의 차량 모드가 남지 않게 새 이동은 걷기에서 시작해 속도로 다시 정합니다
    mode = Mode.WALK
    updateMode(fix)
    departAt = host.now()
    bump("departs")
    bump("transitions")
    // 출발은 묶지 않고 즉시 (설계서 4.2)
    host.enqueuePoint(fix, "DEPART", true)
    markSent(fix, headingOf(fix))
    scheduleBatch()
    host.applyLocationRequest()
    log("출발 ($reason)")
  }

  private fun onMovingFix(fix: Fix, good: Boolean) {
    val now = host.now()
    if (!good) {
      // 4.4: 정확도가 나쁜 좌표는 빼되, 2분 동안 더 나은 게 없으면 가장 좋은 값을 보냅니다. 측정은 잠깐 강화
      if (lowAccBest == null || fix.accuracy < lowAccBest!!.accuracy) lowAccBest = fix
      boost()
      if (now - lastSentAt >= LOW_ACC_FALLBACK_MS) lowAccBest?.let {
        sendMove(it, headingOf(it), "정확도 낮음 대체")
        lowAccBest = null
      }
      return
    }
    lowAccBest = null
    updateMode(fix)
    if (mode == Mode.WALK && fix.accuracy > p.sendDistanceWalkM) boost()

    // 정지 확인 시작: 저속(STOP_SPEED)이 STOP_SPEED_DURATION 이상 (부록 5장)
    val speed = speedOf(fix)
    if (speed != null && speed * 3.6 < p.stopSpeedKmh) {
      val since = slowSince ?: fix.time.also { slowSince = it }
      if (fix.time - since >= p.stopSpeedDurationSec * 1000) return toStopCheck(fix, "저속 ${p.stopSpeedDurationSec}초")
    } else {
      slowSince = null
    }

    // 전송 조건 ①②③ — 기준은 '마지막 전송 위치' (부록 4장)
    val sent = lastSent ?: return sendMove(fix, headingOf(fix), "첫 이동 좌표")
    val factor = batteryFactors()
    val d = Geo.distanceM(sent, fix)
    val heading = headingOf(fix)
    val prevHeading = lastSentHeading
    val c1 = d >= sendDistance() * factor.distance
    val c2 = d >= 20 && heading != null && prevHeading != null && Geo.angleDiff(heading, prevHeading) >= p.headingChangeDeg
    val c3 = now - lastSentAt >= p.maxNoUpdateMovingSec * 1000 * factor.noUpdate
    if (c1 || c2 || c3) sendMove(fix, heading, if (c1) "거리" else if (c2) "방향" else "최대 무갱신")
  }

  private fun sendMove(fix: Fix, heading: Double?, why: String) {
    // 배터리 5% 이하: 이동 전송 중지 (설계서 9장 최소 모드)
    if (minimalMode()) return
    // 보는 친구가 있으면 즉시, 없으면 묶음 (설계서 4.3)
    val immediate = watched || liveActive
    host.enqueuePoint(fix, "MOVE", immediate)
    markSent(fix, heading)
    // 묶음 타이머는 출발 때 걸려 주기마다 다시 걸립니다. 여기서 다시 걸면 점이 생길 때마다 처음부터 세어
    // 계속 움직이는 동안 묶음이 안 나갔습니다 (12-15 확인). 그래서 여기서는 건드리지 않습니다
    log("이동 전송 ($why${if (immediate) ", 즉시" else ""})")
  }

  private fun markSent(fix: Fix, heading: Double?) {
    lastSent = fix
    lastSentAt = host.now()
    lastSentHeading = heading ?: lastSentHeading
  }

  /** 부록 4.3: 1m/s 이상이면 OS 방향, 아니면 마지막 전송 위치에서 이은 방향 */
  private fun headingOf(fix: Fix): Double? {
    val s = fix.speed
    if (s != null && s >= 1.0 && fix.bearing != null) return fix.bearing
    val from = lastSent ?: prevValid ?: return null
    return if (Geo.distanceM(from, fix) >= 5) Geo.bearing(from, fix) else null
  }

  private fun speedOf(fix: Fix): Double? {
    fix.speed?.let { return it }
    val prev = prevValid ?: return null
    val dt = (fix.time - prev.time) / 1000.0
    return if (dt > 0) Geo.distanceM(prev, fix) / dt else null
  }

  /** 부록 4.2: 속도가 활동 인식보다 우선 */
  private fun updateMode(fix: Fix?) {
    val kmh = fix?.let { speedOf(it) }?.times(3.6)
    val hint = if (host.now() - activityAt < 5 * 60_000) activityHint else null
    mode = when {
      kmh != null && kmh >= 60 -> Mode.VEHICLE_HIGH
      kmh != null && kmh >= 30 -> Mode.VEHICLE_LOW
      kmh != null && kmh >= 12 -> if (hint == Motion.VEHICLE) Mode.VEHICLE_LOW else Mode.BIKE
      kmh != null && kmh > 0 -> if (hint == Motion.VEHICLE) Mode.VEHICLE_LOW else Mode.WALK
      hint == Motion.VEHICLE -> Mode.VEHICLE_LOW
      hint == Motion.CYCLING -> Mode.BIKE
      else -> Mode.WALK
    }
    motion = when (mode) {
      Mode.WALK -> if (hint == Motion.RUNNING) Motion.RUNNING else Motion.WALKING
      Mode.BIKE -> Motion.CYCLING
      Mode.VEHICLE_LOW, Mode.VEHICLE_HIGH -> Motion.VEHICLE
    }
    if (mode == Mode.VEHICLE_LOW || mode == Mode.VEHICLE_HIGH) vehicleSeenAt = host.now()
  }

  private fun sendDistance(): Double = when (mode) {
    Mode.WALK -> p.sendDistanceWalkM
    Mode.BIKE -> p.sendDistanceBikeM
    Mode.VEHICLE_LOW -> p.sendDistanceVehicleLowM
    Mode.VEHICLE_HIGH -> p.sendDistanceVehicleHighM
  }

  private fun boost() {
    val was = host.now() < boostUntil
    boostUntil = host.now() + 60_000
    if (!was && state == EngineState.MOVING && mode == Mode.WALK) {
      host.schedule(EngineTimer.BOOST_END, 61_000)
      host.applyLocationRequest()
    }
  }

  // ───────────────────────── STOP_CHECK ─────────────────────────

  private fun toStopCheck(fix: Fix, reason: String) {
    state = EngineState.STOP_CHECK
    stopCenter = fix
    stopStartedAt = host.now()
    // 감속·정차 중 좌표는 속도가 낮아 모드가 걷기로 바뀌어 있습니다. 최근 10분 안에 차량이었으면 차량 기준(180초)으로
    // 봐야 신호 대기·정류장 정차가 도착으로 끊기지 않습니다 (12-24 가상 주행 시험: 100초 신호에서 90초 기준으로 잡힘).
    // 10분인 까닭: 버스가 20km/h 로 천천히 가다 2분 신호에 걸리면 3분으론 차량 기억이 지나 버림 (시뮬레이션)
    stopMode = if (host.now() - vehicleSeenAt < VEHICLE_RECENT_MS) Mode.VEHICLE_LOW else mode
    slowSince = null
    bump("transitions")
    val confirm = confirmSec()
    host.schedule(EngineTimer.STOP_CONFIRM, confirm * 1000)
    host.hold(confirm * 1000 + 15_000)
    host.applyLocationRequest()
    log("정지 확인 시작 ($reason, ${confirm}초 관찰)")
  }

  /** 도보 90초, 차량 180초 (신호 대기 고려) */
  private fun confirmSec() = if (stopMode == Mode.VEHICLE_LOW || stopMode == Mode.VEHICLE_HIGH) p.stopConfirmVehicleSec else p.stopConfirmWalkSec

  private fun onStopCheckFix(fix: Fix) {
    val c = stopCenter ?: return
    val d = Geo.distanceM(c, fix)
    if (d > max(p.stopRadiusM, fix.accuracy)) {
      // 다시 움직임 → 같은 이동 구간 계속
      state = EngineState.MOVING
      stopCenter = null
      host.cancel(EngineTimer.STOP_CONFIRM)
      host.hold(0)
      bump("transitions")
      host.applyLocationRequest()
      log("다시 이동 (${d.toInt()}m)")
      return
    }
    if (host.now() - stopStartedAt >= confirmSec() * 1000) arrive()
  }

  /**
   * 정지 확인 시간이 다 됨. 그동안 좌표가 끊겼으면(지하철 터널·지하 구간) 멈춘 건지 알 수 없으니 도착을 미룹니다.
   * 12-24 가상 전철 시험: 역 정차 뒤 지하 2분 동안 좌표가 없자 도착으로 끊고, 나와서 새 출발로 잡아 이동이 둘로 쪼개짐.
   * 마지막 좌표에서 10분이 넘으면 그때는 도착으로 봅니다 (이동 중 10분 좌표 끊김으로 들어온 정지 확인은 바로 도착)
   */
  private fun arriveOrWait() {
    val now = host.now()
    val lastFixAt = lastValid?.time ?: 0
    if (now - lastFixAt > STOP_NO_FIX_MS && now - lastFixAt < STOP_NO_FIX_MAX_MS) {
      host.schedule(EngineTimer.STOP_CONFIRM, 60_000)
      host.hold(75_000)
      log("정지 확인 — 좌표가 ${(now - lastFixAt) / 1000}초째 없어 도착 판정 미룸")
      return
    }
    arrive()
  }

  /** 정지 확정: 도착(ARRIVE) 즉시 전송, 묶음 큐도 비움, 새 지오펜스, GPS 끔 */
  private fun arrive() {
    val f = bestStopFix() ?: stopCenter ?: lastValid ?: return
    host.enqueuePoint(f, "ARRIVE", true)
    bump("arrives")
    bump("transitions")
    if (departAt > 0) log("도착 (이동 ${(host.now() - departAt) / 60_000}분)")
    stopCenter = null
    enterStationary(f, fromStop = true)
  }

  /** 정지 지점으로 쓸 좌표: 최근 좌표 중 정확도가 가장 좋은 것 */
  private fun bestStopFix(): Fix? {
    val candidates = listOfNotNull(lastValid, stopCenter, prevValid).filter { host.now() - it.time < 10 * 60_000 }
    return candidates.minByOrNull { it.accuracy }
  }

  private fun enterStationary(center: Fix?, fromStop: Boolean) {
    state = EngineState.STATIONARY
    motion = Motion.STATIONARY
    retryWaiting = false
    if (center != null) anchor = center
    if (fromStop || stationarySince == null) stationarySince = host.now()
    host.cancel(EngineTimer.STOP_CONFIRM)
    host.cancel(EngineTimer.BATCH)
    batchDueAt = 0
    host.cancel(EngineTimer.BOOST_END)
    host.hold(0)
    val a = anchor
    if (a != null) host.setGeofence(a, p.stationaryGeofenceRadiusM) else host.requestSingleFix()
    host.applyLocationRequest()
    log("정지 (${if (a != null) "지오펜스 ${p.stationaryGeofenceRadiusM.toInt()}m" else "지점 없음, 한 번 측정"})")
  }

  // ───────────────────────── 타이머 ─────────────────────────

  /**
   * 묶음 타이머. Handler 타이머는 폰이 잠든 동안 멈추는 시계(uptime)라 15분이 20~35분으로 밀렸습니다
   * (12-19 주행 시험, 서버 수신 기록). 그래서 벽시계 시각도 적어 두고, 좌표·생존 신호가 올 때 지났으면 바로 보냅니다
   */
  private fun scheduleBatch() {
    batchDueAt = host.now() + p.batchIntervalSec * 1000
    host.schedule(EngineTimer.BATCH, p.batchIntervalSec * 1000)
  }

  private fun flushBatchIfDue() {
    if (batchDueAt == 0L || host.now() < batchDueAt) return
    if (state != EngineState.MOVING && state != EngineState.STOP_CHECK) return
    host.enqueueEvent(FLUSH_ONLY, true)
    scheduleBatch()
    log("묶음 전송 (타이머 늦음, 시각으로 보냄)")
  }

  fun onTimer(timer: EngineTimer) {
    when (timer) {
      EngineTimer.MOTION_TIMEOUT -> onMotionTimeout()
      EngineTimer.MOTION_RETRY -> if (state == EngineState.MOTION_CHECK && retryWaiting) {
        retryWaiting = false
        checkStartedAt = host.now()
        host.schedule(EngineTimer.MOTION_TIMEOUT, p.motionCheckTimeoutSec * 1000)
        host.hold(p.motionCheckTimeoutSec * 1000 + 10_000)
        host.applyLocationRequest()
        log("이동 확인 재시도 ${checkRetries}회")
      }
      EngineTimer.STOP_CONFIRM -> if (state == EngineState.STOP_CHECK) arriveOrWait()
      EngineTimer.BATCH -> if (state == EngineState.MOVING || state == EngineState.STOP_CHECK) {
        host.enqueueEvent(FLUSH_ONLY, true)
        scheduleBatch()
      }
      EngineTimer.LIVE_END -> if (liveReason != null && host.now() >= liveUntil - 500) stopLive("최대 시간")
      EngineTimer.BOOST_END -> host.applyLocationRequest()
    }
    host.changed()
  }

  /** 부록 3.5 시간 초과 */
  private fun onMotionTimeout() {
    if (state != EngineState.MOTION_CHECK) return
    if (trigger == Trigger.START) {
      // 처음 켬: 움직임이 확인되지 않았으면 지금 자리에 머무는 중
      nonMove("처음 켬, 이동 없음")
      return
    }
    val gotFix = (lastValid?.time ?: 0) >= checkStartedAt
    // 강한 신호(지오펜스·차량)인데 좌표를 못 받음 → 엘리베이터·지하 주차장일 수 있어 60초 뒤 재시도 (최대 2회)
    if (trigger.strong && !gotFix && checkRetries < 2) {
      checkRetries++
      retryWaiting = true
      host.hold(0)
      host.schedule(EngineTimer.MOTION_RETRY, 60_000)
      host.applyLocationRequest()
      log("이동 확인 시간 초과 — 60초 뒤 재시도")
      return
    }
    nonMove(if (gotFix) "시간 초과, 오차 범위 안" else "시간 초과, 좌표 없음")
  }

  // ───────────────────────── LIVE ─────────────────────────

  /**
   * LIVE 시작 (설계서 4.5). reason = live(친구가 봄) / sos.
   * 배터리 5% 이하면 거절 (SOS 는 예외), 충전 중이면 최대 2배, 20% 이하면 최대 2분 (설계서 9장)
   */
  fun startLive(durationSec: Long, intervalSec: Long, reason: String): Boolean {
    if (state == EngineState.OFF) return false
    val b = host.battery()
    val low = b.level != null && !b.charging
    if (reason != "sos" && low && b.level!! <= 5) {
      log("LIVE 거절 (배터리 ${b.level}%)")
      return false
    }
    val maxSec = when {
      reason == "sos" -> durationSec
      b.charging -> p.liveMaxDurationSec * 2
      low && b.level!! <= 20 -> min(120L, p.liveMaxDurationSec)
      else -> p.liveMaxDurationSec
    }
    val wasLive = liveActive
    liveReason = reason
    liveIntervalSec = max(1L, intervalSec)
    liveUntil = max(if (wasLive) liveUntil else 0L, host.now() + min(durationSec, maxSec) * 1000)
    host.schedule(EngineTimer.LIVE_END, liveUntil - host.now())
    if (!wasLive) {
      lastLiveSentAt = 0
      liveWatchedAt = host.now()
      host.applyLocationRequest()
      // 푸시에 바로 답합니다: GPS 를 기다리지 않고 지금 위치(저전력)를 먼저 한 번 보냅니다.
      // 서버는 60초 안에 아무것도 안 오면 '응답없음' 으로 봅니다 (12-15 대표 결정)
      host.requestSingleFix()
      log("LIVE 시작 ($reason, ${liveIntervalSec}초 간격, ${(liveUntil - host.now()) / 1000}초)")
    }
    host.changed()
    return true
  }

  fun stopLive(why: String) {
    if (liveReason == null) return
    liveReason = null
    liveUntil = 0
    host.cancel(EngineTimer.LIVE_END)
    host.applyLocationRequest()
    log("LIVE 끝 ($why)")
    host.changed()
  }

  /**
   * 서버 응답: 보는 친구가 있는지. LIVE 연장·종료 (설계서 10장 7·8번).
   *
   * '보는 사람 없음' 한 번에 바로 끄지 않고 [LIVE_UNWATCHED_GRACE_MS] 동안은 계속 보냅니다.
   * 보는 폰이 재연결하는 사이(앱 복귀·네트워크 끊김)나 푸시가 소켓보다 먼저 닿았을 때 한 번 '없음'이 와도
   * LIVE 가 꺼지면 서버는 1분 동안 다시 깨우지 못해 친구가 멈춰 보였습니다 (12-26 검토)
   */
  fun onUploadResult(watchedNow: Boolean) {
    if (watchedNow) watchedAt = host.now() else watchedAt = 0
    if (liveReason == "live") {
      if (watchedNow) {
        liveWatchedAt = host.now()
        startLive(p.liveMaxDurationSec, liveIntervalSec, "live")
      } else if (host.now() - liveWatchedAt >= LIVE_UNWATCHED_GRACE_MS) {
        stopLive("보는 사람 없음")
      }
    }
  }

  // ───────────────────────── 생존 신호·배터리 ─────────────────────────

  /** 생존 신호 시각 (알람). 정지 지점이 없으면 한 번 측정합니다 */
  fun onHeartbeat() {
    if (state == EngineState.OFF) return
    flushBatchIfDue()
    host.enqueueEvent("HEARTBEAT", true)
    if (state == EngineState.STATIONARY && anchor == null) host.requestSingleFix()
    // 머무는 중이면 한 번 재서 정지 지점이 맞는지 봅니다 (12-29 대표 폰: 틀린 자리에 5시간 43분)
    else if (state == EngineState.STATIONARY && !liveActive) recheck("생존 신호")
    // 이동 확인·정지 확인이 타이머를 놓쳐 멈춰 있으면 정리합니다 (안드로이드가 프로세스를 재운 경우)
    val now = host.now()
    if (state == EngineState.MOTION_CHECK && !retryWaiting && now - checkStartedAt > (p.motionCheckTimeoutSec + 120) * 1000) onMotionTimeout()
    if (state == EngineState.STOP_CHECK && now - stopStartedAt > (confirmSec() + 120) * 1000) arriveOrWait()
    if (state == EngineState.MOVING && now - (lastValid?.time ?: 0) > STUCK_MOVING_MS) {
      // 이동 중인데 10분 넘게 좌표가 없음 → 마지막 좌표에서 멈춘 것으로 봅니다
      lastValid?.let { toStopCheck(it, "좌표 끊김") }
    }
    host.changed()
  }

  /** 생존 신호 주기: 배터리 20% 이하면 60분 (설계서 9장) */
  fun heartbeatIntervalMs(): Long {
    val b = host.battery()
    val low = b.level != null && !b.charging && b.level <= 20
    return (if (low) max(3600L, p.heartbeatIntervalSec) else p.heartbeatIntervalSec) * 1000
  }

  /** 배터리 5% 이하 진입: LOW_BATTERY 와 마지막 위치를 1회 (설계서 5장, 9장) */
  fun onBattery() {
    if (state == EngineState.OFF) return
    val b = host.battery()
    val level = b.level ?: return
    if (!b.charging && level <= 5 && !lowBatterySent) {
      lowBatterySent = true
      val f = lastValid
      if (f != null) host.enqueuePoint(f, "LOW_BATTERY", true) else host.enqueueEvent("LOW_BATTERY", true)
      if (liveReason == "live") stopLive("배터리 부족")
      log("배터리 ${level}% — 최소 모드")
      host.applyLocationRequest()
      host.changed()
    } else if (lowBatterySent && (b.charging || level > 10)) {
      lowBatterySent = false
      host.applyLocationRequest()
      host.changed()
    }
  }

  fun minimalMode(): Boolean {
    val b = host.battery()
    return !b.charging && b.level != null && b.level <= 5
  }

  private data class Factors(val distance: Double, val noUpdate: Double)

  /** 설계서 부록 4.6 */
  private fun batteryFactors(): Factors {
    val b = host.battery()
    return when {
      b.charging -> Factors(0.7, 1.0)
      b.level != null && b.level <= 20 -> Factors(2.0, 2.0)
      else -> Factors(1.0, 1.0)
    }
  }

  // ───────────────────────── 저장·복원 ─────────────────────────

  fun bump(key: String, by: Long = 1) {
    stats[key] = (stats[key] ?: 0) + by
  }

  private fun log(message: String) = host.log("[${state.name}] $message")

  fun toJson(): JSONObject = JSONObject()
    .put("state", state.name)
    .put("anchor", anchor?.toJson() ?: JSONObject.NULL)
    .put("stationarySince", stationarySince ?: JSONObject.NULL)
    .put("lastValid", lastValid?.toJson() ?: JSONObject.NULL)
    .put("motion", motion.name)
    .put("mode", mode.name)
    .put("trigger", trigger.name)
    .put("checkStartedAt", checkStartedAt)
    .put("checkRetries", checkRetries)
    .put("retryWaiting", retryWaiting)
    .put("suppressUntil", suppressUntil)
    .put("falseChecks", JSONArray(falseChecks))
    .put("lastSent", lastSent?.toJson() ?: JSONObject.NULL)
    .put("lastSentAt", lastSentAt)
    .put("lastSentHeading", lastSentHeading ?: JSONObject.NULL)
    .put("departAt", departAt)
    .put("stopCenter", stopCenter?.toJson() ?: JSONObject.NULL)
    .put("stopStartedAt", stopStartedAt)
    .put("stopMode", stopMode.name)
    .put("liveUntil", liveUntil)
    .put("liveReason", liveReason ?: JSONObject.NULL)
    .put("liveIntervalSec", liveIntervalSec)
    .put("watchedAt", watchedAt)
    .put("lowBatterySent", lowBatterySent)
    .put("stats", JSONObject(stats.mapValues { it.value } as Map<*, *>))

  /** 프로세스가 죽었다 살아나면 저장해 둔 상태에서 이어갑니다. 타이머는 다시 겁니다 */
  fun restore(o: JSONObject) {
    state = runCatching { EngineState.valueOf(o.optString("state")) }.getOrDefault(EngineState.OFF)
    anchor = Fix.fromJson(o.optJSONObject("anchor"))
    stationarySince = if (o.isNull("stationarySince")) null else o.optLong("stationarySince")
    lastValid = Fix.fromJson(o.optJSONObject("lastValid"))
    motion = runCatching { Motion.valueOf(o.optString("motion")) }.getOrDefault(Motion.STATIONARY)
    mode = runCatching { Mode.valueOf(o.optString("mode")) }.getOrDefault(Mode.WALK)
    trigger = runCatching { Trigger.valueOf(o.optString("trigger")) }.getOrDefault(Trigger.START)
    checkStartedAt = o.optLong("checkStartedAt")
    checkRetries = o.optInt("checkRetries")
    retryWaiting = o.optBoolean("retryWaiting")
    suppressUntil = o.optLong("suppressUntil")
    falseChecks.clear()
    o.optJSONArray("falseChecks")?.let { for (i in 0 until it.length()) falseChecks.add(it.optLong(i)) }
    lastSent = Fix.fromJson(o.optJSONObject("lastSent"))
    lastSentAt = o.optLong("lastSentAt")
    lastSentHeading = if (o.isNull("lastSentHeading")) null else o.optDouble("lastSentHeading")
    departAt = o.optLong("departAt")
    stopCenter = Fix.fromJson(o.optJSONObject("stopCenter"))
    stopStartedAt = o.optLong("stopStartedAt")
    stopMode = runCatching { Mode.valueOf(o.optString("stopMode")) }.getOrDefault(Mode.WALK)
    liveUntil = o.optLong("liveUntil")
    liveReason = if (o.isNull("liveReason")) null else o.optString("liveReason").ifEmpty { null }
    liveIntervalSec = o.optLong("liveIntervalSec", 5)
    watchedAt = o.optLong("watchedAt")
    lowBatterySent = o.optBoolean("lowBatterySent")
    stats.clear()
    o.optJSONObject("stats")?.let { s -> s.keys().forEach { k -> stats[k] = s.optLong(k) } }

    // 타이머 다시 걸기
    val now = host.now()
    when (state) {
      EngineState.MOTION_CHECK -> if (retryWaiting) host.schedule(EngineTimer.MOTION_RETRY, 60_000)
        else host.schedule(EngineTimer.MOTION_TIMEOUT, max(1_000, checkStartedAt + p.motionCheckTimeoutSec * 1000 - now))
      EngineState.STOP_CHECK -> host.schedule(EngineTimer.STOP_CONFIRM, max(1_000, stopStartedAt + confirmSec() * 1000 - now))
      EngineState.MOVING -> scheduleBatch()
      EngineState.STATIONARY -> anchor?.let { host.setGeofence(it, p.stationaryGeofenceRadiusM) } ?: host.requestSingleFix()
      EngineState.OFF -> Unit
    }
    if (liveReason != null) {
      if (now < liveUntil) host.schedule(EngineTimer.LIVE_END, liveUntil - now) else liveReason = null
      liveWatchedAt = now
    }
    host.applyLocationRequest()
  }

  companion object {
    /** 큐에 아무것도 넣지 않고 묶음 전송만 하라는 표시 */
    const val FLUSH_ONLY = "__FLUSH__"
    /** 측정한 지 30초 넘은 캐시 좌표는 버림 (8.1) */
    const val STALE_FIX_MS = 30_000L
    /** 4.4: 2분 동안 좋은 좌표가 없으면 가장 좋은 값을 정확도와 함께 */
    const val LOW_ACC_FALLBACK_MS = 120_000L
    /** 서버의 '보는 사람 있음' 을 믿는 시간 */
    const val WATCHED_FRESH_MS = 3 * 60_000L
    /** LIVE 중 '보는 사람 없음'이 이만큼 이어져야 끕니다 (5초 간격이면 약 4번) */
    const val LIVE_UNWATCHED_GRACE_MS = 20_000L
    const val STUCK_MOVING_MS = 10 * 60_000L
    /** 이만큼 안에 차량이었으면 정지 확인을 차량 기준으로 */
    const val VEHICLE_RECENT_MS = 10 * 60_000L
    /** 정지 확인 중 이만큼 좌표가 없으면 도착 판정을 미룸 (터널) */
    const val STOP_NO_FIX_MS = 60_000L
    /** 재확인으로 부탁한 측정을 이 시간 안에 온 좌표로만 받습니다 */
    const val RECHECK_WAIT_MS = 2 * 60_000L
    /** 좌표 없이 미루는 최대 시간 */
    const val STOP_NO_FIX_MAX_MS = 10 * 60_000L
  }
}
