#!/bin/bash
# 会话文件清理（F 项，四家建议放在主程序之外，用独立脚本）
#
# 背景：/var/lib/qqagent/sessions/ 每换代就多一个目录，每天增长几 MB，目前靠人手动删。
# 状态：默认 dry-run —— 只打印清单，不动文件。要真删必须显式加 --apply。
#
# 用法：
#   ./sessions-cleanup.sh                  # 报告：总大小、各目录大小、超过保留期的候选
#   ./sessions-cleanup.sh --apply          # 归档（不是删除）超过保留期的会话
#   ./sessions-cleanup.sh --apply --purge  # 直接删除（不推荐，省一次确认）
#   ./sessions-cleanup.sh --keep-days 14   # 改保留期（默认 30 天）
#
# 归档目录：/root/archive-sessions/<日期>/ —— 保留可恢复性（四家一致要求"先归档后删除"）

set -u
ROOT="/var/lib/qqagent/sessions"
ARCHIVE="/root/archive-sessions"
KEEP_DAYS=30
APPLY=0
PURGE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --purge) PURGE=1 ;;
    --keep-days) shift; KEEP_DAYS="${1:-30}" ;;
    --keep-days=*) KEEP_DAYS="${1#*=}" ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数: $1"; exit 2 ;;
  esac
  shift
done

case "$KEEP_DAYS" in ''|*[!0-9]*) echo "保留天数必须是数字"; exit 2 ;; esac

if [ ! -d "$ROOT" ]; then
  echo "会话目录不存在：$ROOT"
  exit 0
fi

total=$(du -sh "$ROOT" 2>/dev/null | cut -f1)
echo "会话根目录：$ROOT"
echo "总占用：$total    保留期：${KEEP_DAYS} 天    模式：$([ "$APPLY" -eq 1 ] && { [ "$PURGE" -eq 1 ] && echo '删除' || echo '归档'; } || echo '仅报告')"
echo

echo "=== 各会话目录 ==="
find "$ROOT" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | while read -r d; do
  sz=$(du -sh "$d" 2>/dev/null | cut -f1)
  n=$(find "$d" -type f 2>/dev/null | wc -l)
  last=$(find "$d" -type f -printf '%T@\n' 2>/dev/null | sort -n | tail -1 | cut -d. -f1)
  if [ -n "${last:-}" ]; then
    days=$(( ( $(date +%s) - last ) / 86400 ))
  else
    days="?"
  fi
  printf '  %-6s %4s 个文件  最后活动 %s 天前  %s\n' "$sz" "$n" "$days" "$(basename "$d")"
done
echo

# 候选：目录内最新文件也超过保留期
CAND=$(find "$ROOT" -mindepth 1 -maxdepth 1 -type d -mtime "+${KEEP_DAYS}" 2>/dev/null)
if [ -z "$CAND" ]; then
  echo "没有超过 ${KEEP_DAYS} 天的会话，无需处理。"
  exit 0
fi

echo "=== 超过 ${KEEP_DAYS} 天的会话（$(echo "$CAND" | wc -l) 个）==="
echo "$CAND" | while read -r d; do
  printf '  %-6s %s\n' "$(du -sh "$d" 2>/dev/null | cut -f1)" "$(basename "$d")"
done
echo

if [ "$APPLY" -ne 1 ]; then
  echo "以上仅为报告（dry-run）。要归档执行：$0 --apply"
  echo "归档位置：$ARCHIVE/$(date +%Y%m%d)/"
  exit 0
fi

STAMP=$(date +%Y%m%d-%H%M%S)
DEST="$ARCHIVE/$STAMP"
mkdir -p "$DEST" || { echo "创建归档目录失败"; exit 1; }

moved=0
echo "$CAND" | while read -r d; do
  [ -d "$d" ] || continue
  name=$(basename "$d")
  if [ "$PURGE" -eq 1 ]; then
    rm -rf "$d" && echo "  已删除 $name"
  else
    mv "$d" "$DEST/" && echo "  已归档 $name → $DEST/$name"
  fi
  moved=$((moved + 1))
done

logger -t qq-sessions "会话清理完成：模式=$([ "$PURGE" -eq 1 ] && echo delete || echo archive)，归档到 $DEST"
echo
echo "完成。当前占用：$(du -sh "$ROOT" 2>/dev/null | cut -f1)"
if [ "$PURGE" -ne 1 ]; then
  echo "归档目录：$DEST（确认无误后可手动删除）"
fi
