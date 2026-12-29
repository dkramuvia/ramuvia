package expo.modules.ramupingps.engine

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.DetectedActivity
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * 라무핀 위치 엔진 (위치수집 최적화 설계서 v1.0, 2026-12-09 — 2단계 안드로이드).
 *
 * 설계서 3.1: 위치 엔진은 JS 가 아니라 네이티브로 둡니다. 앱이 백그라운드이거나 JS 가 멈춰 있어도 돌아야 하기 때문입니다.
 * 위치 공유가 켜져 있는 동안 포그라운드 서비스(상단 '위치 공유 중' 알림, 유형 location)를 유지하고(14.1),
 * GPS 는 상태에 따라 켜고 끕니다 — 정지 중에는 끄고 지오펜스·활동 인식만 기다립니다.
 *
 * 스레드: 상태 머신(EngineCore)은 엔진 스레드 하나에서만 돌고, 서버 전송은 별도 스레드에서 합니다.
 */
class LocationEngineService : Service(), EngineHost {
  private lateinit var thread: HandlerThread
  private lateinit var handler: Handler
  private val net = Executors.newSingleThreadExecutor()
  private lateinit var store: EngineStore
  private lateinit var queue: EngineQueue
  private lateinit var uploader: EngineUploader
  private lateinit var core: EngineCore
  private var cachedParams = EngineParams()

