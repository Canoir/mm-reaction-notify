const UNICODE_EMOJI_MAP = Object.freeze({
  "+1": "\u{1F44D}",
  thumbsup: "\u{1F44D}",
  "-1": "\u{1F44E}",
  thumbsdown: "\u{1F44E}",
  heart: "\u2764\uFE0F",
  red_heart: "\u2764\uFE0F",
  fire: "\u{1F525}",
  rocket: "\u{1F680}",
  eyes: "\u{1F440}",
  tada: "\u{1F389}",
  "100": "\u{1F4AF}",
  white_check_mark: "\u2705",
  heavy_check_mark: "\u2714\uFE0F",
  check: "\u2705",
  x: "\u274C",
  cross_mark: "\u274C",
  pray: "\u{1F64F}",
  clap: "\u{1F44F}",
  raised_hands: "\u{1F64C}",
  ok_hand: "\u{1F44C}",
  wave: "\u{1F44B}",
  muscle: "\u{1F4AA}",
  handshake: "\u{1F91D}",
  point_up: "\u261D\uFE0F",
  point_up_2: "\u{1F446}",
  point_right: "\u{1F449}",
  joy: "\u{1F602}",
  rofl: "\u{1F923}",
  smile: "\u{1F604}",
  grinning: "\u{1F600}",
  grin: "\u{1F601}",
  smiley: "\u{1F603}",
  slightly_smiling_face: "\u{1F642}",
  laughing: "\u{1F606}",
  wink: "\u{1F609}",
  blush: "\u{1F60A}",
  heart_eyes: "\u{1F60D}",
  smiling_face_with_three_hearts: "\u{1F970}",
  kissing_heart: "\u{1F618}",
  sunglasses: "\u{1F60E}",
  star_struck: "\u{1F929}",
  partying_face: "\u{1F973}",
  thinking: "\u{1F914}",
  thinking_face: "\u{1F914}",
  saluting_face: "\u{1FAE1}",
  melting_face: "\u{1FAE0}",
  sweat_smile: "\u{1F605}",
  relieved: "\u{1F60C}",
  neutral_face: "\u{1F610}",
  grimacing: "\u{1F62C}",
  open_mouth: "\u{1F62E}",
  astonished: "\u{1F632}",
  flushed: "\u{1F633}",
  mind_blown: "\u{1F92F}",
  exploding_head: "\u{1F92F}",
  sob: "\u{1F62D}",
  cry: "\u{1F622}",
  confused: "\u{1F615}",
  disappointed: "\u{1F61E}",
  worried: "\u{1F61F}",
  angry: "\u{1F620}",
  rage: "\u{1F621}",
  facepalm: "\u{1F926}",
  shrug: "\u{1F937}",
  raised_eyebrow: "\u{1F928}",
  monocle: "\u{1F9D0}",
  nerd_face: "\u{1F913}",
  sleeping: "\u{1F634}",
  innocent: "\u{1F607}",
  see_no_evil: "\u{1F648}",
  hear_no_evil: "\u{1F649}",
  speak_no_evil: "\u{1F64A}",
  star: "\u2B50",
  star2: "\u{1F31F}",
  sparkles: "\u2728",
  zap: "\u26A1",
  bulb: "\u{1F4A1}",
  trophy: "\u{1F3C6}",
  medal: "\u{1F3C5}",
  crown: "\u{1F451}",
  gem: "\u{1F48E}",
  gift: "\u{1F381}",
  confetti_ball: "\u{1F38A}",
  balloon: "\u{1F388}",
  bell: "\u{1F514}",
  bookmark: "\u{1F516}",
  pushpin: "\u{1F4CC}",
  memo: "\u{1F4DD}",
  warning: "\u26A0\uFE0F",
  rotating_light: "\u{1F6A8}",
  stopwatch: "\u23F1\uFE0F",
  hourglass: "\u231B",
  hourglass_flowing_sand: "\u23F3",
  clock: "\u{1F552}",
  calendar: "\u{1F4C5}",
  wrench: "\u{1F527}",
  hammer: "\u{1F528}",
  gear: "\u2699\uFE0F",
  bug: "\u{1F41B}",
  lock: "\u{1F512}",
  key: "\u{1F511}",
  mag: "\u{1F50D}",
  chart_with_upwards_trend: "\u{1F4C8}",
  bar_chart: "\u{1F4CA}",
  moneybag: "\u{1F4B0}",
  coffee: "\u2615",
  tea: "\u{1F375}",
  pizza: "\u{1F355}",
  cake: "\u{1F370}",
  champagne: "\u{1F37E}",
  beers: "\u{1F37B}",
  green_heart: "\u{1F49A}",
  blue_heart: "\u{1F499}",
  purple_heart: "\u{1F49C}",
  yellow_heart: "\u{1F49B}",
  orange_heart: "\u{1F9E1}",
  white_heart: "\u{1F90D}",
  black_heart: "\u{1F5A4}",
  sparkling_heart: "\u{1F496}",
  heartpulse: "\u{1F497}",
  two_hearts: "\u{1F495}",
  broken_heart: "\u{1F494}",
  boom: "\u{1F4A5}",
  collision: "\u{1F4A5}",
  rainbow: "\u{1F308}",
  sun: "\u2600\uFE0F",
  sunny: "\u2600\uFE0F",
  moon: "\u{1F319}",
  snowflake: "\u2744\uFE0F",
  christmas_tree: "\u{1F384}",
  chess_pawn: "\u265F\uFE0F",
  dart: "\u{1F3AF}",
  checkered_flag: "\u{1F3C1}",
  package: "\u{1F4E6}",
  mega: "\u{1F4E3}",
  loudspeaker: "\u{1F4E2}",
  speech_balloon: "\u{1F4AC}",
  thought_balloon: "\u{1F4AD}",
  envelope: "\u2709\uFE0F",
  link: "\u{1F517}",
  paperclip: "\u{1F4CE}",
  thumbs_up: "\u{1F44D}",
  thumbs_down: "\u{1F44E}",
  plus_one: "\u{1F44D}",
  minus_one: "\u{1F44E}",
  arrow_up: "\u2B06\uFE0F",
  arrow_down: "\u2B07\uFE0F",
  arrow_right: "\u27A1\uFE0F",
  recycle: "\u267B\uFE0F",
  shield: "\u{1F6E1}\uFE0F",
  sos: "\u{1F198}",
  question: "\u2753",
  exclamation: "\u2757",
  heavy_plus_sign: "\u2795",
  heavy_minus_sign: "\u2796",
  ok: "\u{1F197}",
  cool: "\u{1F192}",
  new: "\u{1F195}",
  zap_bolt: "\u26A1",
  infinity: "\u267E\uFE0F",
});

