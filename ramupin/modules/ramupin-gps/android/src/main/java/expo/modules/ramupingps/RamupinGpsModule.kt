package expo.modules.ramupingps

import android.Manifest
import android.app.ActivityManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.GnssStatus
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.PowerManager
import android.app.NotificationManager
import android.bluetooth.BluetoothManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.provider.Settings
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.ramupingps.engine.HomeWifi
import expo.modules.ramupingps.engine.WifiReader
import expo.modules.ramupingps.engine.EngineQueue
import expo.modules.ramupingps.engine.EngineStore
import expo.modules.ramupingps.engine.LocationEngineService
import org.json.JSONArray
import org.json.JSONObject
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * GPS 부가 정보 (WBS 2.2·2.3).
 *
 * expo-location 은 위경도·정확도·속도까지만 줍니다.
 * WBS 가 요구하는 "위성 수, 신호 강도, 위치 제공자"는 안드로이드 API 를 직접 불러야 합니다.
 *
 * 위성 정보는 계속 흘러나오는 값이라, 콜백을 등록해 마지막 값을 들고 있다가
 * 위치를 서버로 보낼 때 함께 담습니다.
 */
class RamupinGpsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val locationManager: LocationManager
    get() = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager

  /** 마지막으로 받은 위성 상태. 콜백이 갱신하고 getSatellites() 가 읽습니다 */
  @Volatile private var lastSatellites: SatelliteInfo? = null
  private var callback: GnssStatus.Callback? = null

  override fun definition() = ModuleDefinition {
    Name("RamupinGps")

    // ── 위치 엔진 (위치수집 설계서 v1.0, 12-09) ──────────────────────────
    Events("onEngineStatus")

    OnStartObserving("onEngineStatus") {
      LocationEngineService.listener = { status -> sendEvent("onEngineStatus", toMap(status)) }
    }
    OnStopObserving("onEngineStatus") {
      LocationEngineService.listener = null
    }

    Function("engineAvailable") { true }

    /**
     * 서버 주소·엔진 토큰·원격 설정·알림 글을 넘깁니다 (로그인할 때, 앱이 켜질 때).
     * 토큰은 위치 올리기 전용(scope 'loc'). 새 토큰이 오면 '거절됨' 표시를 풉니다
     */
    Function("engineConfigure") { config: Map<String, Any?> ->
      val store = EngineStore(context)
      // 계정이 바뀌었으면 이전 계정의 토큰과 아직 안 보낸 위치를 버립니다.
      // 12-19 주행 시험: 로그인 화면으로 튕긴 뒤 다른 계정으로 로그인했는데 엔진이 이전 계정 토큰으로 계속 올림.
      // 계정 기록이 없던 옛 설치는 누구 토큰인지 모르므로 한 번 버리고 새로 받습니다
      (config["accountId"] as? String)?.takeIf { it.isNotEmpty() }?.let { id ->
        val prev = store.accountId
        if (prev != id) {
          if (prev != null || store.token != null) {
            store.token = null
            store.tokenRejected = false
            EngineQueue(context).clear()
          }
          store.accountId = id
        }
      }
      (config["apiBase"] as? String)?.let { store.apiBase = it.trimEnd('/') }
      (config["token"] as? String)?.let {
        if (it != store.token) store.tokenRejected = false
        store.token = it
      }
      (config["params"] as? Map<*, *>)?.let { store.saveParams(JSONObject(it)) }
      (config["appVersion"] as? String)?.let { store.appVersion = it }
      (config["notificationTitle"] as? String)?.let { store.notificationTitle = it }
      (config["notificationBody"] as? String)?.let { store.notificationBody = it }
      (config["notificationLiveBody"] as? String)?.let { store.notificationLiveBody = it }
      LocationEngineService.instance?.let { LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_FLUSH)) }
      true
    }

    /** 지금 연결된 Wi-Fi (집 Wi-Fi 등록 화면). 연결이 없거나 권한이 없어 못 읽으면 null */
    Function("engineWifiInfo") {
      val now = WifiReader.current(context) ?: return@Function null
      mapOf("ssid" to now.ssid, "bssid" to now.bssid)
    }

    /** 등록된 집 Wi-Fi. 없으면 null */
    Function("engineHomeWifi") {
      val h = EngineStore(context).homeWifi ?: return@Function null
      mapOf("ssid" to h.ssid, "bssids" to h.bssids, "latitude" to h.lat, "longitude" to h.lng, "accuracy" to h.accuracy)
    }

    /**
     * 집 Wi-Fi 등록·추가·삭제 (설계서 20장 Q8). config 가 null 이면 삭제.
     * { ssid, bssid, latitude, longitude, accuracy, add } — add=true 면 기존 집에 BSSID 만 더합니다 (같은 집 다른 공유기)
     */
    Function("engineSetHomeWifi") { config: Map<String, Any?>? ->
      val store = EngineStore(context)
      if (config == null) {
        store.homeWifi = null
      } else {
        val bssid = (config["bssid"] as? String)?.lowercase() ?: return@Function false
        val prev = store.homeWifi
        store.homeWifi = if (config["add"] == true && prev != null) {
          prev.copy(bssids = (prev.bssids + bssid).distinct().takeLast(8))
        } else {
          val lat = (config["latitude"] as? Number)?.toDouble() ?: return@Function false
          val lng = (config["longitude"] as? Number)?.toDouble() ?: return@Function false
          HomeWifi(config["ssid"] as? String, listOf(bssid), lat, lng, ((config["accuracy"] as? Number)?.toDouble() ?: 30.0).coerceIn(10.0, 50.0))
        }
      }
      LocationEngineService.instance?.let { LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_WIFI)) }
      true
    }

    /** 공유 켜기. 화면이 앞에 있을 때 불러야 합니다 (안드로이드 12+ 포그라운드 서비스 시작 제한) */
    Function("engineStart") {
      val store = EngineStore(context)
      store.enabled = true
      store.paused = false
      val intent = Intent(context, LocationEngineService::class.java).setAction(LocationEngineService.ACTION_START)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
        true
      } catch (e: Exception) {
        store.appendLog("엔진 시작 실패: ${e.javaClass.simpleName}")
        false
      }
    }

    /** 공유 끄기. sendOff = 친구에게 '위치 공유 꺼짐' 을 알림 (로그아웃이면 false) */
    Function("engineStop") { sendOff: Boolean ->
      val store = EngineStore(context)
      store.enabled = false
      if (LocationEngineService.instance != null) {
        LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_STOP).putExtra(LocationEngineService.EXTRA_SEND_OFF, sendOff))
      } else {
        store.coreState = null
        EngineQueue(context).clear()
      }
      if (!sendOff) {
        store.token = null
      }
      true
    }

    /** 숨김 모드 '서버에도 안 보내기' (WBS 12.7): 엔진을 멈추되 공유 꺼짐은 알리지 않음 */
    Function("engineSetPaused") { paused: Boolean ->
      val store = EngineStore(context)
      if (store.paused == paused) return@Function true
      store.paused = paused
      if (paused) {
        LocationEngineService.instance?.let { LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_STOP).putExtra(LocationEngineService.EXTRA_SEND_OFF, false)) }
      } else if (store.enabled) {
        val intent = Intent(context, LocationEngineService::class.java).setAction(LocationEngineService.ACTION_START)
        runCatching { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent) }
      }
      true
    }

    /** LIVE 시작 (친구가 봄 = 'live', SOS = 'sos'). 푸시·소켓으로 요청이 오면 앱이 부릅니다 */
    /** 0 이하를 넘기면 엔진 원격 설정값(LIVE_MAX_DURATION·LIVE_INTERVAL)을 씁니다 */
    Function("engineStartLive") { durationSec: Double, intervalSec: Double, reason: String ->
      val intent = Intent(LocationEngineService.ACTION_LIVE).putExtra(LocationEngineService.EXTRA_REASON, reason)
      if (durationSec > 0) intent.putExtra(LocationEngineService.EXTRA_DURATION, durationSec.toLong())
      if (intervalSec > 0) intent.putExtra(LocationEngineService.EXTRA_INTERVAL, intervalSec.toLong())
      LocationEngineService.deliver(context, intent)
      true
    }

    Function("engineStopLive") { reason: String ->
      LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_LIVE_STOP).putExtra(LocationEngineService.EXTRA_REASON, reason))
      true
    }

    /** 앱을 열 때: 머무는 중이면 내 위치를 한 번 다시 잽니다 (12-29) */
    Function("engineRecheck") {
      LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_RECHECK).putExtra(LocationEngineService.EXTRA_REASON, "앱 열림"))
      true
    }

    Function("engineFlush") {
      LocationEngineService.deliver(context, Intent(LocationEngineService.ACTION_FLUSH))
      true
    }

    Function("engineStatus") {
      val running = LocationEngineService.instance
      toMap(running?.status() ?: LocationEngineService.statusOf(EngineStore(context), null, EngineQueue(context).count()))
    }

    /** 디버그 기록 (설계서 19장 9번) */
    Function("engineLog") { EngineStore(context).log() }
    Function("engineClearLog") { EngineStore(context).clearLog() }

    /**
     * 위치 상태 점검 (설계서 15장). 초록/빨강으로 보여 줄 항목들.
     * googleAccuracy(위치 정확도 향상)는 구글 설정을 물어봐야 해서 비동기입니다
     */
    AsyncFunction("engineChecks") { promise: Promise ->
      val ctx = context
      val fine = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
      val coarse = ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
      val background = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || ctx.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
      val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
      val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      val bt = runCatching { (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter?.isEnabled }.getOrNull()
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val result = mutableMapOf<String, Any?>(
        "locationAlways" to (background && (fine || coarse)),
        "locationWhileUsing" to (fine || coarse),
        "precise" to fine,
        "locationServices" to (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) locationManager.isLocationEnabled else locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)),
        "wifi" to wifi.isWifiEnabled,
        "wifiScanAlways" to wifi.isScanAlwaysAvailable,
        "bluetooth" to bt,
        "activity" to hasActivityPermission(),
        "batteryOptimizationIgnored" to pm.isIgnoringBatteryOptimizations(ctx.packageName),
        "backgroundRestricted" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && am.isBackgroundRestricted),
        "powerSaving" to pm.isPowerSaveMode,
        "notifications" to nm.areNotificationsEnabled(),
        "manufacturer" to Build.MANUFACTURER,
      )
      val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10_000).build()
      LocationServices.getSettingsClient(ctx)
        .checkLocationSettings(LocationSettingsRequest.Builder().addLocationRequest(request).build())
        .addOnSuccessListener { result["googleAccuracy"] = true; promise.resolve(result) }
        .addOnFailureListener { result["googleAccuracy"] = false; promise.resolve(result) }
    }

    /** 위치 정확도 향상(Wi-Fi·블루투스 스캔)을 시스템 팝업으로 한 번에 켜기 (설계서 14.1) */
    AsyncFunction("engineResolveAccuracy") { promise: Promise ->
      val activity = appContext.currentActivity
      val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10_000).build()
      LocationServices.getSettingsClient(context)
        .checkLocationSettings(LocationSettingsRequest.Builder().addLocationRequest(request).setAlwaysShow(true).build())
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          if (e is ResolvableApiException && activity != null) {
            runCatching { e.startResolutionForResult(activity, 4130) }
            promise.resolve(false)
          } else {
            promise.resolve(false)
          }
        }
    }

    /** 점검 화면의 빨간 항목 → 해당 설정 화면 (설계서 15장) */
    Function("engineOpenSettings") { kind: String ->
      val pkg = context.packageName
      val intent = when (kind) {
        "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
        "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
        "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
        "battery" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        "powerSaving" -> Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS)
        "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, pkg) else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
        else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
      }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      runCatching { context.startActivity(intent) }.isSuccess
    }

    /**
     * 백그라운드 실행 상태 (대표 리포트 4차: 삼성 배터리 설정 '제한'이면 화면을 끈 뒤 위치가 안 가서
     * 친구에게 "30분 동안 확인되지 않아요" 가 쌓였는데, 앱이 그걸 알려 주지 않았습니다).
     * restricted = 설정 › 앱 › 배터리 '제한' (안드로이드 9+), optimized = 배터리 최적화 대상(제외 안 됨)
     */
    Function("getBackgroundState") {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val restricted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && am.isBackgroundRestricted
      val optimized = !pm.isIgnoringBatteryOptimizations(context.packageName)
      mapOf("restricted" to restricted, "optimized" to optimized)
    }

    /**
     * 위성 상태 구독 시작. 위치 권한이 있어야 합니다.
     * 이미 구독 중이면 아무것도 하지 않습니다.
     */
    Function("startSatelliteUpdates") {
      if (callback != null) return@Function true
      if (!hasLocationPermission()) return@Function false

      val cb = object : GnssStatus.Callback() {
        override fun onSatelliteStatusChanged(status: GnssStatus) {
          lastSatellites = summarize(status)
        }
      }
      // 메인 스레드 핸들러가 없으면 현재 스레드를 씁니다
      val registered = locationManager.registerGnssStatusCallback(cb, Handler(context.mainLooper))
      if (registered) callback = cb
      registered
    }

    Function("stopSatelliteUpdates") {
      callback?.let { locationManager.unregisterGnssStatusCallback(it) }
      callback = null
      lastSatellites = null
    }

    /**
     * 마지막 위성 상태. 아직 한 번도 못 받았으면 null.
     * 실내에서는 위성이 잡히지 않아 satellitesUsed 가 0 일 수 있습니다.
     */
    Function("getSatellites") {
      lastSatellites?.let {
        mapOf(
          "satellitesVisible" to it.visible,
          "satellitesUsed" to it.used,
          // 실제로 위치 계산에 쓰인 위성들의 평균 신호 세기 (dB-Hz). 30 이상이면 좋은 편
          "signalStrength" to it.averageCn0,
        )
      }
    }

    /** 지금 켜져 있는 위치 제공자 (gps / network / passive) */
    Function("getEnabledProviders") {
      mapOf(
        "gps" to locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER),
        "network" to locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER),
      )
    }

    /** 신체 활동 인식 권한이 있는지 (걷기·차량 판별에 필요, WBS 2.3) */
    Function("hasActivityPermission") {
      hasActivityPermission()
    }

    /**
     * 활동 인식 구독 시작 (WBS 2.3, 8.6).
     * @param intervalMs 이 시간마다 결과를 받습니다. 짧을수록 배터리를 더 씁니다
     *
     * 위치만으로는 실내에서 쓰러져 있는 것과 가만히 앉아 있는 것을 구분할 수 없습니다.
     * 이 값이 있으면 "걷고 있다 / 차 안이다 / 전혀 안 움직인다"를 알 수 있습니다.
     */
    AsyncFunction("startActivityUpdates") { intervalMs: Long ->
      if (!hasActivityPermission()) return@AsyncFunction false
      ActivityRecognition.getClient(context).requestActivityUpdates(intervalMs, activityIntent())
      true
    }

    AsyncFunction("stopActivityUpdates") {
      ActivityRecognition.getClient(context).removeActivityUpdates(activityIntent())
      true
    }

    /** 마지막으로 감지한 활동. 아직 못 받았으면 null */
    Function("getActivity") {
      val prefs = context.getSharedPreferences(ActivityReceiver.PREFS, Context.MODE_PRIVATE)
      val type = prefs.getString(ActivityReceiver.KEY_TYPE, null)
      type?.let {
        mapOf(
          "type" to it,
          // 0~100. 낮으면 안드로이드도 확신하지 못한다는 뜻이라 그대로 믿으면 안 됩니다
          "confidence" to prefs.getInt(ActivityReceiver.KEY_CONFIDENCE, 0),
          "detectedAt" to prefs.getLong(ActivityReceiver.KEY_AT, 0L),
        )
      }
    }

    OnDestroy {
      callback?.let { locationManager.unregisterGnssStatusCallback(it) }
      callback = null
    }
  }

  /** JSON → JS 로 넘길 수 있는 Map */
  private fun toMap(o: JSONObject): Map<String, Any?> = o.keys().asSequence().associateWith { k -> unwrap(o.opt(k)) }

  private fun unwrap(v: Any?): Any? = when (v) {
    null, JSONObject.NULL -> null
    is JSONObject -> toMap(v)
    is JSONArray -> (0 until v.length()).map { unwrap(v.opt(it)) }
    else -> v
  }

  private fun hasActivityPermission() =
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) true
    else context.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

  /**
   * 결과를 받을 곳. 안드로이드가 여기에 결과를 담아 보냅니다.
   * FLAG_MUTABLE 이어야 합니다 — 시스템이 이 Intent 에 결과를 채워 넣기 때문입니다.
   */
  private fun activityIntent(): PendingIntent {
    val intent = Intent(context, ActivityReceiver::class.java)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
    return PendingIntent.getBroadcast(context, ACTIVITY_REQUEST_CODE, intent, flags)
  }

  // androidx 의존성을 더하지 않으려고 표준 API 를 씁니다 (minSdk 24 이상이면 사용 가능)
  private fun hasLocationPermission() =
    context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED

  private companion object {
    const val ACTIVITY_REQUEST_CODE = 1001
  }

  private data class SatelliteInfo(val visible: Int, val used: Int, val averageCn0: Float?)

  private fun summarize(status: GnssStatus): SatelliteInfo {
    var used = 0
    var cn0Sum = 0f
    for (i in 0 until status.satelliteCount) {
      if (status.usedInFix(i)) {
        used += 1
        cn0Sum += status.getCn0DbHz(i)
      }
    }
    return SatelliteInfo(
      visible = status.satelliteCount,
      used = used,
      averageCn0 = if (used > 0) cn0Sum / used else null,
    )
  }
}