  private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }
  private val geofencing by lazy { LocationServices.getGeofencingClient(this) }
  private var appliedRequest: LocRequest? = null
  private var highSince = 0L
  private var wakeLock: PowerManager.WakeLock? = null

  private var batteryLevel: Int? = null
  private var charging = false
  private var batteryReceiver: BroadcastReceiver? = null

  private var flushing = false
  private var flushAgain = false
  private var retryStep = 0
  private var stopping = false

  private val timerRunnables = HashMap<EngineTimer, Runnable>()

  private val callback = object : LocationCallback() {
    override fun onLocationResult(result: LocationResult) {
      for (loc in result.locations) core.onFix(toFix(loc))
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    store = EngineStore(this)
    queue = EngineQueue(this)
    uploader = EngineUploader(store, queue) { log(it) }
    cachedParams = store.params
    core = EngineCore(this)
    if (!startAsForeground()) {
      stopSelf()
      return
    }
    instance = this
    thread = HandlerThread("ramupin-engine").also { it.start() }
    handler = Handler(thread.looper)
    handler.post { init() }
  }

  /** 포그라운드 서비스로 올립니다. 백그라운드에서 막히면(안드로이드 12+) false */
  private fun startAsForeground(): Boolean {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, store.notificationTitle, NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
    }
    val notification = buildNotification(shownWatched)
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
      else startForeground(NOTIFICATION_ID, notification)
      true
    } catch (e: Exception) {
      store.appendLog("${time()} 포그라운드 시작 실패: ${e.javaClass.simpleName}")
      false
    }
  }

  /** 지금 포그라운드 서비스인지 (안드로이드 10+ 에서만 알 수 있음, 그 아래는 true 로 봄) */
  private fun isForegroundNow(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || foregroundServiceType != ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE

  /**
   * 생존 신호 때 포그라운드가 풀려 있으면 다시 올립니다 (12-15 2차 측정 보고서 P1).
   * 배터리 최적화 제외 앱은 백그라운드에서도 다시 올릴 수 있고, 막히면 기록만 남기고 엔진은 계속 돕니다
   */
  private fun ensureForeground() {
    if (isForegroundNow()) return
    val ok = startAsForeground()
    log(if (ok) "포그라운드가 풀려 있어 다시 올림" else "포그라운드가 풀려 있음 — 다시 올리지 못함 (앱을 열면 다시 올라감)")
  }

  /**
   * 상단 고정 알림. 친구가 실시간으로 보는 중(LIVE)이면 그 사실을 적습니다
   * (위치수집 설계서 16장, 20장 Q4 — 12-10 대표 결정 '보는 중 표시')
   */
  private fun buildNotification(watched: Boolean): Notification {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val content = launch?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
    return builder
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(store.notificationTitle)
      .setContentText(if (watched) store.notificationLiveBody else store.notificationBody)
      .setOngoing(true)
      .setContentIntent(content)
      .build()
  }

  /** 마지막으로 띄운 알림이 '보는 중' 이었는지. 바뀔 때만 다시 띄웁니다 */
  private var shownWatched = false

  private fun refreshNotification() {
    val watched = core.liveActive && core.liveReason == "live"
    if (watched == shownWatched) return
    shownWatched = watched
    runCatching { getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification(watched)) }
  }

  private fun init() {
    batteryReceiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val newLevel = if (level >= 0 && scale > 0) level * 100 / scale else null
        val newCharging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        val changed = newLevel != batteryLevel || newCharging != charging
        batteryLevel = newLevel
        charging = newCharging
        if (changed && ::core.isInitialized) handler.post { core.onBattery() }
      }
    }
    registerReceiver(batteryReceiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let { batteryReceiver?.onReceive(this, it) }

    val saved = store.coreState
    if (saved != null && EngineState.valueOf(saved.optString("state", "OFF")) != EngineState.OFF) {
      core.restore(saved)
      log("엔진 이어서 시작 (${core.state})")
    } else {
      core.enable()
    }
    subscribeActivity()
    watchWifi()
    scheduleHeartbeat()
    checkPermission()
    refreshConfigIfDue()
    if (queue.count() > 0) flushNow()
    changed()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (instance == null) return START_NOT_STICKY
    // 시작 요청마다 포그라운드를 다시 겁니다. 한 번 풀리면 GPS 가 백그라운드로 막히기 때문입니다
    // (12-15 2차 측정 보고서: isForeground=false 로 15시간 GPS 차단). 이미 포그라운드면 알림만 다시 붙습니다
    if (!stopping) startAsForeground()
    if (intent != null) handler.post { handle(intent) }
    return START_STICKY
  }

  /** 수신기·앱 화면에서 온 일 */
  fun handle(intent: Intent) {
    if (stopping) return
    when (intent.action) {
      ACTION_START -> {
        if (core.state == EngineState.OFF) core.enable()
        subscribeActivity()
        scheduleHeartbeat()
        flushNow()
      }
      ACTION_STOP -> stopEngine(intent.getBooleanExtra(EXTRA_SEND_OFF, true))
      ACTION_GEOFENCE_EXIT -> core.onGeofenceExit()
      ACTION_TRANSITION -> {
        val types = intent.getIntArrayExtra(EXTRA_TYPES) ?: IntArray(0)
        val enters = intent.getBooleanArrayExtra(EXTRA_ENTERS) ?: BooleanArray(0)
        for (i in types.indices) core.onActivity(motionOf(types[i]), enters.getOrElse(i) { true })
      }
      ACTION_HEARTBEAT -> {
        ensureForeground()
        checkPermission()
        core.onBattery()
        core.onHeartbeat()
        refreshConfigIfDue()
        scheduleHeartbeat()
      }
      ACTION_LIVE -> {
        // 삼성 등이 포그라운드를 풀어 둔 상태면 LIVE 를 켜도 백그라운드 위치 제한(시간당 몇 번)에 걸려
        // 좌표가 거의 안 옵니다. 높은 우선순위 푸시로 깨어난 지금은 다시 올릴 수 있습니다 (12-26 검토)
        ensureForeground()
        core.startLive(
          intent.getLongExtra(EXTRA_DURATION, cachedParams.liveMaxDurationSec),
          intent.getLongExtra(EXTRA_INTERVAL, cachedParams.liveIntervalSec),
          intent.getStringExtra(EXTRA_REASON) ?: "live",
        )
      }
      ACTION_LIVE_STOP -> core.stopLive(intent.getStringExtra(EXTRA_REASON) ?: "앱 요청")
      ACTION_FLUSH -> {
        cachedParams = store.params
        flushNow()
      }
      ACTION_WIFI -> checkWifi()
      ACTION_RECHECK -> core.recheck(intent.getStringExtra(EXTRA_REASON) ?: "앱 열림")
    }
  }

  private fun stopEngine(sendOff: Boolean) {
    stopping = true
    core.disable(sendOff)
    unsubscribeActivity()
    cancelHeartbeat()
    // 공유 꺼짐을 먼저 보내고 큐를 지웁니다 (설계서 4.6)
    net.execute {
      if (sendOff) uploader.flush()
      queue.clear()
      handler.post {
        store.coreState = null
        notifyListener()
        stopForegroundCompat()
        stopSelf()
      }
    }
  }

  // ───────────────────────── 집 Wi-Fi (설계서 20장 Q8) ─────────────────────────

  private var wifiCallback: ConnectivityManager.NetworkCallback? = null
  /** 끊김은 잠깐 흔들릴 수 있어 이만큼 지나도 끊겨 있을 때만 '집을 나섬' 으로 봅니다 */
  private val wifiLostDelayMs = 45_000L
  private val wifiLostCheck = Runnable { checkWifi() }

  private fun watchWifi() {
    if (wifiCallback != null) return
    val cm = getSystemService(ConnectivityManager::class.java) ?: return
    val cb = object : ConnectivityManager.NetworkCallback(
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) FLAG_INCLUDE_LOCATION_INFO else 0,
    ) {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        handler.post { checkWifi(caps) }
      }
      override fun onLost(network: Network) {
        handler.removeCallbacks(wifiLostCheck)
        handler.postDelayed(wifiLostCheck, wifiLostDelayMs)
      }
    }
    val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
    runCatching { cm.registerNetworkCallback(request, cb) }
      .onSuccess { wifiCallback = cb }
      .onFailure { log("Wi-Fi 감시 실패: ${it.javaClass.simpleName}") }
    checkWifi()
  }

  private fun checkWifi(caps: NetworkCapabilities? = null) {
    val home = store.homeWifi
    val now = if (home != null) WifiReader.current(this, caps) else null
    val connected = home?.matches(now) == true
    if (connected) handler.removeCallbacks(wifiLostCheck)
    core.onWifi(connected, home?.toFix(now()))
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    wifiCallback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
    runCatching { fused.removeLocationUpdates(callback) }
    batteryReceiver?.let { runCatching { unregisterReceiver(it) } }
    wakeLock?.let { if (it.isHeld) it.release() }
    if (::thread.isInitialized) thread.quitSafely()
    net.shutdown()
    super.onDestroy()
  }

  // ───────────────────────── EngineHost ─────────────────────────

  override fun now() = System.currentTimeMillis()

  override fun params() = cachedParams

  override fun battery(): BatteryInfo {
    val pm = getSystemService(PowerManager::class.java)
    return BatteryInfo(batteryLevel, charging, pm.isPowerSaveMode)
  }

  @SuppressLint("MissingPermission")
  override fun applyLocationRequest() {
    val want = core.desiredRequest()
    if (want == appliedRequest) return
    // GPS 사용 시간 (지표)
    if (appliedRequest?.high == true && highSince > 0) core.bump("gpsOnSec", (now() - highSince) / 1000)
    highSince = if (want?.high == true) now() else 0
    runCatching { fused.removeLocationUpdates(callback) }
    appliedRequest = want
    if (want == null || !hasFine()) return
    val request = LocationRequest.Builder(if (want.high) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY, want.intervalMs)
      .setMinUpdateIntervalMillis(want.intervalMs / 2)
      .setMaxUpdateAgeMillis(if (want.high) 0 else want.intervalMs)
      .setWaitForAccurateLocation(false)
      .build()
    try {
      fused.requestLocationUpdates(request, callback, thread.looper)
    } catch (e: SecurityException) {
      log("위치 권한 없음")
    }
  }

  @SuppressLint("MissingPermission")
  override fun setGeofence(center: Fix?, radiusM: Double) {
    val pi = receiverIntent(ACTION_GEOFENCE_EXIT, REQ_GEOFENCE, mutable = true)
    runCatching { geofencing.removeGeofences(pi) }
    if (center == null || !hasFine()) return
    val fence = Geofence.Builder()
      .setRequestId("stay")
      .setCircularRegion(center.lat, center.lng, radiusM.toFloat())
      .setExpirationDuration(Geofence.NEVER_EXPIRE)
      .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT)
      .build()
    val request = GeofencingRequest.Builder().setInitialTrigger(0).addGeofence(fence).build()
    try {
      geofencing.addGeofences(request, pi).addOnFailureListener { e -> handler.post { log("지오펜스 등록 실패: ${e.message}") } }
    } catch (e: SecurityException) {
      log("지오펜스 권한 없음 (항상 허용 필요)")
    }
  }

  override fun schedule(timer: EngineTimer, delayMs: Long) {
    cancel(timer)
    val r = Runnable { timerRunnables.remove(timer); core.onTimer(timer) }
    timerRunnables[timer] = r
    handler.postDelayed(r, delayMs.coerceAtLeast(0))
  }

  override fun cancel(timer: EngineTimer) {
    timerRunnables.remove(timer)?.let { handler.removeCallbacks(it) }
  }

  override fun enqueuePoint(fix: Fix, event: String, immediate: Boolean) {
    val payload = JSONObject()
      .put("latitude", fix.lat)
      .put("longitude", fix.lng)
      .put("measuredAt", EngineUploader.iso(fix.time))
      .put("accuracy", fix.accuracy)
      .put("eventType", event)
      .put("motionState", core.motion.name)
      .put("engineState", core.state.name)
      // 옛 서버 칸 (이상징후·지도 배지가 아직 읽음)
      .put("state", if (core.state == EngineState.MOVING || core.state == EngineState.STOP_CHECK) "moving" else "still")
      .put("activity", legacyActivity(core.motion))
    fix.speed?.let { payload.put("speed", it) }
    fix.bearing?.let { payload.put("heading", it) }
    fix.altitude?.let { payload.put("altitude", it) }
    fix.altitudeAccuracy?.let { payload.put("altitudeAccuracy", it) }
    fix.provider?.let { payload.put("provider", it.take(20)); payload.put("locationSource", it.take(20)) }
    batteryLevel?.let { payload.put("battery", it) }
    payload.put("charging", charging)
    queue.add("point", event, payload, immediate, now())
    trimQueue()
    if (immediate) flushNow()
  }

  override fun enqueueEvent(event: String, immediate: Boolean) {
    if (event == EngineCore.FLUSH_ONLY) {
      flushNow()
      return
    }
    val payload = JSONObject()
      .put("eventType", event)
      .put("motionState", core.motion.name)
      .put("engineState", core.state.name)
      .put("charging", charging)
      .put("permission", permissionJson())
      .put("appVersion", (store.appVersion ?: "").take(30))
      .put("os", "android ${Build.VERSION.RELEASE}".take(40))
    batteryLevel?.let { payload.put("battery", it) }
    core.lastValid?.let { payload.put("lastMeasuredAt", EngineUploader.iso(it.time)) }
    if (event == "HEARTBEAT" && core.stats.isNotEmpty()) {
      // 지표 (설계서 17.1): 지난 생존 신호 뒤로 늘어난 값
      if (appliedRequest?.high == true && highSince > 0) {
        core.bump("gpsOnSec", (now() - highSince) / 1000)
        highSince = now()
      }
      payload.put("stats", JSONObject(core.stats as Map<*, *>))
      core.stats.clear()
    }
    queue.add("event", event, payload, immediate, now())
    if (immediate) flushNow()
  }

  @SuppressLint("MissingPermission")
  override fun requestSingleFix() {
    if (!hasFine()) return
    try {
      fused.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, null).addOnSuccessListener { loc ->
        if (loc != null) handler.post { core.onFix(toFix(loc)) }
      }
    } catch (e: SecurityException) {
      log("위치 권한 없음")
    }
  }

  override fun hold(ms: Long) {
    val pm = getSystemService(PowerManager::class.java)
    val lock = wakeLock ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ramupin:engine").also {
      it.setReferenceCounted(false)
      wakeLock = it
    }
    if (ms <= 0) {
      if (lock.isHeld) lock.release()
    } else {
      lock.acquire(ms)
    }
  }

  override fun log(message: String) {
    store.appendLog("${time()} $message")
  }

  override fun changed() {
    store.coreState = core.toJson()
    refreshNotification()
    notifyListener()
  }

  // ───────────────────────── 전송 ─────────────────────────

  private fun flushNow() {
    if (flushing) {
      flushAgain = true
      return
    }
    flushing = true
    net.execute {
      val result = uploader.flush()
      handler.post { onFlushed(result) }
    }
  }

  private fun onFlushed(r: EngineUploader.Result) {
    flushing = false
    if (r.ok) {
      retryStep = 0
      r.watched?.let { core.onUploadResult(it) }
    } else if (r.unauthorized) {
      notifyListener()
    } else {
      core.bump("sendFailures")
      // 재시도 간격을 점점 늘립니다: 10초 → 30초 → 1분 → 5분 (설계서 8.3)
      val delay = RETRY_SEC[retryStep.coerceAtMost(RETRY_SEC.size - 1)] * 1000
      retryStep++
      handler.postDelayed({ if (queue.count() > 0) flushNow() }, delay)
    }
    if (flushAgain) {
      flushAgain = false
      if (queue.hasImmediate()) flushNow()
    }
    notifyListener()
  }

  private fun trimQueue() {
    if (queue.count() <= 600) return
    val dropped = queue.trim()
    if (dropped > 0) {
      core.bump("queueDrops", dropped.toLong())
      log("큐가 커서 이동 경로 단순화: ${dropped}건 줄임")
    }
  }

  private fun refreshConfigIfDue() {
    if (now() - store.paramsAt < CONFIG_REFRESH_MS) return
    net.execute {
      val json = uploader.fetchConfig() ?: return@execute
      store.saveParams(json)
      handler.post {
        cachedParams = store.params
        log("원격 설정 갱신")
      }
    }
  }

  // ───────────────────────── 활동 인식·알람·권한 ─────────────────────────

  @SuppressLint("MissingPermission")
  private fun subscribeActivity() {
    if (!hasActivityPermission()) {
      log("활동 인식 권한 없음 — 지오펜스만 씀")
      return
    }
    val types = listOf(DetectedActivity.STILL, DetectedActivity.WALKING, DetectedActivity.RUNNING, DetectedActivity.ON_BICYCLE, DetectedActivity.IN_VEHICLE)
    val transitions = types.map { ActivityTransition.Builder().setActivityType(it).setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build() }
    try {
      ActivityRecognition.getClient(this)
        .requestActivityTransitionUpdates(ActivityTransitionRequest(transitions), receiverIntent(ACTION_TRANSITION, REQ_TRANSITION, mutable = true))
        .addOnFailureListener { e -> handler.post { log("활동 인식 구독 실패: ${e.message}") } }
    } catch (e: SecurityException) {
      log("활동 인식 권한 없음")
    }
  }

  @SuppressLint("MissingPermission")
  private fun unsubscribeActivity() {
    runCatching { ActivityRecognition.getClient(this).removeActivityTransitionUpdates(receiverIntent(ACTION_TRANSITION, REQ_TRANSITION, mutable = true)) }
  }

  /**
   * 생존 신호 알람 (설계서 4.1). 절전(Doze) 중에도 깨우도록 AllowWhileIdle.
   * 이 알람은 정확하지 않아 안드로이드가 '남은 시간의 75%' 까지 늦춥니다 (30분 → 52분, 12-15 2차 측정 보고서).
   * 그래서 주기의 4/7 뒤로 걸어, 가장 늦어도 설정한 주기 안에 울리게 합니다 (새 권한 없이)
   */
  private fun scheduleHeartbeat() {
    val am = getSystemService(AlarmManager::class.java)
    val at = now() + core.heartbeatIntervalMs() * 4 / 7
    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, receiverIntent(ACTION_HEARTBEAT, REQ_HEARTBEAT, mutable = false))
  }

  private fun cancelHeartbeat() {
    getSystemService(AlarmManager::class.java).cancel(receiverIntent(ACTION_HEARTBEAT, REQ_HEARTBEAT, mutable = false))
  }

  private fun receiverIntent(action: String, code: Int, mutable: Boolean): PendingIntent {
    val intent = Intent(this, EngineReceiver::class.java).setAction(action)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (mutable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else if (!mutable) PendingIntent.FLAG_IMMUTABLE else 0)
    return PendingIntent.getBroadcast(this, code, intent, flags)
  }

  /** 권한이 바뀌었으면 PERMISSION_CHANGED (설계서 5장 마지막 줄) */
  private fun checkPermission() {
    val now = permissionJson().toString()
    val before = store.lastPermission
    if (before != null && before != now) {
      log("권한 바뀜: $now")
      enqueueEvent("PERMISSION_CHANGED", true)
    }
    store.lastPermission = now
  }

  private fun permissionJson(): JSONObject {
    val fine = hasFine()
    val coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    val background = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
      checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
    val location = when {
      !fine && !coarse -> "denied"
      background -> "always"
      else -> "while_using"
    }
    return JSONObject().put("location", location).put("precise", fine).put("powerSaving", getSystemService(PowerManager::class.java).isPowerSaveMode)
  }

  private fun hasFine() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

  private fun hasActivityPermission() =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

  private fun stopForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
  }

  // ───────────────────────── 앱 화면에 알림 ─────────────────────────

  fun status(): JSONObject = statusOf(store, core, queue.count())

  private fun notifyListener() {
    val l = listener ?: return
    val s = status()
    runCatching { l(s) }
  }

  private fun toFix(loc: Location): Fix {
    // 측정 시각: 경과 시간으로 계산하면 폰 시계가 틀려도 '몇 초 전' 이 정확합니다
    val ageMs = (SystemClock.elapsedRealtimeNanos() - loc.elapsedRealtimeNanos) / 1_000_000
    val time = if (ageMs in 0..(24 * 3_600_000)) now() - ageMs else loc.time
    return Fix(
      lat = loc.latitude,
      lng = loc.longitude,
      accuracy = if (loc.hasAccuracy()) loc.accuracy.toDouble() else 999.0,
      time = time,
      speed = if (loc.hasSpeed()) loc.speed.toDouble() else null,
      bearing = if (loc.hasBearing()) loc.bearing.toDouble() else null,
      altitude = if (loc.hasAltitude()) loc.altitude else null,
      altitudeAccuracy = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && loc.hasVerticalAccuracy()) loc.verticalAccuracyMeters.toDouble() else null,
      provider = loc.provider,
    )
  }

  companion object {
    const val CHANNEL = "ramupin-location-engine"
    const val NOTIFICATION_ID = 4120

    const val ACTION_START = "ramupin.engine.START"
    const val ACTION_STOP = "ramupin.engine.STOP"
    const val ACTION_GEOFENCE_EXIT = "ramupin.engine.GEOFENCE"
    const val ACTION_TRANSITION = "ramupin.engine.TRANSITION"
    const val ACTION_HEARTBEAT = "ramupin.engine.HEARTBEAT"
    const val ACTION_LIVE = "ramupin.engine.LIVE"
    const val ACTION_LIVE_STOP = "ramupin.engine.LIVE_STOP"
    const val ACTION_FLUSH = "ramupin.engine.FLUSH"
    /** 집 Wi-Fi 를 등록·삭제함 → 다시 확인 */
    const val ACTION_WIFI = "ramupin.engine.WIFI"
    const val ACTION_RECHECK = "ramupin.engine.RECHECK"

    const val EXTRA_SEND_OFF = "sendOff"
    const val EXTRA_TYPES = "types"
    const val EXTRA_ENTERS = "enters"
    const val EXTRA_DURATION = "durationSec"
    const val EXTRA_INTERVAL = "intervalSec"
    const val EXTRA_REASON = "reason"

    private const val REQ_GEOFENCE = 4121
    private const val REQ_TRANSITION = 4122
    private const val REQ_HEARTBEAT = 4123

    private val RETRY_SEC = longArrayOf(10, 30, 60, 300)
    private const val CONFIG_REFRESH_MS = 6 * 60 * 60_000L

    @Volatile var instance: LocationEngineService? = null
    /** 앱 화면(JS 모듈)이 상태 변화를 받는 곳 */
    @Volatile var listener: ((JSONObject) -> Unit)? = null

    /**
     * 일을 엔진에 넘깁니다. 엔진이 돌고 있으면 바로, 아니면 공유가 켜져 있을 때만 서비스를 띄웁니다.
     * 지오펜스·활동 전환·알람·부팅·높은 우선순위 푸시로 깨어났을 때는 안드로이드가 백그라운드 시작을 허락합니다
     */
    fun deliver(context: Context, intent: Intent) {
      val running = instance
      if (running != null) {
        running.handler.post { running.handle(intent) }
        return
      }
      val store = EngineStore(context)
      if (!store.enabled || store.paused) return
      if (intent.action == ACTION_STOP) return
      try {
        val service = Intent(intent).setClass(context, LocationEngineService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(service) else context.startService(service)
      } catch (e: Exception) {
        store.appendLog("${time()} 엔진을 깨우지 못함 (${intent.action}): ${e.javaClass.simpleName}")
      }
    }

    fun statusOf(store: EngineStore, core: EngineCore?, queued: Int): JSONObject {
      val c = core
      val saved = store.coreState
      return JSONObject()
        .put("enabled", store.enabled)
        .put("paused", store.paused)
        .put("running", instance != null)
        .put("state", c?.state?.name ?: saved?.optString("state") ?: "OFF")
        .put("motion", c?.motion?.name ?: saved?.optString("motion") ?: "STATIONARY")
        .put("live", c?.liveActive ?: false)
        .put("liveReason", c?.liveReason ?: JSONObject.NULL)
        .put("stationarySince", c?.stationarySince ?: saved?.opt("stationarySince") ?: JSONObject.NULL)
        .put("anchor", c?.anchor?.toJson() ?: saved?.opt("anchor") ?: JSONObject.NULL)
        .put("lastFix", c?.lastValid?.toJson() ?: saved?.opt("lastValid") ?: JSONObject.NULL)
        .put("queued", queued)
        .put("lastUploadAt", store.lastUploadAt)
        .put("lastUploadError", store.lastUploadError ?: JSONObject.NULL)
        .put("tokenRejected", store.tokenRejected)
        .put("hasToken", !store.token.isNullOrEmpty())
        .put("atHome", c?.onHomeWifi ?: false)
    }

    private fun time(): String = SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(Date())

    fun motionOf(type: Int) = when (type) {
      DetectedActivity.STILL -> Motion.STATIONARY
      DetectedActivity.WALKING, DetectedActivity.ON_FOOT -> Motion.WALKING
      DetectedActivity.RUNNING -> Motion.RUNNING
      DetectedActivity.ON_BICYCLE -> Motion.CYCLING
      DetectedActivity.IN_VEHICLE -> Motion.VEHICLE
      else -> Motion.UNKNOWN
    }

    fun legacyActivity(m: Motion) = when (m) {
      Motion.STATIONARY -> "still"
      Motion.WALKING -> "walking"
      Motion.RUNNING -> "running"
      Motion.CYCLING -> "bicycle"
      Motion.VEHICLE -> "vehicle"
      Motion.UNKNOWN -> "unknown"
    }
  }
}
