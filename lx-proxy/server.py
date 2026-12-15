import base64
import collections
import http.server
import json
import os
import urllib.request
import urllib.parse
import urllib.error
import ssl
import datetime
import subprocess
import re
import threading
import time
from functools import partial

PORT = 4568

# API endpoints
XINGHAI_MAIN_API = "https://music-api.gdstudio.xyz/api.php?use_xbridge3=true&loader_name=forest&need_sec_link=1&sec_link_scene=im&theme=light"
SUYIN_QQ_API = "https://oiapi.net/api/QQ_Music"
SUYIN_QQ_KEY = os.environ.get("OIAPI_KEY", "")
SUYIN_163_API = "https://oiapi.net/api/Music_163"
SUYIN_KUWO_API = "https://oiapi.net/api/Kuwo"
SUYIN_MIGU_API = "https://api.xcvts.cn/api/music/migu"

CHANGQING_TEMPLATES = {
    "tx": "http://175.27.166.236/kgqq/qq.php?type=mp3&id={id}&level={level}",
    "wy": "http://175.27.166.236/wy/wy.php?type=mp3&id={id}&level={level}",
    "kw": "https://musicapi.haitangw.net/music/kw.php?type=mp3&id={id}&level={level}",
    "kg": "https://music.haitangw.cc/kgqq/kg.php?type=mp3&id={id}&level={level}",
    "mg": "https://music.haitangw.cc/musicapi/mg.php?type=mp3&id={id}&level={level}",
}

NIANXIN_TEMPLATES = {
    "tx": "https://music.nxinxz.com/kgqq/tx.php?id={id}&level={level}&type=mp3",
    "wy": "http://music.nxinxz.com/wy.php?id={id}&level={level}&type=mp3",
    "kw": "http://music.nxinxz.com/kw.php?id={id}&level={level}&type=mp3",
    "kg": "https://music.nxinxz.com/kgqq/kg.php?id={id}&level={level}&type=mp3",
    "mg": "http://music.nxinxz.com/mg.php?id={id}&level={level}&type=mp3",
}

PLATFORM_QUALITIES = {
    "wy": ["24bit", "flac", "320k", "192k", "128k"],
    "tx": ["24bit", "flac", "320k", "192k", "128k"],
    "kw": ["24bit", "flac", "320k", "192k", "128k"],
    "kg": ["24bit", "flac", "320k", "192k", "128k"],
    "mg": ["24bit", "flac", "320k", "192k", "128k"],
}

PLATFORM_TO_XINGHAI = {"wy": "netease", "tx": "tencent", "kw": "kuwo", "kg": "kugou", "mg": "migu"}
QUALITY_TO_BR = {"128k": "128", "192k": "192", "320k": "320", "flac": "740", "flac24bit": "999", "24bit": "999"}
QUALITY_TO_KUWO_BR = {"flac": 1, "320k": 5, "128k": 7, "24bit": 1}
QUALITY_PRIORITY = ["flac24bit", "flac", "320k", "192k", "128k"]

url_cache = {}
CACHE_TTL = 21600
CACHE_TTL_KW = 300

ssl_ctx = ssl.create_default_context()
ssl_ctx.check_hostname = False
ssl_ctx.verify_mode = ssl.CERT_NONE


def http_get(url, timeout=8):
    try:
        # Encode non-ASCII characters in URL
        encoded = urllib.parse.quote(url, safe=":/?=&%#")
        req = urllib.request.Request(encoded, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx) as resp:
            data = resp.read().decode("utf-8", errors="replace")
            try:
                return json.loads(data.strip())
            except Exception:
                return data
    except Exception as e:
        raise e


AUDIO_CT_RE = re.compile(r"audio/|octet-stream|application/ogg|video/mp4", re.IGNORECASE)


def is_audio_stream(url, timeout=8):
    """Quickly verify a URL serves audio, following redirects."""
    urls = [url]
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme == "http":
            urls.append(parsed._replace(scheme="https").geturl())
    except Exception:
        pass
    for candidate in urls:
        try:
            encoded = urllib.parse.quote(candidate, safe=":/?=&%#")
            req = urllib.request.Request(encoded, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx) as resp:
                ct = resp.headers.get("Content-Type", "")
                if AUDIO_CT_RE.search(ct):
                    return True
        except Exception:
            continue
    return False


def normalize_keyword(k):
    if not k:
        return ""
    k = re.sub(r"\(\s*Live\s*\)", "", k, flags=re.I)
    k = re.sub(r"[（(][^)）]*[)）]", "", k)
    k = re.sub(r"\s+", "", k)
    k = re.sub(r"[^\w\u4e00-\u9fa5]", "", k)
    return k.strip().lower()


def title_match(a, b):
    na, nb = normalize_keyword(a), normalize_keyword(b)
    if not na or not nb:
        return True
    return na in nb or nb in na


def select_quality(requested, supported):
    r = (requested or "128k").lower()
    if r in supported:
        return r
    for q in QUALITY_PRIORITY:
        if q in supported:
            return q
    return supported[0] if supported else "128k"


def quality_to_netease(q):
    q = (q or "128k").lower()
    if q in ("flac", "flac24bit", "hires", "master", "atmos"):
        return "lossless"
    if q in ("320k", "192k"):
        return "exhigh"
    return "standard"


def get_cache(prefix, name, singer, quality):
    key = f"{prefix}_{name}_{singer}_{quality}"
    entry = url_cache.get(key)
    ttl = CACHE_TTL_KW if prefix == "kw" else CACHE_TTL
    if entry and time.time() - entry[1] < ttl:
        return entry[0]
    return None


def set_cache(prefix, name, singer, quality, url):
    key = f"{prefix}_{name}_{singer}_{quality}"
    url_cache[key] = (url, time.time())


# --- Source handlers ---

def xinghai_main_get_url(platform, song_id, quality):
    source = PLATFORM_TO_XINGHAI.get(platform)
    if not source:
        raise Exception("星海主不支持该平台")
    q = select_quality(quality, ["128k", "192k", "320k", "flac", "flac24bit"])
    br = QUALITY_TO_BR.get(q, "128")
    url = f"{XINGHAI_MAIN_API}&types=url&source={urllib.parse.quote(source)}&id={urllib.parse.quote(song_id)}&br={br}"
    res = http_get(url)
    if isinstance(res, dict) and res.get("url"):
        return res["url"]
    raise Exception("星海主无URL")


def suyin_qq_get_url(song_info, quality):
    mid = song_info.get("songmid") or song_info.get("id")
    if not mid:
        raise Exception("溯音QQ缺少songmid")
    br_map = {"128k": 7, "320k": 5, "flac": 4, "24bit": 1}
    br = br_map.get(quality, 7)
    url = f"{SUYIN_QQ_API}?key={SUYIN_QQ_KEY}&type=json&br={br}&n=1&mid={urllib.parse.quote(str(mid))}"
    res = http_get(url)
    if isinstance(res, dict):
        if res.get("music"):
            return res["music"]
        if res.get("url"):
            return res["url"]
        if res.get("message"):
            m = re.search(r"音频链接[：:](.+?)(?:\n|$)", str(res["message"]))
            if m:
                return m.group(1).strip()
    raise Exception("溯音QQ无URL")


