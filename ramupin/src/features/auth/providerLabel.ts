import i18n from '@/i18n';

/** 안내 문구에 쓸 로그인 제공자 이름 ('naver' → '네이버'). 모르는 제공자는 그대로 */
export function providerLabel(provider: string): string {
  return i18n.t(`profileEdit.provider.${provider}`, { defaultValue: provider });
}
