package expo.modules.ramupingps.engine

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 엔진 설정·상태 저장 (SharedPreferences). 프로세스가 죽었다 살아나도(부팅·지오펜스로 깨어남) 이어가려고 둡니다.
 *
 * 토큰은 위치 올리기 전용 토큰(scope 'loc', 서버 POST /locations/engine-token)입니다.
 * 이 토큰으로는 친구 목록·채팅을 볼 수 없습니다.
 */
class EngineStore(context: Context) {
  private val prefs = context.getSharedPreferences("ramupin-location-engine", Context.MODE_PRIVATE)

  var enabled: Boolean
    get() = prefs.getBoolean("enabled", false)
    set(v) = prefs.edit().putBoolean("enabled", v).apply()

  /** 숨김 모드 '서버에도 안 보내기' (WBS 12.7): 수집·전송을 멈춤 */
  var paused: Boolean
    get() = prefs.getBoolean("paused", false)
    set(v) = prefs.edit().putBoolean("paused", v).apply()

  var apiBase: String?
    get() = prefs.getString("apiBase", null)
    set(v) = prefs.edit().putString("apiBase", v).apply()

  /** 토큰을 받은 계정 (사용자 ID). 다른 계정이 로그인하면 토큰·대기열을 버립니다 (12-19 계정 섞임) */
  var accountId: String?
    get() = prefs.getString("accountId", null)
    set(v) = prefs.edit().putString("accountId", v).apply()

  var token: String?
    get() = prefs.getString("token", null)
    set(v) = prefs.edit().putString("token", v).apply()

  /** 서버가 토큰을 거절함(401) → 앱이 새 토큰을 줄 때까지 보내지 않음 */
  var tokenRejected: Boolean
    get() = prefs.getBoolean("tokenRejected", false)
    set(v) = prefs.edit().putBoolean("tokenRejected", v).apply()

  var appVersion: String?
    get() = prefs.getString("appVersion", null)
    set(v) = prefs.edit().putString("appVersion", v).apply()

  val params: EngineParams
    get() = EngineParams.from(prefs.getString("params", null)?.let { runCatching { JSONObject(it) }.getOrNull() })

  fun saveParams(json: JSONObject) = prefs.edit().putString("params", json.toString()).putLong("paramsAt", System.currentTimeMillis()).apply()

  val paramsAt: Long get() = prefs.getLong("paramsAt", 0)

  var notificationTitle: String
    get() = prefs.getString("notifTitle", null) ?: "라무핀 위치 공유 중"
    set(v) = prefs.edit().putString("notifTitle", v).apply()

  var notificationBody: String
    get() = prefs.getString("notifBody", null) ?: "친구에게 위치를 알리고 있어요"
    set(v) = prefs.edit().putString("notifBody", v).apply()

  /** 등록된 집 Wi-Fi (설계서 20장 Q8). 폰에만 저장합니다 */
  var homeWifi: HomeWifi?
    get() = prefs.getString("homeWifi", null)?.let { runCatching { HomeWifi.fromJson(org.json.JSONObject(it)) }.getOrNull() }
    set(v) = prefs.edit().apply { if (v == null) remove("homeWifi") else putString("homeWifi", v.toJson().toString()) }.apply()

  /** 친구가 실시간으로 보고 있을 때 알림 문구 (설계서 20장 Q4) */
  var notificationLiveBody: String
    get() = prefs.getString("notifLiveBody", null) ?: "친구가 지금 내 위치를 실시간으로 보고 있어요"
    set(v) = prefs.edit().putString("notifLiveBody", v).apply()

  var coreState: JSONObject?
    get() = prefs.getString("core", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    set(v) = prefs.edit().putString("core", v?.toString()).apply()

  /** 마지막으로 보낸 권한 상태 (바뀌면 PERMISSION_CHANGED, 설계서 5장) */
  var lastPermission: String?
    get() = prefs.getString("lastPermission", null)
    set(v) = prefs.edit().putString("lastPermission", v).apply()

  var lastUploadAt: Long
    get() = prefs.getLong("lastUploadAt", 0)
    set(v) = prefs.edit().putLong("lastUploadAt", v).apply()

  var lastUploadError: String?
    get() = prefs.getString("lastUploadError", null)
    set(v) = prefs.edit().putString("lastUploadError", v).apply()

  /** 디버그 기록 (설계서 19장 9번: 시나리오별 측정 로그). 최근 300줄 */
  @Synchronized
  fun appendLog(line: String) {
    val arr = runCatching { JSONArray(prefs.getString("log", "[]")) }.getOrDefault(JSONArray())
    arr.put(line)
    val trimmed = JSONArray()
    val start = maxOf(0, arr.length() - LOG_LINES)
    for (i in start until arr.length()) trimmed.put(arr.get(i))
    prefs.edit().putString("log", trimmed.toString()).apply()
  }

  fun log(): List<String> {
    val arr = runCatching { JSONArray(prefs.getString("log", "[]")) }.getOrDefault(JSONArray())
    return (0 until arr.length()).map { arr.optString(it) }
  }

  fun clearLog() = prefs.edit().putString("log", "[]").apply()

  companion object {
    const val LOG_LINES = 300
  }
}