def suyin_163_get_url(song_info):
    sid = song_info.get("songmid") or song_info.get("id")
    if not sid:
        raise Exception("溯音163缺少id")
    res = http_get(f"{SUYIN_163_API}?id={urllib.parse.quote(str(sid))}")
    if isinstance(res, dict) and res.get("code") == 0 and res.get("data"):
        item = res["data"][0] if isinstance(res["data"], list) else res["data"]
        if isinstance(item, dict) and item.get("url"):
            return item["url"]
    raise Exception("溯音163无URL")


def parse_kuwo_message(msg):
    """Parse KuWo oiapi message into (title, singer, url)."""
    title_m = re.search(r"歌名[：:](.+?)(?:\n|$)", msg)
    singer_m = re.search(r"歌手[：:](.+?)(?:\n|$)", msg)
    url_m = re.search(r"音乐链接[：:](\S+)", msg)
    return (
        title_m.group(1).strip() if title_m else "",
        singer_m.group(1).strip() if singer_m else "",
        url_m.group(1).strip().replace("$", "=") if url_m else "",
    )


def kuwo_search_terms(name, singer, album=""):
    """Build search keyword variants (title first, then title+singer)."""
    terms = []
    if not name:
        return terms
    plain_name = normalize_keyword(name)
    terms.append(name)
    if singer:
        terms.append(normalize_keyword(f"{name}{singer}"))
        terms.append(normalize_keyword(f"{name} {singer}"))
    if album:
        terms.append(normalize_keyword(f"{name}{album}"))
    seen = set()
    out = []
    for t in terms:
        k = normalize_keyword(t)
        if k and k not in seen:
            seen.add(k)
            out.append(t)
    return out


def singer_match(a, b):
    na, nb = normalize_keyword(a), normalize_keyword(b)
    if not na or not nb:
        return False
    return na in nb or nb in na


def kuwo_version_ok(title, result_singer, requested_name, requested_singer=""):
    """Reject live/cover/instrumental versions; keep exact originals by the right artist."""
    if not title or not requested_name:
        return False
    normalized = normalize_keyword(title)
    requested = normalize_keyword(requested_name)
    if not normalized or not requested:
        return False
    if BAD_KEYWORDS.search(title):
        return False
    # Title must match the requested song name.
    if requested in normalized or normalized in requested:
        title_ok = True
    else:
        title_ok = False
    if not title_ok:
        return False
    # When an artist is known, the matched track must be by that artist too.
    # This prevents e.g. "Can't Stop" resolving CNBLUE while the UI says RHCP.
    if requested_singer:
        return singer_match(result_singer, requested_singer)
    return True


def kuwo_haitangw_stream(rid, quality):
    """Resolve a KuWo rid to a fresh CDN stream via musicapi.haitangw.net kw.php,
    which 302-redirects to a newly signed kuwo CDN URL on every call.
    oiapi's embedded signed URLs are often stale (HTTP 410); this is not."""
    rid = str(rid or "").strip().replace("MUSIC_", "")
    if not rid:
        raise Exception("缺少rid")
    level = quality_to_netease(quality)
    levels = [level] + [l for l in ("exhigh", "standard", "lossless") if l != level]
    for lv in levels:
        url = f"https://musicapi.haitangw.net/music/kw.php?type=mp3&id={urllib.parse.quote(rid)}&level={lv}"
        if is_audio_stream(url):
            return url
    raise Exception("海棠酷我无URL")


def suyin_kuwo_get_url(song_info, quality):
    name = song_info.get("name", "")
    singer = song_info.get("singer", "")
    album = song_info.get("album") or song_info.get("albumName") or ""
    if not name:
        raise Exception("溯音酷我需要歌名")
    cached = get_cache("kw", name, singer, quality)
    if cached:
        return cached
    q = select_quality(quality, ["flac", "320k", "128k"])
    br = QUALITY_TO_KUWO_BR.get(q, 1)
    errors = []
    terms = kuwo_search_terms(name, singer, album)
    for term in terms:
        try:
            res = http_get(f"{SUYIN_KUWO_API}?msg={urllib.parse.quote(term)}&n=1&br={br}")
            if isinstance(res, dict) and res.get("code") == 1 and res.get("message"):
                title, res_singer, url = parse_kuwo_message(str(res["message"]))
                data = res.get("data")
                rid = str(data.get("rid", "") or "") if isinstance(data, dict) else ""
                if url or rid:
                    if not kuwo_version_ok(title, res_singer, requested_name=name, requested_singer=singer):
                        errors.append(f"版本不匹配: {title} — {res_singer}")
                        continue
                    # Prefer a freshly-signed stream via haitangw; oiapi's own
                    # embedded URLs are frequently cached and stale (HTTP 410).
                    if rid:
                        try:
                            stream = kuwo_haitangw_stream(rid, q)
                            set_cache("kw", name, singer, quality, stream)
                            return stream
                        except Exception as e:
                            errors.append(f"海棠: {e}")
                    if url and is_audio_stream(url):
                        set_cache("kw", name, singer, quality, url)
                        return url
                    errors.append(f"URL失效: {title}")
                    continue
            errors.append("无URL")
        except Exception as e:
            errors.append(str(e))
    raise Exception(f"溯音酷我无URL: {'; '.join(errors)}")


def suyin_migu_get_url(song_info):
    name = song_info.get("name", "")
    singer = song_info.get("singer", "")
    if not name:
        raise Exception("溯音咪咕需要歌名")
    cached = get_cache("mg", name, singer, "")
    if cached:
        return cached
    search_term = f"{name} {singer}" if singer else name
    res = http_get(f"{SUYIN_MIGU_API}?gm={urllib.parse.quote(search_term)}&n=1&num=1&type=json")
    if isinstance(res, dict) and res.get("code") == 200 and res.get("musicInfo"):
        url = res["musicInfo"]
        set_cache("mg", name, singer, "", url)
        return url
    raise Exception("溯音咪咕无URL")


def changqing_get_url(platform, song_info, quality):
    tpl = CHANGQING_TEMPLATES.get(platform)
    if not tpl:
        raise Exception("长青不支持该平台")
    sid = song_info.get("hash") or song_info.get("songmid") or song_info.get("id")
    if not sid:
        raise Exception("长青缺少songId")
    level = quality_to_netease(quality)
    return tpl.replace("{id}", urllib.parse.quote(str(sid))).replace("{level}", level)


def nianxin_get_url(platform, song_info, quality):
    tpl = NIANXIN_TEMPLATES.get(platform)
    if not tpl:
        raise Exception("念心不支持该平台")
    sid = song_info.get("hash") or song_info.get("songmid") or song_info.get("id")
    if not sid:
        raise Exception("念心缺少songId")
    level = quality_to_netease(quality)
    return tpl.replace("{id}", urllib.parse.quote(str(sid))).replace("{level}", level)


