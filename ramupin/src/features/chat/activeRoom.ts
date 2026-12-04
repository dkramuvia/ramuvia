/**
 * 지금 화면에 열려 있는 대화방 (12-04).
 * 앱을 쓰는 중에 온 채팅 알림은 상단에 띄우되, 바로 그 대화방을 보고 있을 때만 숨깁니다
 * (대표 요청: 앱 화면을 보고 있을 때 메시지가 오면 반응이 없음).
 */
let activeRoomId: string | null = null;

export function setActiveChatRoom(roomId: string | null) {
  activeRoomId = roomId;
}

export function getActiveChatRoom() {
  return activeRoomId;
}
