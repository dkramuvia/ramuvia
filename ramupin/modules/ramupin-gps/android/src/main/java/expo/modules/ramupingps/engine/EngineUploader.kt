package expo.modules.ramupingps.engine

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * 큐 → 서버 전송 (설계서 8.3). 백그라운드 스레드에서만 부릅니다.
 *
 *   - 한 번에 위치 500개·이벤트 50개까지 (서버 uploadBody 제한)
 *   - 통신이 끊겼다 살아나면 가장 최신 좌표를 먼저 보내고, 나머지는 이력용으로 뒤이어 보냅니다
 *   - 400(형식 거절)은 다시 보내도 실패하므로 버리고, 401 은 토큰을 새로 받을 때까지 멈춥니다
 */
class EngineUploader(private val store: EngineStore, private val queue: EngineQueue, private val log: (String) -> Unit) {
  data class Result(val ok: Boolean, val watched: Boolean?, val unauthorized: Boolean, val sent: Int)

  /** 직전 전송이 실패했는지 (복구 때 최신값 먼저) */
  @Volatile var recovering = false

  fun flush(): Result {
    val base = store.apiBase
    val token = store.token
    if (base.isNullOrEmpty() || token.isNullOrEmpty() || store.tokenRejected) return Result(false, null, store.tokenRejected, 0)
    queue.dropOlderThan(System.currentTimeMillis() - MAX_AGE_MS)
    var items = queue.all()
    if (items.isEmpty()) return Result(true, null, false, 0)
    var watched: Boolean? = null
    var sent = 0

    // 복구: 최신 좌표 하나를 먼저 (설계서 8.3)
    val points = items.filter { it.kind == "point" }
    if (recovering && points.size > 1) {
      val newest = points.maxByOrNull { it.payload.optString("measuredAt") }!!
      val r = post(base, token, listOf(newest))
      if (!r.ok) return r
      watched = r.watched
      sent += 1
      items = items.filter { it.seq != newest.seq }
    }

    while (items.isNotEmpty()) {
      val batch = ArrayList<EngineQueue.Item>()
      var p = 0
      var e = 0
      for (item in items) {
        if (item.kind == "point" && p >= 500) break
        if (item.kind == "event" && e >= 50) break
        batch.add(item)
        if (item.kind == "point") p++ else e++
      }
      val r = post(base, token, batch)
      if (!r.ok) {
        recovering = true
        return r.copy(sent = sent)
      }
      watched = r.watched ?: watched
      sent += batch.size
      items = items.drop(batch.size)
    }
    recovering = false
    return Result(true, watched, false, sent)
  }

  private fun post(base: String, token: String, batch: List<EngineQueue.Item>): Result {
    val body = JSONObject()
      .put("sentAt", iso(System.currentTimeMillis()))
      .put("points", JSONArray(batch.filter { it.kind == "point" }.map { it.payload }))
      .put("events", JSONArray(batch.filter { it.kind == "event" }.map { it.payload }))
    return try {
      val conn = (URL("$base/locations").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 15_000
        readTimeout = 20_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Authorization", "Bearer $token")
      }
      conn.outputStream.use { it.write(body.toString().toByteArray()) }
      val code = conn.responseCode
      val text = runCatching { (if (code < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } }.getOrNull()
      conn.disconnect()
      when {
        code in 200..299 -> {
          queue.delete(batch.map { it.seq })
          store.lastUploadAt = System.currentTimeMillis()
          store.lastUploadError = null
          val json = text?.let { runCatching { JSONObject(it) }.getOrNull() }
          Result(true, json?.takeIf { it.has("watched") }?.optBoolean("watched"), false, batch.size)
        }
        code == 400 -> {
          // 형식이 틀린 것은 다시 보내도 실패합니다
          log("서버가 형식을 거절해 ${batch.size}건 버림: ${text?.take(200)}")
          queue.delete(batch.map { it.seq })
          Result(true, null, false, 0)
        }
        code == 401 -> {
          store.tokenRejected = true
          store.lastUploadError = "401"
          log("토큰 거절 (401) — 앱이 새 토큰을 줄 때까지 멈춤")
          Result(false, null, true, 0)
        }
        else -> {
          store.lastUploadError = "HTTP $code"
          Result(false, null, false, 0)
        }
      }
    } catch (e: Exception) {
      store.lastUploadError = e.javaClass.simpleName
      Result(false, null, false, 0)
    }
  }

  /** 원격 설정 다시 받기 (설계서 7장). 실패하면 null */
  fun fetchConfig(): JSONObject? {
    val base = store.apiBase ?: return null
    val token = store.token ?: return null
    if (store.tokenRejected) return null
    return try {
      val conn = (URL("$base/locations/engine-config").openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 15_000
        setRequestProperty("Authorization", "Bearer $token")
      }
      val code = conn.responseCode
      if (code == 401) store.tokenRejected = true
      val text = if (code in 200..299) conn.inputStream.bufferedReader().use { it.readText() } else null
      conn.disconnect()
      text?.let { JSONObject(it).optJSONObject("params") }
    } catch (e: Exception) {
      null
    }
  }

  companion object {
    const val MAX_AGE_MS = 7L * 24 * 60 * 60_000

    fun iso(ms: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))
  }
}
