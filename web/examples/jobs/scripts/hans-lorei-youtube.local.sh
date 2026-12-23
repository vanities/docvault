#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DOCVAULT_DATA_DIR:-/data}"
JOB_ID="${DOCVAULT_JOB_ID:-hans-lorei-youtube-daily}"
# Hans Lorei: interior designer and home builder. Nearly everything is a Short, and
# Shorts are listed on the SEPARATE /shorts tab, so scrape it with /videos (the channel
# has no /streams tab; asking for one fails the run). The dedup below merges them.
# Channel ids, not @handles: a handle can be reassigned.
SOURCE_URLS=(
  "https://www.youtube.com/channel/UCHSgfm5Bw4kg5rx907ggIsA/videos"
  "https://www.youtube.com/channel/UCHSgfm5Bw4kg5rx907ggIsA/shorts"
)
DOMAIN="home"
TAGS_JSON='["hans-lorei","youtube","home"]'
# Only a title that matches TITLE_INCLUDE and not TITLE_EXCLUDE is filed
# (case-insensitive regexes; an empty TITLE_INCLUDE files everything). The rest are
# listed in skipped-off-topic.tsv and reconsidered each run. This channel is all
# design, so both are empty.
TITLE_INCLUDE=''
TITLE_EXCLUDE=''
BASE_URL="${DOCVAULT_URL:-http://127.0.0.1:${DOCVAULT_PORT:-3005}}"
# Shorts are a minute or less, so the window covers the whole channel (about 90) and
# the back catalog fills in over a week of runs.
LIMIT="${DOCVAULT_JOB_LIMIT:-15}"
PLAYLIST_END="${DOCVAULT_PLAYLIST_END:-100}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="$DATA_DIR/jobs/output/home-research/$JOB_ID/$STAMP"
LATEST_DIR="$DATA_DIR/jobs/output/home-research/$JOB_ID/latest"
STATE_DIR="$DATA_DIR/jobs/state/$JOB_ID"
PROCESSED_URLS="$STATE_DIR/processed-source-urls.txt"
mkdir -p "$OUT_DIR" "$(dirname "$LATEST_DIR")" "$STATE_DIR"
touch "$PROCESSED_URLS"

command -v yt-dlp >/dev/null 2>&1 || { printf '[%s] ERROR: yt-dlp not found\n' "$JOB_ID" >&2; exit 127; }
SOURCE_FAIL_COUNT=0
CHANNEL_FILES=()
idx=0
for url in "${SOURCE_URLS[@]}"; do
  cf="$OUT_DIR/youtube-channel-$idx.json"
  printf '[%s] Fetching Hans Lorei YouTube metadata from %s\n' "$JOB_ID" "$url"
  if ! yt-dlp --js-runtimes deno --socket-timeout 15 --retries 2 --extractor-retries 2 --retry-sleep 'http:exp=5:30' --flat-playlist --playlist-end "$PLAYLIST_END" --dump-single-json "$url" > "$cf"; then
    printf '[%s] ERROR: channel discovery failed for %s\n' "$JOB_ID" "$url" >&2
    printf '{}' > "$cf"
    SOURCE_FAIL_COUNT=$((SOURCE_FAIL_COUNT + 1))
  fi
  CHANNEL_FILES+=("$cf")
  idx=$((idx + 1))
done
CHANNELS_CSV="$(IFS=,; printf '%s' "${CHANNEL_FILES[*]}")"
printf '%s\n' "${SOURCE_URLS[@]}" > "$OUT_DIR/source-url.txt"