def get_url_with_fallback(platform, song_info, quality):
    if platform not in PLATFORM_QUALITIES:
        raise Exception("无效平台")
    q = select_quality(quality or "320k", PLATFORM_QUALITIES[platform])
    song_id = str(song_info.get("hash") or song_info.get("songmid") or song_info.get("id") or "").replace("MUSIC_", "")
    name = song_info.get("name", "")
    singer = song_info.get("singer", "")

    errors = []

    # Try platform-specific handlers in the order: wy -> qq(tx) -> kg -> kw
    platform_priority = ["wy", "tx", "kg", "kw"]

    def resolved_url(platform_key, song_info_src):
        if platform_key == "wy":
            try:
                return suyin_163_get_url(song_info_src)
            except Exception:
                sid = str(song_info_src.get("id") or "")
                if sid.isdigit():
                    # gdstudio natively resolves netease ids (non-VIP tracks)
                    return xinghai_main_get_url("wy", sid, q)
                raise
        if platform_key == "tx":
            return suyin_qq_get_url(song_info_src, q)
        if platform_key == "kg":
            return xinghai_main_get_url("kg", song_info_src.get("id"), q)
        if platform_key == "kw":
            return suyin_kuwo_get_url(song_info_src, q)
        raise Exception("不支持的平台")

    # Prefer the platform the search result came from if it's in the priority list
    ordered = platform_priority if platform not in platform_priority else [platform] + [p for p in platform_priority if p != platform]

    for plat in ordered:
        # For cross-platform fallback, pass name+singer so kw/wy/mg can search by name
        song_info_src = dict(song_info)
        if plat != platform and not plat == "kw":
            # only name-based resolution possible for wy/qq/kg from other platforms; use the id if numeric
            song_info_src = {"id": song_id, "hash": song_id, "songmid": song_id, "name": name, "singer": singer}
        try:
            url = resolved_url(plat, song_info_src)
            if url and isinstance(url, str) and url.startswith("http"):
                if is_audio_stream(url):
                    return url
                errors.append(f"{plat}: 非音频流")
            else:
                errors.append(f"{plat}: 空URL")
        except Exception as e:
            errors.append(f"{plat}: {e}")

    raise Exception(f"所有源均失败: {'; '.join(errors)}")


# --- Search ---

def suyin_kuwo_search(keyword):
    try:
        res = http_get(f"{SUYIN_KUWO_API}?msg={urllib.parse.quote(keyword)}&n=10")
        if isinstance(res, dict) and res.get("code") == 1 and res.get("data"):
            raw = res["data"]
            items = raw if isinstance(raw, list) else [raw]
            results = []
            for item in items:
                rid = str(item.get("rid", "") or "")
                rid = rid.replace("MUSIC_", "")
                if not rid:
                    continue
                name = item.get("name") or item.get("song") or "未知"
                if not is_original(name):
                    continue
                results.append({
                    "id": rid,
                    "name": name,
                    "singer": item.get("artist") or item.get("singer") or "未知",
                    "album": item.get("album") or "",
                    "duration": int(item.get("duration", 0) or 0) // 1000 if item.get("duration") else 0,
                    "platform": "酷我",
                })
            return results
        # Single result with message only (no data array)
        if isinstance(res, dict) and res.get("message"):
            m_name = re.search(r"歌名[：:](.+?)(?:\n|$)", str(res["message"]))
            m_singer = re.search(r"歌手[：:](.+?)(?:\n|$)", str(res["message"]))
            if m_name:
                data = res.get("data", {})
                rid = str(data.get("rid", "") or data.get("id", "") or "")
                rid = rid.replace("MUSIC_", "")
                if rid:
                    return [{
                        "id": rid,
                        "name": m_name.group(1).strip(),
                        "singer": m_singer.group(1).strip() if m_singer else "未知",
                        "album": data.get("album", "") if isinstance(data, dict) else "",
                        "duration": 0,
                        "platform": "kw",
                    }]
    except Exception:
        pass
    return []


def suyin_163_search(keyword):
    """Search NetEase via 汽水VIP search endpoint (free, no key needed)"""
    try:
        qishui_urls = [
            "https://api.vsaa.cn/api/music.qishui.vip",
            "http://api.vsaa.cn/api/music.qishui.vip",
        ]
        for base in qishui_urls:
            try:
                url = f"{base}?act=search&keywords={urllib.parse.quote(keyword)}&page=1&pagesize=10&type=music"
                res = http_get(url, timeout=10)
                if isinstance(res, dict):
                    lists = res.get("data", {}).get("lists", []) if isinstance(res.get("data"), dict) else []
                    if lists:
                        results = []
                        for item in lists:
                            results.append({
                                "id": str(item.get("id", "")),
                                "name": item.get("name") or "未知",
                                "singer": item.get("artists") or item.get("singer") or "未知",
                                "album": item.get("album") or "",
                                "duration": int(item.get("duration", 0) or 0) // 1000 if item.get("duration") else 0,
                                "platform": "qishui",
                            })
                        return results
            except Exception:
                continue
    except Exception:
        pass
    return []


BAD_KEYWORDS = re.compile(
    r"(live|现场|演唱会|巡回|巡演|音乐节|不插电|unplugged|livehouse|地表最强|concert)"
    r"|(翻唱|cover|翻奏|伴奏|翻唱版|翻唱版)"
    r"|(纯音乐|钢琴|吉他|小提琴|二胡|古筝|口琴|演奏|独奏|弹唱|乐器版|yanzou)"
    r"|(remix|remake|混音|mashup|串烧|medley|鬼畜|mix版|组曲)"
    r"|(\s\+\s)"
    r"|(铃声|彩铃|闹钟|手机铃)"
    r"|(dj|DJ|蹦迪|夜店|电音)"
    r"|(女声|男声|童声|深情版|伤感|治愈版|温柔版|说唱版|独白|纯享|女版|男版|女生版|男生版|御姐|氛围|BGM版|微醺|R&B版)"
    r"|(抖音|热曲|热歌|推荐|新歌速递|网友自制|自制|节目|综艺)"
    r"|(\d\.\dx|0\.\dx|(?<=\s)\d\.\d\s?x|加速|减速|变速|变调)"
    r"|(Instrumental|kara|卡拉|KTV|清唱|a cappella|Acoustic)"
    r"|(beat|Beat|盘|style|衍生|3d环绕|环绕)"
    r"|(demos?|未发行|demo|幕后|花絮|练习|排练|霸榜|飙高音)",
    re.IGNORECASE,
)

