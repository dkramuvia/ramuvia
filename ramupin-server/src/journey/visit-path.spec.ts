import { describe, expect, it } from 'vitest';

import { PATH_LIMIT, visitPath } from './journey.service.js';

/** 12-15 대표 피그마 (13191:6159): 나의 장소 기록 지도에서 점을 선으로 잇는 순서 */
const home = { latitude: 37.15, longitude: 127.07 };
const office = { latitude: 37.2, longitude: 127.1 };
const cafe = { latitude: 37.21, longitude: 127.11 };

describe('visitPath', () => {
  it('오늘부터 거꾸로 받은 날들을 오래된 날부터 다녀간 순서로 잇습니다', () => {
    const today = [home, cafe];
    const yesterday = [home, office];
    expect(visitPath([today, yesterday])).toEqual([home, office, home, cafe]);
  });

  it('같은 곳(약 100m 격자)이 연달아 나오면 한 번만 넣습니다', () => {
    const nearHome = { latitude: 37.1501, longitude: 127.0701 };
    expect(visitPath([[home, nearHome, office]])).toEqual([home, office]);
  });

  it('기록이 없는 날은 건너뜁니다', () => {
    expect(visitPath([[], [office], []])).toEqual([office]);
  });

  it('한도를 넘으면 최근 것을 남깁니다', () => {
    const many = Array.from({ length: PATH_LIMIT + 10 }, (_, i) => ({ latitude: 37 + i * 0.01, longitude: 127 }));
    const path = visitPath([many]);
    expect(path).toHaveLength(PATH_LIMIT);
    expect(path[path.length - 1]).toEqual(many[many.length - 1]);
  });
});
