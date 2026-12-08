#!/usr/bin/env bash
# Block Race 実験版を「個人の fork」の GitHub Pages に公開する。
#
# - 研究室のリポジトリ（furuhashilab/...）には何もしない。push 先が研究室なら止まる
# - 今のコミットをビルドし、fork の gh-pages ブランチに上書きで置く（ソースのブランチは変えない）
# - 公開先：https://<自分のID>.github.io/<リポジトリ名>/#/block-race
#
# 使い方（experiment/block-race で、コミットしてから）：
#   bash scripts/publish-block-race-demo.sh
# 前もって fork を remote "fork" として登録しておく：
#   git remote add fork https://github.com/<自分のID>/furuhashilab-drone-territory-sandbox.git
set -euo pipefail

REMOTE="${REMOTE:-fork}"
url="$(git remote get-url "$REMOTE")"
case "$url" in
  *github.com[:/]furuhashilab/*)
    echo "止めました：remote \"$REMOTE\" が研究室のリポジトリを指しています（$url）" >&2
    exit 1 ;;
  *github.com[:/]*) ;;
  *) echo "止めました：remote \"$REMOTE\" が GitHub ではありません（$url）" >&2; exit 1 ;;
esac

owner_repo="$(printf '%s' "$url" | sed -E 's#^.*github\.com[:/]##; s#\.git$##')"
owner="${owner_repo%%/*}"
repo="${owner_repo##*/}"

if [ -n "$(git status --porcelain)" ]; then
  echo "止めました：コミットしていない変更があります。公開するのはコミット済みの内容だけにします" >&2
  exit 1
fi

rev="$(git rev-parse --short HEAD)"
branch="$(git branch --show-current)"

echo "ビルド中（base=/$repo/）…"
rm -rf dist
# VITE_BLOCK_RACE_DEMO=1：Block Race だけの公開版にする（ログインの要る陣取りの画面へは行かず、戦略版を開く）
VITE_BASE_PATH="/$repo/" VITE_BLOCK_RACE_DEMO=1 npm run build >/dev/null

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp -R dist/. "$tmp/"
rm -f "$tmp/.gitkeep"
touch "$tmp/.nojekyll"
git -C "$tmp" init -q -b gh-pages
git -C "$tmp" add -A
# 名前とメールは、公開するコミットの作者と同じにする
git -C "$tmp" -c user.name="$(git log -1 --format=%an)" -c user.email="$(git log -1 --format=%ae)" \
  commit -q -m "Block Race デモ公開（$branch @ $rev）"
git -C "$tmp" push -q -f "$url" gh-pages:gh-pages

echo "公開しました（数分で反映）：https://$owner.github.io/$repo/#/block-race"
if [ -f src/ui/screens/block-race-strategy.ts ]; then
  echo "戦略版：https://$owner.github.io/$repo/#/block-race-strategy"
fi