# Traditional -> Simplified Chinese mapping (common chars)
TRAD_TO_SIMP_TABLE = {
    '倫': '伦', '傑': '杰', '華': '华', '國': '国', '東': '东', '車': '车',
    '蘭': '兰', '書': '书', '風': '风', '雲': '云', '魚': '鱼', '馬': '马',
    '鳥': '鸟', '龍': '龙', '島': '岛', '區': '区', '園': '园', '備': '备',
    '內': '内', '齡': '龄', '層': '层', '強': '强', '衛': '卫', '環': '环',
    '僅': '仅', '樂': '乐', '機': '机', '積': '积', '減': '减', '據': '据',
    '獨': '独', '廣': '广', '優': '优', '響': '响', '頁': '页', '頂': '顶',
    '預': '预', '養': '养', '護': '护', '組': '组', '設': '设', '請': '请',
    '負': '负', '輸': '输', '額': '额', '質': '质', '際': '际', '動': '动',
    '徑': '径', '為': '为', '從': '从', '維': '维', '網': '网', '義': '义',
    '與': '与', '幣': '币', '認': '认', '鮮': '鲜', '補': '补', '製': '制',
    '閱': '阅', '錄': '录', '錯': '错', '鍾': '钟', '鏈': '链', '鎮': '镇',
    '鑄': '铸', '鍛': '锻', '鑰': '钥', '閣': '阁', '陸': '陆', '隨': '随',
    '雞': '鸡', '飯': '饭', '飲': '饮', '館': '馆', '餅': '饼', '香': '香',
    '個': '个', '節': '节', '術': '术', '觀': '观', '門': '门', '鐵': '铁',
    '構': '构', '確': '确', '準': '准', '雜': '杂', '統': '统', '穩': '稳',
    '達': '达', '選': '选', '連': '连', '遲': '迟', '適': '适', '銀': '银',
    '幣': '币', '認': '认', '鮮': '鲜', '補': '补', '製': '制', '閱': '阅',
    '錄': '录', '錯': '错', '鍾': '钟', '鏈': '链', '鎮': '镇', '鑄': '铸',
    '鍛': '锻', '鑰': '钥', '閣': '阁', '陸': '陆', '隨': '随', '雞': '鸡',
    # Extra common chars that IME might produce
    '儒': '伦', '偊': '亿', '僑': '侨', '儀': '仪', '償': '偿',
    '優': '优', '傳': '传', '傷': '伤', '價': '价', '偉': '伟',
    '側': '侧', '偵': '侦', '備': '备', '傳': '传', '債': '债',
    '傾': '倾', '僅': '仅', '僱': '雇', '像': '像', '僧': '僧',
    '僖': '僖', '儆': '儆', '僵': '僵', '價': '价', '儀': '仪',
    '億': '亿', '僥': '侥', '儘': '尽', '償': '偿', '儡': '儡',
}
TRAD_TO_SIMP = str.maketrans(TRAD_TO_SIMP_TABLE)

def to_simplified(text):
    """Convert traditional Chinese to simplified"""
    return text.translate(TRAD_TO_SIMP)

def is_original(title):
    """Check if a track title looks like an original studio recording"""
    return not BAD_KEYWORDS.search(title)


def qq_music_search(keyword):
    """Search QQ Music — returns original versions first"""
    try:
        url = f"https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w={urllib.parse.quote(keyword)}&p=1&n=15&format=json"
        res = http_get(url, timeout=8)
        if isinstance(res, dict):
            songs = res.get("data", {}).get("song", {}).get("list", [])
            results = []
            for s in songs:
                artists = ", ".join([a.get("name", "") for a in s.get("singer", [])])
                mid = s.get("songmid", "") or str(s.get("songid", ""))
                results.append({
                    "id": mid,
                    "name": s.get("songname") or "未知",
                    "singer": artists or "未知",
                    "album": s.get("albumname") or "",
                    "duration": s.get("interval", 0),
                    "platform": "QQ",
                })
            return results
    except Exception:
        pass
    return []


def xinghai_search(keyword):
    """Search via Xinghai API (NetEase source) — returns many results"""
    try:
        url = f"https://music-api.gdstudio.xyz/api.php?types=search&source=netease&name={urllib.parse.quote(keyword)}&br=320"
        res = http_get_retry(url, timeout=12)
        if isinstance(res, list):
            results = []
            for s in res:
                artist = s.get("artist", [])
                if isinstance(artist, list):
                    artist = ", ".join(artist)
                results.append({
                    "id": str(s.get("id", "")),
                    "name": s.get("name") or "未知",
                    "singer": artist or "未知",
                    "album": s.get("album") or "",
                    "duration": s.get("duration", 0) // 1000 if s.get("duration") else 0,
                    "platform": "网易云",
                })
            return results
    except Exception:
        pass
    return []


def xinghai_netease_playlist(playlist_id):
    """Fetch a NetEase playlist's track list via gdstudio (types=playlist)."""
    url = f"{XINGHAI_MAIN_API}&types=playlist&id={urllib.parse.quote(str(playlist_id))}"
    res = http_get(url, timeout=15)
    playlist = res.get("playlist") if isinstance(res, dict) else None
    tracks = playlist.get("tracks") if isinstance(playlist, dict) else None
    if not tracks:
        raise Exception("无法获取网易云歌单")
    items = []
    for t in tracks:
        tid = t.get("id")
        if not tid:
            continue
        artists = [a.get("name", "") for a in t.get("ar", []) if isinstance(a, dict) and a.get("name")]
        items.append({
            "id": str(tid),
            "name": t.get("name") or "未知",
            "singer": "/".join(artists) or "未知",
            "album": (t.get("al") or {}).get("name") or "",
            "duration": int(t.get("dt") or 0) // 1000,
        })
    return {
        "name": playlist.get("name") or "",
        "count": playlist.get("trackCount") or len(items),
        "items": items,
    }



COOKIE_JAR = "/tmp/tvb-cookies.txt"


def curl_get(url, timeout=12, headers=None, with_url=False):
    """Fetch a URL with curl (Python's TLS gets JA3-rejected by TVB's edge)."""
    # A cookie jar is required: the master 302-redirects to a per-session URL
    # and the audio playlist is only served when the session cookies are sent.
    cmd = ["curl", "-sSL", "--max-time", str(timeout), "-A", TVB_UA,
           "-c", COOKIE_JAR, "-b", COOKIE_JAR]
    for h in headers or []:
        cmd += ["-H", h]
    cmd.append(url)
    if with_url:
        cmd += ["-w", "\n__URL__%{url_effective}"]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 5)
    if out.returncode != 0:
        raise RuntimeError(f"curl failed ({out.returncode}): {out.stderr.strip()[:120]}")
    body = out.stdout
    eff = url
    if with_url:
        body, sep, eff = body.rpartition("\n__URL__")
        if not sep:
            body, eff = out.stdout, url
    # An empty body is fine: the caller falls back to "program".
    return (body, eff) if with_url else body


def http_get_retry(url, timeout=12, attempts=3, backoff=2.0):
    """GET with retries — gdstudio/xinghai intermittently answers 503."""
    last = None
    for i in range(attempts):
        try:
            return http_get(url, timeout=timeout)
        except Exception as e:
            last = e
            if i < attempts - 1:
                time.sleep(backoff)
    raise last

