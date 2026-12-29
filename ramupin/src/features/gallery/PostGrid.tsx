import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { FlatList, Image, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { AppText, Avatar } from '@/components/ui';
import { makeStyles, useColors } from '@/theme';
import type { GalleryPost } from '@/types/models';

import { VideoPlaceholder } from './MediaView';

interface PostGridProps {
  posts: GalleryPost[];
  header?: ReactNode;
  /** 썸네일 왼쪽 아래에 올린 사람 표시 (그룹 모아보기) */
  showAuthor?: boolean;
  /** 썸네일 아래쪽에 그룹방 이름 (12-15 대표 피그마: 전체 사진 보기에서 사진마다 그룹방 이름) */
  showGroupName?: boolean;
  /** 게시물을 눌렀을 때 전체화면으로 넘길 범위 */
  scope: string;
  emptyText?: string;
  /** 격자 위 격자 아이콘 줄을 숨김 (12-11 대표: 내 정보 화면에 필요 없음) */
  hideGridTab?: boolean;
  /** 눌렀을 때 전체화면 대신 할 일 (사진탭 격자: 그 그룹방으로) */
  onPressPost?: (post: GalleryPost) => void;
}

const COLUMNS = 3;
const GAP = 2;

/** 피그마: 그룹 게시물 모아보기 (283:20215) / 사용자 게시물 (119:42163) — 3열, 세로형 썸네일 */
export function PostGrid({ posts, header, showAuthor, showGroupName, scope, emptyText, hideGridTab, onPressPost }: PostGridProps) {
  const styles = useStyles();
  const colors = useColors();
  const { width } = useWindowDimensions();
  const size = (width - GAP * (COLUMNS - 1)) / COLUMNS;

  return (
    <FlatList
      data={posts}
      numColumns={COLUMNS}
      keyExtractor={(p) => p.id}
      ListHeaderComponent={
        <>
          {header}
          {hideGridTab ? null : (
            <View style={styles.tabRow}>
              <View style={styles.gridTab}>
                <Ionicons name="grid-outline" size={20} color={colors.textStrong} />
              </View>
            </View>
          )}
        </>
      }
      ListEmptyComponent={
        emptyText ? (
          <AppText variant="label1" color={colors.textMuted} align="center" style={styles.empty}>
            {emptyText}
          </AppText>
        ) : null
      }
      columnWrapperStyle={styles.row}
      contentContainerStyle={styles.content}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="imagebutton"
          onPress={() => (onPressPost ? onPressPost(item) : router.push({ pathname: '/gallery/post/[postId]', params: { postId: item.id, scope } }))}
          style={{ width: size, height: size * 1.33 }}
        >
          {/* 동영상 주소는 <Image> 로 그릴 수 없어 검은 칸이었습니다 (대표 리포트 11) */}
          {item.media[0]?.type === 'video' ? <VideoPlaceholder /> : <Image source={{ uri: item.media[0]?.uri }} style={StyleSheet.absoluteFill} />}
          {showGroupName && item.groupName ? (
            <View style={styles.groupName}>
              <AppText variant="microBold" color={colors.white} numberOfLines={1}>
                {item.groupName}
              </AppText>
            </View>
          ) : null}
          {showAuthor ? (
            <View style={[styles.author, showGroupName && item.groupName ? styles.authorAboveName : null]}>
              <Avatar name={item.author.nickname} imageUrl={item.author.avatarUrl} size={22} />
            </View>
          ) : null}
          {item.media.length > 1 ? (
            <Ionicons name="copy" size={16} color={colors.white} style={styles.video} />
          ) : item.media[0]?.type !== 'video' && item.media.some((m) => m.type === 'video') ? (
            <Ionicons name="play" size={18} color={colors.white} style={styles.video} />
          ) : null}
        </Pressable>
      )}
    />
  );
}

const useStyles = makeStyles((colors) => ({
  content: { paddingBottom: 120 },
  row: { gap: GAP, marginBottom: GAP },
  tabRow: { paddingHorizontal: 20, borderBottomWidth: 1, borderBottomColor: colors.surfaceStrong, marginBottom: 4 },
  gridTab: { width: 52, height: 44, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: colors.surfaceStrong },
  author: { position: 'absolute', left: 10, bottom: 10 },
  authorAboveName: { bottom: 30 },
  groupName: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: 'rgba(0,0,0,0.45)' },
  video: { position: 'absolute', right: 8, top: 8 },
  empty: { paddingVertical: 48 },
}));
