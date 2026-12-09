package expo.modules.ramupingps.engine

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/**
 * 전송 큐 (설계서 8.3). 앱이 종료돼도 남도록 SQLite 에 둡니다.
 *
 * seq = 기기별로 1씩 느는 일련번호(설계서 8.4). AUTOINCREMENT 라 지운 번호를 다시 쓰지 않아,
 * 서버가 seq 로 중복을 걸러도(12.2 규칙 1) 새 점이 버려지지 않습니다.
 */
class EngineQueue(context: Context) : SQLiteOpenHelper(context, "ramupin-engine-queue.db", null, 1) {
  data class Item(val seq: Long, val kind: String, val event: String, val payload: JSONObject, val immediate: Boolean, val createdAt: Long)

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      "CREATE TABLE items (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, event TEXT NOT NULL, " +
        "payload TEXT NOT NULL, immediate INTEGER NOT NULL, created_at INTEGER NOT NULL)",
    )
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

  /** 넣고 seq 를 돌려줍니다. payload 에 seq 를 채워 저장합니다 */
  @Synchronized
  fun add(kind: String, event: String, payload: JSONObject, immediate: Boolean, now: Long): Long {
    val db = writableDatabase
    val values = ContentValues().apply {
      put("kind", kind)
      put("event", event)
      put("payload", payload.toString())
      put("immediate", if (immediate) 1 else 0)
      put("created_at", now)
    }
    val seq = db.insert("items", null, values)
    payload.put("seq", seq)
    db.update("items", ContentValues().apply { put("payload", payload.toString()) }, "seq = ?", arrayOf(seq.toString()))
    return seq
  }

  @Synchronized
  fun all(limit: Int = 5000): List<Item> {
    val out = ArrayList<Item>()
    readableDatabase.rawQuery("SELECT seq, kind, event, payload, immediate, created_at FROM items ORDER BY seq LIMIT $limit", null).use { c ->
      while (c.moveToNext()) {
        out.add(Item(c.getLong(0), c.getString(1), c.getString(2), JSONObject(c.getString(3)), c.getInt(4) == 1, c.getLong(5)))
      }
    }
    return out
  }

  @Synchronized
  fun count(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM items", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

  @Synchronized
  fun hasImmediate(): Boolean = readableDatabase.rawQuery("SELECT 1 FROM items WHERE immediate = 1 LIMIT 1", null).use { it.moveToFirst() }

  @Synchronized
  fun delete(seqs: Collection<Long>) {
    if (seqs.isEmpty()) return
    val db = writableDatabase
    db.beginTransaction()
    try {
      for (chunk in seqs.chunked(500)) db.execSQL("DELETE FROM items WHERE seq IN (${chunk.joinToString(",")})")
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  @Synchronized
  fun clear() {
    writableDatabase.execSQL("DELETE FROM items")
  }

  /** 7일 넘은 것은 서버도 버리므로 지웁니다 (서버 ingest-rules MAX_AGE) */
  @Synchronized
  fun dropOlderThan(ms: Long): Int = writableDatabase.delete("items", "created_at < ?", arrayOf(ms.toString()))

  /**
   * 큐가 너무 커지면(500건 넘음) 이동 점(MOVE)의 경로를 단순화해 줄입니다 (설계서 8.3).
   * 출발·도착·생존 신호 같은 이벤트는 지우지 않습니다. 지운 개수를 돌려줍니다
   */
  @Synchronized
  fun trim(maxPoints: Int = 500, toleranceM: Double = 20.0): Int {
    val moves = all().filter { it.kind == "point" && (it.event == "MOVE" || it.event == "LIVE") }
    if (moves.size <= maxPoints) return 0
    val fixes = moves.map { m -> Fix(m.payload.optDouble("latitude"), m.payload.optDouble("longitude"), 0.0, 0, null, null, null, null, null) }
    val keep = BooleanArray(fixes.size)
    keep[0] = true
    keep[fixes.size - 1] = true
    var tolerance = toleranceM
    // 허용 오차를 늘려 가며 maxPoints 아래로 (아주 긴 이동이면 한 번으로 부족할 수 있음)
    while (true) {
      java.util.Arrays.fill(keep, false)
      keep[0] = true
      keep[fixes.size - 1] = true
      val stack = ArrayDeque<Pair<Int, Int>>()
      stack.addLast(0 to fixes.size - 1)
      while (stack.isNotEmpty()) {
        val (s, e) = stack.removeLast()
        var maxD = 0.0
        var idx = -1
        for (i in s + 1 until e) {
          val d = Geo.segmentDistanceM(fixes[i], fixes[s], fixes[e])
          if (d > maxD) { maxD = d; idx = i }
        }
        if (idx >= 0 && maxD > tolerance) {
          keep[idx] = true
          stack.addLast(s to idx)
          stack.addLast(idx to e)
        }
      }
      if (keep.count { it } <= maxPoints || tolerance > 2000) break
      tolerance *= 2
    }
    val drop = moves.filterIndexed { i, _ -> !keep[i] }.map { it.seq }
    delete(drop)
    return drop.size
  }
}