export function normalizeEmojiName(name) {
  return String(name || "")
    .trim()
    .replace(/^:+|:+$/g, "")
    .toLowerCase();
}

export function resolveEmojiDisplay(emojiName, customEmojiId, basePath = "") {
  const cleanName = normalizeEmojiName(emojiName) || "reaction";
  const safeBase = String(basePath || "").replace(/\/+$/, "");

  if (customEmojiId && typeof customEmojiId === "string") {
    return {
      kind: "image",
      src: `${safeBase}/api/v4/emoji/${encodeURIComponent(customEmojiId)}/image`,
      alt: `:${cleanName}:`,
      fallback: `:${cleanName}:`,
      label: `:${cleanName}:`,
    };
  }

  // Strip skin-tone modifier suffix (e.g. "+1::skin-tone-3") for base Unicode lookup.
  const baseName = cleanName.split("::")[0];
  const unicode = UNICODE_EMOJI_MAP[cleanName] || UNICODE_EMOJI_MAP[baseName];
  if (unicode) {
    return {
      kind: "unicode",
      text: unicode,
      label: `:${cleanName}:`,
    };
  }

  return {
    kind: "shortcode",
    text: `:${cleanName}:`,
    label: `:${cleanName}:`,
  };
}

export function formatRelativeTime(timestampMs, nowMs = Date.now()) {
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) {
    return "";
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) {
    return "just now";
  }
  if (diffSec < 60) {
    return `${diffSec}s ago`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) {
    return `${diffDay}d ago`;
  }
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