def search_all(keyword):
    # Convert traditional to simplified
    keyword = to_simplified(keyword)

    # Search QQ Music + KuWo + NetEase in parallel
    qq_results = []
    kuwo_results = []
    netease_results = []

    def search_qq():
        nonlocal qq_results
        qq_results = qq_music_search(keyword)

    def search_kuwo():
        nonlocal kuwo_results
        kuwo_results = suyin_kuwo_search(keyword)

    def search_netease():
        nonlocal netease_results
        netease_results = xinghai_search(keyword)

    t1 = threading.Thread(target=search_qq)
    t2 = threading.Thread(target=search_kuwo)
    t3 = threading.Thread(target=search_netease)
    t1.start()
    t2.start()
    t3.start()
    t1.join(timeout=8)
    t2.join(timeout=8)
    t3.join(timeout=8)

    # Merge all results
    all_results = qq_results + netease_results + kuwo_results

    # Deduplicate by normalized song name only, preferring the top-ranked
    # (usually the platform's original/album version) and rejecting covers.
    seen = set()
    seen_names = set()
    originals = []
    covers = []
    for track in all_results:
        name = track.get("name", "")
        nkey = normalize_keyword(name)
        akey = normalize_keyword(track.get("singer") or "")
        if not nkey:
            continue
        is_latin = not re.search(r"[\u4e00-\u9fa5]", nkey)
        if is_latin:
            key = f"{nkey}|{akey}"
        else:
            key = nkey
        # span rule: reject fan uploads / mashups whose name is a strict superset
        # of an already-accepted original name (e.g. "我怀念的 孙燕姿").
        is_span = False
        for seen_key in seen_names:
            if seen_key and nkey != seen_key and seen_key in nkey:
                is_span = True
                break
        if is_span:
            covers.append(track)
            continue
        if key in seen:
            continue
        seen.add(key)
        seen_names.add(nkey)
        if is_original(name):
            originals.append(track)
        else:
            covers.append(track)

    # Return originals only by default; fall back to covers only if nothing original matched.
    results = originals if originals else covers
    return results[:15]


# --- TVB live channels (AES-128 HLS) -> continuous MP3 for Lavalink ---
# Lavaplayer 2.2.6 has no AES-128 support, so the encrypted TVB audio rendition
# (3/a128000/index_admarker.m3u8) ends instantly when handed to Lavalink.
# ffmpeg does understand the AES key, so we demux/transcode here and serve a
# plain, endless audio/mpeg stream that Lavalink treats like any radio feed.
TVB_API = "https://news.tvb.com/app/public/live/stream/{ch}"
TVB_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
_tvb_cache = {}
_tvb_lock = threading.Lock()