bun -e '
const fs = require("fs");
const [channelPathsRaw, storePath, processedPath, queuePath, limitRaw, includeRaw, excludeRaw, offTopicPath, membersOnlyPath] = process.argv.slice(1);
const limit = Number(limitRaw || 5);
const include = includeRaw ? new RegExp(includeRaw, "i") : null;
const exclude = excludeRaw ? new RegExp(excludeRaw, "i") : null;
const offTopic = [];
const membersOnly = [];
const norm = (s) => String(s || "").toLowerCase().replace(/\b(19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
const seenUrls = new Set();
const seenTitles = new Set();
try { const store = JSON.parse(fs.readFileSync(storePath, "utf8")); for (const e of Object.values(store.entries || {})) { if (e?.sourceUrl) seenUrls.add(String(e.sourceUrl)); if (e?.title) seenTitles.add(norm(e.title)); } } catch {}
try { for (const line of fs.readFileSync(processedPath, "utf8").split(/\r?\n/)) if (line.trim()) seenUrls.add(line.trim()); } catch {}
const entries = [];
for (const cp of String(channelPathsRaw).split(",").filter(Boolean)) {
  try { const ch = JSON.parse(fs.readFileSync(cp, "utf8")); for (const e of ch.entries || []) entries.push(e); } catch {}
}
const rows = [];
for (const e of entries) {
  const id = e?.id || (String(e?.url || "").match(/[?&]v=([^&]+)/) || [])[1];
  if (!id) continue;
  const url = String(e?.url || "").startsWith("http") ? String(e.url) : `https://www.youtube.com/watch?v=${id}`;
  const title = e?.title || id;
  const titleKey = norm(title);
  if (seenUrls.has(url) || (titleKey && seenTitles.has(titleKey))) continue;
  if ((include && !include.test(title)) || (exclude && exclude.test(title))) { offTopic.push([url, title]); continue; }
  if (e?.availability === "subscriber_only") { membersOnly.push([url, title]); continue; }
  rows.push([url, title]);
  seenUrls.add(url);
  if (titleKey) seenTitles.add(titleKey);
  if (rows.length >= limit) break;
}
const tsv = (list) => list.map((r) => r.map((v) => String(v).replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n") + (list.length ? "\n" : "");
fs.writeFileSync(queuePath, tsv(rows));
if (offTopic.length) fs.writeFileSync(offTopicPath, tsv(offTopic));
if (membersOnly.length) fs.writeFileSync(membersOnlyPath, tsv(membersOnly));
console.log(rows.length);
' "$CHANNELS_CSV" "$DATA_DIR/.docvault-research.json" "$PROCESSED_URLS" "$OUT_DIR/new-videos.tsv" "$LIMIT" "$TITLE_INCLUDE" "$TITLE_EXCLUDE" "$OUT_DIR/skipped-off-topic.tsv" "$OUT_DIR/skipped-members-only.tsv" > "$OUT_DIR/new-count.txt"
if [ -s "$OUT_DIR/skipped-off-topic.tsv" ]; then
  printf '[%s] Left out %s off-topic title(s); see skipped-off-topic.tsv\n' "$JOB_ID" "$(wc -l < "$OUT_DIR/skipped-off-topic.tsv" | tr -d ' ')"
fi
# The channel listing marks members-only videos, so they are left out here instead of
# costing a request each. They are not marked processed: one made public later is filed.
if [ -s "$OUT_DIR/skipped-members-only.tsv" ]; then
  printf '[%s] Left out %s members-only title(s); see skipped-members-only.tsv\n' "$JOB_ID" "$(wc -l < "$OUT_DIR/skipped-members-only.tsv" | tr -d ' ')"
fi

SUCCESS_COUNT=0
FAIL_COUNT="$SOURCE_FAIL_COUNT"
SKIPPED_COUNT=0
DEFERRED_COUNT=0
while IFS=$'\t' read -r VIDEO_URL TITLE; do
  [ -n "${VIDEO_URL:-}" ] || continue
  PAYLOAD="$OUT_DIR/payload-$SUCCESS_COUNT-$FAIL_COUNT-$SKIPPED_COUNT-$DEFERRED_COUNT.json"
  RESPONSE="$OUT_DIR/response-$SUCCESS_COUNT-$FAIL_COUNT-$SKIPPED_COUNT-$DEFERRED_COUNT.json"
  VIDEO_URL="$VIDEO_URL" DOMAIN="$DOMAIN" TAGS_JSON="$TAGS_JSON" bun -e 'process.stdout.write(JSON.stringify({ url: process.env.VIDEO_URL, domain: process.env.DOMAIN, tags: JSON.parse(process.env.TAGS_JSON || "[]") }))' > "$PAYLOAD"
  printf '[%s] Ingesting unseen YouTube video: %s\n' "$JOB_ID" "$VIDEO_URL"
  # Keep the response body: it explains rate limits/timeouts and retry timing.
  # Caption retries are handled by the server; POSTs are not blindly retried.
  HTTP_CODE="$(curl -sS --connect-timeout 10 --max-time 900 -o "$RESPONSE" -w '%{http_code}' -X POST "$BASE_URL/api/research/youtube" -H 'Content-Type: application/json' --data-binary "@$PAYLOAD" || true)"
  if [ "$HTTP_CODE" = "200" ] || [ "$HTTP_CODE" = "201" ]; then
    printf '%s\n' "$VIDEO_URL" >> "$PROCESSED_URLS"
    SUCCESS_COUNT=$((SUCCESS_COUNT + 1))
  elif grep -q '"code":"not-ready"' "$RESPONSE" 2>/dev/null; then
    # Live, upcoming, or just uploaded: captions come later. Left unprocessed so a
    # later run files it; deferred=N asks the runner to check back early.
    printf '[%s] Deferred until captions are published: %s\n' "$JOB_ID" "$VIDEO_URL"
    DEFERRED_COUNT=$((DEFERRED_COUNT + 1))
  elif grep -qiE "members.only|available to this channel" "$RESPONSE" 2>/dev/null; then
    # Members-only uploads are routine on channels with memberships and can't be filed
    # without one, so they skip without a warning (the server logs them at info too).
    printf '%s\n' "$VIDEO_URL" >> "$PROCESSED_URLS"
    printf '%s\t%s\n' "$VIDEO_URL" "$TITLE" >> "$OUT_DIR/skipped-members-only.tsv"
    printf '[%s] Members-only video skipped: %s\n' "$JOB_ID" "$VIDEO_URL"
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
  elif grep -qiE "private video|video unavailable|age.restricted|removed by the uploader" "$RESPONSE" 2>/dev/null; then
    printf '%s\n' "$VIDEO_URL" >> "$PROCESSED_URLS"
    printf '%s\t%s\n' "$VIDEO_URL" "$TITLE" >> "$OUT_DIR/skipped-inaccessible.tsv"
    printf '[%s] WARNING: unavailable video skipped: %s\n' "$JOB_ID" "$VIDEO_URL" >&2
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
  elif grep -qi 'no English captions' "$RESPONSE" 2>/dev/null; then
    # Past the server's caption grace period (younger videos come back not-ready),
    # so it will not be captioned; retrying it every run only kept the job red.
    printf '%s\n' "$VIDEO_URL" >> "$PROCESSED_URLS"
    printf '%s\t%s\n' "$VIDEO_URL" "$TITLE" >> "$OUT_DIR/skipped-no-captions.tsv"
    printf '[%s] WARNING: video without English captions skipped: %s\n' "$JOB_ID" "$VIDEO_URL" >&2
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
  else
    REASON="$(bun -e 'const fs=require("fs"); try { const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); console.log(String(r.error || "unknown ingest failure").replace(/\s+/g," ").slice(0,500) + (r.retryAt ? " retryAt="+r.retryAt : "")); } catch { console.log("network failure or invalid response body"); }' "$RESPONSE")"
    printf '[%s] ERROR: video=%s http=%s reason=%s\n' "$JOB_ID" "$VIDEO_URL" "$HTTP_CODE" "$REASON" >&2
    printf '%s\t%s\t%s\n' "$VIDEO_URL" "$TITLE" "$REASON" >> "$OUT_DIR/failed-videos.tsv"
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
done < "$OUT_DIR/new-videos.tsv"

sort -u "$PROCESSED_URLS" -o "$PROCESSED_URLS"
rm -f "$LATEST_DIR"
ln -s "$OUT_DIR" "$LATEST_DIR"
printf '[%s] Wrote %s; candidates=%s ingested=%s skipped=%s deferred=%s failed=%s\n' "$JOB_ID" "$OUT_DIR" "$(cat "$OUT_DIR/new-count.txt")" "$SUCCESS_COUNT" "$SKIPPED_COUNT" "$DEFERRED_COUNT" "$FAIL_COUNT"
