package expo.modules.ramupingps.engine

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/**
 * 집 Wi-Fi (위치수집 설계서 6장, 14.2, 20장 Q8 — 12-10 대표 결정 '1차 포함').
 *
 * 사용자가 집에서 '지금 연결된 Wi-Fi 를 집으로 등록' 하면 그 공유기 주소(BSSID)와 이름(SSID), 그때 잰 위치를 폰에만 저장합니다.
 * 서버로는 보내지 않습니다 (공유기 주소는 집을 특정할 수 있는 정보입니다).
 * 이후 그 Wi-Fi 에 연결돼 있으면 '집에 있음' 으로 확정해 GPS 를 켜지 않고, 끊기면 이동 확인을 시작합니다.
 */
data class HomeWifi(
  val ssid: String?,
  /** 소문자 BSSID. 같은 집 공유기의 2.4G·5G·메시를 여러 개 넣을 수 있습니다 */
  val bssids: List<String>,
  val lat: Double,
  val lng: Double,
  val accuracy: Double,
) {
  fun toJson(): JSONObject = JSONObject()
    .put("ssid", ssid ?: JSONObject.NULL)
    .put("bssids", JSONArray(bssids))
    .put("lat", lat).put("lng", lng).put("acc", accuracy)

  fun toFix(now: Long) = Fix(lat, lng, accuracy, now, null, null, null, null, "wifi")

  /**
   * 이 연결이 집 Wi-Fi 인지.
   * 1. 등록한 BSSID 와 같으면 집
   * 2. 이름(SSID)이 같고 BSSID 앞 5바이트가 같으면 같은 공유기의 다른 주파수(2.4G·5G)로 봅니다.
   *    이름만 같은 것은 'iptime' 같은 흔한 이름이 많아 집으로 보지 않습니다
   */
  fun matches(current: WifiNow?): Boolean {
    if (current == null || current.bssid == null) return false
    val b = current.bssid
    if (bssids.contains(b)) return true
    if (ssid == null || current.ssid != ssid) return false
    val prefix = b.substringBeforeLast(':')
    return bssids.any { it.substringBeforeLast(':') == prefix }
  }

  companion object {
    fun fromJson(o: JSONObject?): HomeWifi? {
      if (o == null) return null
      val arr = o.optJSONArray("bssids") ?: return null
      val list = (0 until arr.length()).map { arr.getString(it).lowercase() }.filter { it.isNotBlank() }
      if (list.isEmpty()) return null
      return HomeWifi(
        ssid = if (o.isNull("ssid")) null else o.optString("ssid"),
        bssids = list,
        lat = o.getDouble("lat"),
        lng = o.getDouble("lng"),
        accuracy = o.optDouble("acc", 30.0),
      )
    }
  }
}

/** 지금 연결된 Wi-Fi. BSSID 는 위치 권한이 없으면 읽히지 않습니다(null) */
data class WifiNow(val ssid: String?, val bssid: String?)

object WifiReader {
  /** 안드로이드가 권한 없을 때 돌려주는 가짜 값 */
  private const val UNKNOWN_BSSID = "02:00:00:00:00:00"
  private const val UNKNOWN_SSID = "<unknown ssid>"

  /** 지금 Wi-Fi 에 연결돼 있으면 그 정보, 아니면 null */
  @SuppressLint("MissingPermission")
  fun current(context: Context, fromCaps: NetworkCapabilities? = null): WifiNow? {
    val cm = context.getSystemService(ConnectivityManager::class.java) ?: return null
    val caps = fromCaps ?: runCatching { cm.getNetworkCapabilities(cm.activeNetwork) }.getOrNull()
    // 모바일 데이터가 주 연결이어도 Wi-Fi 는 붙어 있을 수 있어, 주 연결이 아니면 WifiManager 로 한 번 더 봅니다
    val info: WifiInfo? =
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) caps.transportInfo as? WifiInfo else null)
        ?: runCatching {
          @Suppress("DEPRECATION")
          context.applicationContext.getSystemService(WifiManager::class.java)?.connectionInfo
        }.getOrNull()
    if (info == null || info.networkId == -1 && info.bssid == null) return null
    val bssid = info.bssid?.lowercase()?.takeIf { it != UNKNOWN_BSSID }
    val ssid = info.ssid?.trim('"')?.takeIf { it.isNotBlank() && it != UNKNOWN_SSID }
    if (bssid == null && ssid == null) return null
    return WifiNow(ssid, bssid)
  }
}