def tvb_audio_url(ch, force=False):
    """Resolve the audio-only HLS playlist for a TVB channel (C=83台, F=財經)."""
    with _tvb_lock:
        hit = _tvb_cache.get(ch)
        if hit and not force and time.time() - hit[1] < 600:
            return hit[0]

    body = json.dumps({}).encode()
    req = urllib.request.Request(
        TVB_API.format(ch=ch),
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": TVB_UA},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15, context=ssl_ctx) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    stream_url = (data.get("data") or {}).get("stream_url")
    if not stream_url:
        raise RuntimeError("TVB: no stream_url")

    # Do NOT follow the CDN redirect here: that extra TLS hop from Python is the
    # flaky part (intermittent SSLV3_ALERT_HANDSHAKE_FAILURE). ffmpeg follows the
    # redirect itself and `-map 0:a:0` selects the audio rendition, which is both
    # more reliable and one round-trip cheaper.
    with _tvb_lock:
        _tvb_cache[ch] = (stream_url, time.time())
    return stream_url


# --- Relay stats (surfaced via /health) ---
_STARTED_AT = time.time()
RELAY_STATS_LOCK = threading.Lock()
RELAY_STATS: dict = {}


def _new_route_stats():
    return {
        "opens": 0,
        "started": 0,
        "closes": 0,
        "bytes_served": 0,
        "last_ok": None,
        "last_error": None,
        "last_error_at": None,
        "mode": "program",
        "track": None,
        "switched_at": None,
    }


def relay_stat(route, opens=0, started=0, closes=0, bytes_served=0, error=None,
               mode=None, track=None, ad_end=None, buffer_seconds=None):
    now = time.time()
    with RELAY_STATS_LOCK:
        st = RELAY_STATS.setdefault(route, _new_route_stats())
        if opens:
            st["opens"] += opens
        if started:
            st["started"] += started
            st["last_ok"] = now
        if closes:
            st["closes"] += closes
        if bytes_served:
            st["bytes_served"] += bytes_served
            st["last_ok"] = now
        if error is not None:
            st["last_error"] = str(error)[:300]
            st["last_error_at"] = now
        if mode is not None and st.get("mode") != mode:
            st["mode"] = mode
            st["switched_at"] = now
        if track is not None:
            st["track"] = track
        if ad_end is not None:
            st["ad_end"] = ad_end
        if buffer_seconds is not None:
            st["buffer_seconds"] = buffer_seconds


# --- HTTP Handler ---


# ---------------------------------------------------------------------------
# TVB SCTE-35 ad-break detection + local music filler (AD_MUSIC_DIR)
# ---------------------------------------------------------------------------
AD_MUSIC_DIR = os.environ.get("AD_MUSIC_DIR", "/app/ad-music")
_TVB_PLAYLIST_CACHE = {}   # channel -> (audio_url, at)


def load_ad_files():
    try:
        return [
            os.path.join(AD_MUSIC_DIR, f)
            for f in sorted(os.listdir(AD_MUSIC_DIR))
            if f.lower().endswith((".mp3", ".flac", ".m4a", ".ogg", ".aac", ".wav"))
        ]
    except Exception:
        return []


AD_PLAYLIST_URL = os.environ.get("AD_PLAYLIST", "").strip()
# duck = keep streaming the programme (the bot lowers its volume during ads);
# replace = cut the source to the ad playlist (old behaviour).
AD_BEHAVIOR = os.environ.get("AD_BEHAVIOR", "duck").strip().lower()
AD_PLAYLIST_FILE = os.environ.get("AD_PLAYLIST_FILE", "/app/ad-playlist.json")
AD_STATE_FILE = os.environ.get("AD_STATE_FILE", "/app/ad-state.json")


def ad_enabled():
    """False = let the TVB ads play as-is (no replacement)."""
    try:
        with open(AD_STATE_FILE, encoding="utf-8") as fh:
            return bool(json.load(fh).get("enabled", True))
    except Exception:
        return True


def ad_duck_ratio():
    """Volume during ad breaks as a fraction of the normal volume (0.05-0.95)."""
    try:
        with open(AD_STATE_FILE, encoding="utf-8") as fh:
            return max(0.05, min(0.95, float(json.load(fh).get("duck_ratio", 0.25))))
    except Exception:
        return 0.25


def set_ad_duck_ratio(ratio):
    try:
        with open(AD_STATE_FILE, encoding="utf-8") as fh:
            state = json.load(fh)
    except Exception:
        state = {"enabled": True}
    state["duck_ratio"] = max(0.05, min(0.95, float(ratio)))
    try:
        with open(AD_STATE_FILE, "w", encoding="utf-8") as fh:
            json.dump(state, fh)
    except Exception as e:
        print(f"[relay] ad duck ratio save failed: {e}", flush=True)


def set_ad_enabled(enabled):
    try:
        with open(AD_STATE_FILE, "w", encoding="utf-8") as fh:
            json.dump({"enabled": bool(enabled)}, fh)
    except Exception as e:
        print(f"[relay] ad state save failed: {e}", flush=True)



def load_custom_playlist():
    """[{url, title}] added from Discord (r!fm ads add ...)."""
    try:
        with open(AD_PLAYLIST_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, list):
            return [i for i in data if isinstance(i, dict) and i.get("url")]
    except Exception:
        pass
    return []


def save_custom_playlist(items):
    try:
        with open(AD_PLAYLIST_FILE, "w", encoding="utf-8") as fh:
            json.dump(items, fh, ensure_ascii=False, indent=2)
    except Exception as e:
        print(f"[relay] ad playlist save failed: {e}", flush=True)

YTDLP_PROXY = os.environ.get("YTDLP_PROXY", "http://ytdlp-proxy:4567")
_AD_SOURCES_CACHE = {"at": 0.0, "items": []}


def ad_sources():
    """Sources for ad breaks: an online playlist if AD_PLAYLIST is set, else the
    local folder. Each entry is {"src": <file or stream URL>, "title": <label>}."""
    if not ad_enabled():
        return []

    custom = load_custom_playlist()
    if custom:
        # Custom playlist first, then the local folder: a track that can't be
        # resolved (age-restricted / removed video) must not silence the break.
        return [
            {
                "src": f"{YTDLP_PROXY}/stream?url={urllib.parse.quote(i['url'], safe='')}",
                "title": i.get("title") or i["url"],
            }
            for i in custom
        ] + [
            {"src": p, "title": os.path.basename(p)}
            for p in load_ad_files()
        ]

    if not AD_PLAYLIST_URL:
        return [
            {"src": p, "title": os.path.basename(p)}
            for p in load_ad_files()
        ]

    now = time.time()
    if _AD_SOURCES_CACHE["items"] and now - _AD_SOURCES_CACHE["at"] < 600:
        return _AD_SOURCES_CACHE["items"]

    items = []
    for raw in re.split(r"[,\s]+", AD_PLAYLIST_URL):
        if not raw:
            continue
        try:
            if "list=" in raw or "/playlist" in raw:
                q = urllib.parse.quote(raw, safe="")
                data = json.loads(
                    curl_get(f"{YTDLP_PROXY}/playlist?url={q}&limit=50", timeout=30)
                )
                for it in data.get("items", []):
                    page = it.get("pageUrl") or it.get("url")
                    if not page:
                        continue
                    stream = f"{YTDLP_PROXY}/stream?url={urllib.parse.quote(page, safe='')}"
                    items.append({"src": stream, "title": it.get("title") or page})
            else:
                stream = f"{YTDLP_PROXY}/stream?url={urllib.parse.quote(raw, safe='')}"
                items.append({"src": stream, "title": raw})
        except Exception as e:
            print(f"[relay] ad playlist: {raw[:70]}: {e}", flush=True)

    if items:
        _AD_SOURCES_CACHE.update({"at": now, "items": items})
        return items

    # Online playlist unavailable -> keep the radio alive with the local folder.
    print("[relay] ad playlist unavailable, falling back to local ad-music", flush=True)
    return [{"src": p, "title": os.path.basename(p)} for p in load_ad_files()]


def tvb_audio_playlist_url(channel):
    """Resolve the audio rendition playlist URL (cached 10 min per channel)."""
    hit = _TVB_PLAYLIST_CACHE.get(channel)
    if hit and time.time() - hit[1] < 600:
        return hit[0]
    su = tvb_audio_url(channel, force=True)
    master, eff = curl_get(su, timeout=10, with_url=True)
    match = re.search(r'EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"', master)
    # Resolve against the redirect target: TVB 302s to a per-session URL and
    # the audio playlist only exists under that session path.
    audio_url = urllib.parse.urljoin(eff, match.group(1)) if match else eff
    _TVB_PLAYLIST_CACHE[channel] = (audio_url, time.time())
    return audio_url


def tvb_ad_window(channel):
    """Return ("ad"|"program", end_epoch|None) from the SCTE-35 DATERANGE cues.

    The IN cue (actual length) is only published after the break ends, so for a
    running break we fall back to the median length of the recent completed
    breaks. That predicts the real end instead of ~18 s late.
    """
    audio_url = tvb_audio_playlist_url(channel)
    playlist = curl_get(audio_url, timeout=10)

    now = time.time()
    starts = {}
    in_dur = {}
    planned = {}
    for line in playlist.splitlines():
        if not line.startswith("#EXT-X-DATERANGE"):
            continue
        rid = re.search(r'ID="([^"]+)"', line)
        sdate = re.search(r'START-DATE="([^"]+)"', line)
        dur = re.search(r"(?:^|[ ,])DURATION=([0-9.]+)", line)
        plan = re.search(r"PLANNED-DURATION=([0-9.]+)", line)
        if not rid or not sdate:
            continue
        try:
            start = datetime.datetime.fromisoformat(
                sdate.group(1).replace("Z", "+00:00")
            ).timestamp()
        except Exception:
            continue
        if "SCTE35-OUT" in line:
            starts[rid.group(1)] = start
            if plan:
                planned[rid.group(1)] = float(plan.group(1))
        if "SCTE35-IN" in line and dur:
            in_dur[rid.group(1)] = float(dur.group(1))

    completed = sorted(in_dur[k] for k in starts if k in in_dur)
    typical = completed[len(completed) // 2] if completed else 176.0

    end_epoch = None
    for rid, start in starts.items():
        length = in_dur.get(rid)
        if length is None:
            # PLANNED-DURATION is a placeholder (540 s); the median is right.
            length = min(planned.get(rid, typical), typical)
        if start - 2 <= now < start + length + 0.5:
            end_epoch = start + length
            return "ad", end_epoch
    return "program", end_epoch


def tvb_ad_state(channel):
    return tvb_ad_window(channel)[0]


class LXHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.end_headers()
        self.wfile.write(body)

    def _relay_mp3(self, get_url, route="unknown", channel=None):
        """Serve a continuous MP3 restream of any HLS/ICY URL.

        Headers are only sent once the smoothing buffer has audio, so a dead
        upstream yields a 503 instead of "200 OK with silence".

        The pump is *smoothed*: a reader thread drains the source (which bursts
        in 8s HLS segments and stalls ~8s at the live edge) into a buffer, and
        the connection thread writes it out at a steady 128 kbps — Lavalink
        never sees the holes.
        """
        flag = {"stop": False, "force_next": False, "mode": "program", "ad_index": 0}
        self._relay_route = route
        relay_stat(route, opens=1)

        # Don't resolve the online playlist on the connection path (it takes a
        # few seconds) — pre-warm it in the background and let the watcher use
        # whatever is cached when the first break hits.
        ads_on = (
            bool(channel)
            and ad_enabled()
            and (bool(AD_PLAYLIST_URL) or bool(load_ad_files()))
        )
        if ads_on:
            threading.Thread(target=ad_sources, daemon=True).start()

        if ads_on:
            def _ad_watch():
                last = None
                while not flag["stop"]:
                    try:
                        if not ad_enabled():
                            if flag["mode"] != "program":
                                print(f"[relay] {route}: ad replacement disabled — back to program", flush=True)
                                flag["mode"] = "program"
                            for _ in range(2):
                                if flag["stop"]:
                                    return
                                time.sleep(0.5)
                            continue
                        stt, end_ts = tvb_ad_window(channel)
                        if stt and stt != last:
                            print(f"[relay] {route}: SCTE-35 now {stt}", flush=True)
                            flag["mode"] = stt
                            last = stt
                        relay_stat(route, mode=stt, ad_end=end_ts)
                    except Exception as e:
                        print(f"[relay] {route}: ad watcher: {e}", flush=True)
                    # Poll fast: the ad window is only ~60-120 s and the HLS
                    # playlist updates every ~6 s, so a slow poll leaves the
                    # head/tail of the break uncovered.
                    if flag["stop"]:
                        return
                    time.sleep(1.5)
            threading.Thread(target=_ad_watch, daemon=True).start()
            print(f"[relay] {route}: ad replacement active", flush=True)

        # Deliver at 2x realtime. Lavaplayer buffers (bufferDurationMs) and applies
        # TCP backpressure; feeding it exactly 1x starves the decoder every few
        # frames, which makes Koe emit silence frames + speaking 0/1 toggles and
        # Discord rate-limits the voice gateway (4021).
        # Deliver unpaced: the pre-buffer + 4-segment lookback give the relay a
        # ~30 s reservoir, and Lavaplayer only fills its 10 s frame buffer when
        # we hand it audio faster than realtime. Pacing at 1x left Lavaplayer
        # with jitter-headroom only -> start-of-stream stutter. TCP backpressure
        # paces us once the downstream buffers are full.
        RATE = 4_000_000        # effectively unpaced (bytes/s cap)
                                # and TCP backpressure paces us. Any sleep-based pacing
                                # leaves only ~0.1 s queued, the decoder starves ~1x/s and
                                # Koe re-announces speaking, which rate-limits the gateway.
        BURST_MAX = 32768       # max token bucket (2 s of catch-up)
        CHUNK = 4096
        # ~32 s of audio (512 KB @ 128 kbps). TVB's HLS only produces a segment
        # every ~8 s, so anything under ~16 s runs dry between segments and the
        # decoder starves (start-of-stream stutter). The bot reads this value
        # back as buffer_seconds to time the ad-break volume ducking.
        BUF_MAX = 512 * 1024

        buf = collections.deque()
        buf_len = [0]
        lock = threading.Lock()
        proc_holder = [None]

        def spawn_program_source():
            """Spawn ffmpeg on the source for the current mode (program or ad)."""
            if flag["mode"] == "ad":
                ads = ad_sources()
                if ads:
                    entry = ads[flag.get("ad_index", 0) % len(ads)]
                    src = entry["src"]
                    flag["ad_track"] = entry["title"]
                    flag["ad_index"] = flag.get("ad_index", 0) + 1
                    hls = []
                    force = False
                else:
                    flag["mode"] = "program"
            if flag["mode"] == "program":
                force = flag.get("force_next", False)
                flag["force_next"] = False
                src = get_url(force=force)
                hls = ["-live_start_index", "-4"] if ".m3u8" in src else []
            if flag["mode"] == "ad":
                # Local file: the HTTP-only options (-reconnect, -rw_timeout,
                # -protocol_whitelist) make ffmpeg refuse to open it.
                inp = ["-i", src]
            else:
                inp = [
                    "-user_agent", TVB_UA, *hls,
                    "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
                    "-rw_timeout", "15000000",
                    "-protocol_whitelist", "http,https,tcp,tls,crypto,file",
                    "-i", src,
                ]
            cmd = [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                *inp, "-map", "0:a:0", "-vn", "-ac", "2", "-ar", "44100",
                "-b:a", "128k", "-f", "mp3", "pipe:1",
            ]
            try:
                proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
            except Exception as e:
                raise RuntimeError(f"ffmpeg spawn failed: {e}") from e
            proc_holder[0] = proc
            return proc

        def reader():
            """Drain the current source into the buffer; re-resolve on death."""
            fails = 0
            while not flag["stop"]:
                try:
                    proc = spawn_program_source()
                except Exception as e:
                    print(f"[relay] {route}: source spawn failed: {e}", flush=True)
                    relay_stat(route, error=f"source spawn failed: {e}")
                    fails += 1
                    flag["force_next"] = True
                    time.sleep(2 if fails < 5 else 10)
                    continue
                mode_seen = flag["mode"]
                while not flag["stop"]:
                    if flag["mode"] != mode_seen and AD_BEHAVIOR == "replace":
                        break
                    if buf_len[0] > BUF_MAX:
                        time.sleep(0.2)
                        continue
                    try:
                        chunk = proc.stdout.read(CHUNK)
                    except Exception:
                        break
                    if not chunk:
                        break
                    with lock:
                        buf.append(chunk)
                        buf_len[0] += len(chunk)
                    fails = 0
                try:
                    proc.stdout.close()
                except Exception:
                    pass
                if proc.poll() is None:
                    proc.kill()
                if flag["mode"] != mode_seen:
                    # Drop everything already buffered for the old mode: the
                    # 2 MB buffer would otherwise play the ads (or the music)
                    # for another two minutes after the switch.
                    with lock:
                        buf.clear()
                        buf_len[0] = 0
                    mode_seen = flag["mode"]
                    fails = 0
                    relay_stat(
                        route,
                        mode=mode_seen,
                        track=flag.get("ad_track") if mode_seen == "ad" else None,
                    )
                    print(f"[relay] {route}: switched to {mode_seen} (buffer cleared)", flush=True)
                    continue
                if flag["mode"] == "ad":
                    # A finished ad track is expected: rotate to the next one
                    # immediately (the old 1 s sleep left a silent hole in the
                    # middle of the ad break).
                    continue
                fails += 1
                if fails >= 2:
                    flag["force_next"] = True
                time.sleep(1)

        reader_thread = threading.Thread(target=reader, daemon=True)
        reader_thread.start()

        # Pre-buffer ~10 s before responding: Lavaplayer starts playing as soon
        # as frames arrive, so a slow first segment burst used to stutter.
        PREBUFFER_BYTES = 160 * 1024
        pre_deadline = time.time() + 12
        while not flag["stop"] and buf_len[0] < PREBUFFER_BYTES and time.time() < pre_deadline:
            time.sleep(0.15)

        # --- paced writer: steady 128 kbps out of the smoothing buffer --------
        started = False
        last_buf_pub = 0.0
        last_ts = time.time()
        bucket = 0.0
        quiet_since = time.time()

        try:
            while not flag["stop"]:
                with lock:
                    chunk = bytes(buf.popleft()) if buf else b""
                    buf_len[0] -= len(chunk)
                if not chunk:
                    if started and time.time() - quiet_since > 30:
                        print(f"[relay] {route}: no audio for 30s — closing", flush=True)
                        relay_stat(route, closes=1, error="no audio for 30s")
                        return
                    time.sleep(0.25)
                    if not started and time.time() - quiet_since > 30:
                        return self._relay_unavailable("upstream produced no audio")
                    continue
                quiet_since = time.time()

                now = time.time()
                bucket = min(bucket + (now - last_ts) * RATE, BURST_MAX)
                if bucket < len(chunk):
                    # Sleep only the deficit, then re-anchor the clock at the
                    # moment we actually resume: otherwise the slept interval is
                    # credited as new tokens on the next pass and the relay ends
                    # up pumping ~2x realtime.
                    time.sleep((len(chunk) - bucket) / RATE)
                    bucket = 0.0
                    last_ts = time.time()
                else:
                    bucket -= len(chunk)
                    last_ts = now

                if not started:
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/mpeg")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    started = True
                    relay_stat(route, started=1)

                relay_stat(route, bytes_served=len(chunk))
                # Publish the queue depth in *audio* seconds (128 kbps): the bot
                # uses it to time the volume restore to the listener's timeline.
                if time.time() - last_buf_pub > 1:
                    last_buf_pub = time.time()
                    relay_stat(route, buffer_seconds=round(buf_len[0] / 16000, 1))
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            relay_stat(route, closes=1)
            return
        finally:
            flag["stop"] = True
            proc = proc_holder[0]
            if proc and proc.poll() is None:
                proc.kill()
            if not started:
                return self._relay_unavailable("upstream produced no audio")

    def _relay_unavailable(self, reason):
        """Fail loudly instead of hanging the client on a silent stream."""
        print(f"[relay] unavailable: {reason}", flush=True)
        relay_stat(getattr(self, "_relay_route", "unknown"), closes=1, error=reason)
        try:
            self._json({"error": reason}, 503)
        except Exception:
            pass

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/ad-playlist":
            return self._json({"error": "unknown endpoint"}, 404)
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length) or b"{}")
        except Exception as e:
            return self._json({"error": f"bad json: {e}"}, 400)

        items = load_custom_playlist()
        op = (body.get("op") or "").lower()
        if op == "add":
            url = (body.get("url") or "").strip()
            if not url:
                return self._json({"error": "missing url"}, 400)
            title = (body.get("title") or url).strip()
            if any(i["url"] == url for i in items):
                return self._json({"source": "custom", "items": items, "duplicate": True})
            items.append({"url": url, "title": title})
        elif op == "remove":
            try:
                idx = int(body.get("index"))
            except Exception:
                return self._json({"error": "missing index"}, 400)
            if idx < 1 or idx > len(items):
                return self._json({"error": "index out of range"}, 400)
            items.pop(idx - 1)
        elif op == "duckratio":
            try:
                ratio = float(body.get("ratio"))
            except Exception:
                return self._json({"error": "missing ratio"}, 400)
            set_ad_duck_ratio(ratio)
            print(f"[relay] ad duck ratio -> {round(ratio * 100)}%", flush=True)
            return self._json(
                {
                    "source": "custom" if items else "folder",
                    "enabled": ad_enabled(),
                    "duck_ratio": ad_duck_ratio(),
                    "items": items,
                }
            )
        elif op in ("enable", "disable"):
            set_ad_enabled(op == "enable")
            print(f"[relay] ad replacement {op}d", flush=True)
            return self._json(
                {"source": "custom" if items else "folder", "enabled": ad_enabled(), "items": items}
            )
        elif op == "clear":
            items = []
        else:
            return self._json({"error": "unknown op"}, 400)

        save_custom_playlist(items)
        print(f"[relay] ad playlist {op}: {len(items)} item(s)", flush=True)
        return self._json({"source": "custom", "items": items})

    def do_GET(self):
        # Handle raw UTF-8 in path by encoding it
        try:
            path = self.path.encode("ascii").decode("ascii")
        except UnicodeEncodeError:
            path = urllib.parse.quote(self.path, safe=":/?=&%#")
        parsed = urllib.parse.urlparse(path)
        params = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/ad-playlist":
            items = load_custom_playlist()
            return self._json({
                "source": "custom" if items else ("env" if AD_PLAYLIST_URL else "folder"),
                "enabled": ad_enabled(),
                "duck_ratio": ad_duck_ratio(),
                "items": items,
            })

        if parsed.path == "/health":
            with RELAY_STATS_LOCK:
                stations = {k: dict(v) for k, v in RELAY_STATS.items()}
            return self._json({
                "status": "ok",
                "uptime_seconds": round(time.time() - _STARTED_AT),
                "duck_ratio": ad_duck_ratio(),
                "stations": stations,
            })

        if parsed.path == "/tvb/stream":
            ch = (params.get("ch", ["C"])[0] or "C").upper()
            if ch not in ("C", "F"):
                return self._json({"error": "ch must be C or F"}, 400)
            return self._relay_mp3(lambda force: tvb_audio_url(ch, force=force), route=f"tvb:{ch}", channel=ch)

        if parsed.path == "/radio/stream":
            raw = params.get("u", [""])[0]
            if not raw:
                return self._json({"error": "missing u"}, 400)
            try:
                src = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-8")
            except Exception:
                return self._json({"error": "bad base64"}, 400)
            if not src.startswith(("http://", "https://")):
                return self._json({"error": "u must be an http(s) URL"}, 400)
            return self._relay_mp3(
                lambda _force: src,
                route="radio:" + (urllib.parse.urlparse(src).netloc or "unknown"),
            )

        if parsed.path == "/tvb/url":
            ch = (params.get("ch", ["C"])[0] or "C").upper()
            try:
                return self._json({"url": tvb_audio_url(ch)})
            except Exception as e:
                return self._json({"error": str(e)}, 502)

        if parsed.path == "/search":
            q = params.get("q", [""])[0]
            if not q:
                return self._json({"error": "missing q"}, 400)
            tracks = search_all(q)
            return self._json({"tracks": tracks})

        if parsed.path == "/wy/playlist":
            pid = params.get("id", [""])[0]
            if not pid:
                return self._json({"error": "missing id"}, 400)
            try:
                return self._json(xinghai_netease_playlist(pid))
            except Exception as e:
                return self._json({"error": str(e)}, 404)

        if parsed.path == "/url":
            source = params.get("source", ["kw"])[0]
            song_id = params.get("id", [""])[0]
            quality = params.get("quality", ["320k"])[0]
            name = params.get("name", [""])[0]
            singer = params.get("singer", [""])[0]

            if not song_id and not name:
                return self._json({"error": "missing id or name"}, 400)

            song_info = {"id": song_id, "hash": song_id, "songmid": song_id, "name": name, "singer": singer}

            try:
                url = get_url_with_fallback(source, song_info, quality)
                return self._json({"url": url, "source": source})
            except Exception as e:
                # get_url_with_fallback already tries every resolver internally
                # (wy -> tx -> kg -> kw); re-running it per platform just
                # multiplies latency into minute-long hangs.
                return self._json({"error": str(e)}, 404)

        self._json({"error": "not found"}, 404)


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), LXHandler)
    print(f"LX Proxy listening on port {PORT}")
    server.serve_forever()
