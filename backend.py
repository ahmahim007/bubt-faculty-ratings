"""
Shared production core for BUBT Faculty — works locally, on Render, and on Vercel Serverless.
Zero external dependencies (Python standard library only).
"""

import concurrent.futures
import hashlib
import html as htmllib
import json
import os
import random
import re
import secrets
import smtplib
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from email.message import EmailMessage

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
IS_VERCEL = bool(os.environ.get("VERCEL"))
DATA_DIR = "/tmp/bubt_faculty_data" if IS_VERCEL else ROOT_DIR
os.makedirs(DATA_DIR, exist_ok=True)

BUNDLED_CACHE_FILE = os.path.join(ROOT_DIR, "synced_faculty.json")
CACHE_FILE = os.path.join(DATA_DIR, "synced_faculty.json")
RATINGS_FILE = os.path.join(DATA_DIR, "ratings_store.json")
AUTH_FILE = os.path.join(DATA_DIR, "auth_store.json")
OTP_FILE = os.path.join(DATA_DIR, "otp_store.json")

AUTO_SYNC_INTERVAL_SECONDS = int(os.environ.get("AUTO_SYNC_INTERVAL", str(6 * 3600)))

BUBT_DEFAULT_DEPT_SLUGS = [
    "department-of-computer-science-engineering",
    "department-of-electrical-electronic-engineering",
    "department-of-textile-engineering",
    "department-of-civil-engineering",
    "department-of-data-science-engineering",
    "department-of-management",
    "department-of-accounting",
    "department-of-finance",
    "department-of-marketing",
    "department-of-english",
    "department-of-economics",
    "department-of-law-justice",
    "department-of-mathematics-statistics",
    "bubt-research-graduate-school",
    "office-of-the-director-mba-emba-programs",
]

DEPT_SHORT_NAMES = {
    "department-of-computer-science-engineering": "CSE",
    "department-of-electrical-electronic-engineering": "EEE",
    "department-of-textile-engineering": "Textile Eng.",
    "department-of-civil-engineering": "Civil Eng.",
    "department-of-data-science-engineering": "Data Science",
    "department-of-management": "Management",
    "department-of-accounting": "Accounting",
    "department-of-finance": "Finance",
    "department-of-marketing": "Marketing",
    "department-of-english": "English",
    "department-of-economics": "Economics",
    "department-of-law-justice": "Law & Justice",
    "department-of-mathematics-statistics": "Math & Stat",
    "bubt-research-graduate-school": "Graduate School",
    "office-of-the-director-mba-emba-programs": "MBA / EMBA",
}

STATE_LOCK = threading.Lock()
SYNC_IN_PROGRESS = False


# ---------------------------------------------------------------------------
# Storage layer: Upstash Redis REST API (optional, free) OR local JSON files
# ---------------------------------------------------------------------------
def _upstash_enabled() -> bool:
    return bool(os.environ.get("UPSTASH_REDIS_REST_URL") and os.environ.get("UPSTASH_REDIS_REST_TOKEN"))


def _upstash_cmd(args):
    base = os.environ["UPSTASH_REDIS_REST_URL"].rstrip("/")
    token = os.environ["UPSTASH_REDIS_REST_TOKEN"]
    req = urllib.request.Request(
        base,
        data=json.dumps(args).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        return json.loads(resp.read().decode("utf-8")).get("result")


def store_get(key: str, file_path: str, default):
    if _upstash_enabled():
        try:
            raw = _upstash_cmd(["GET", f"bubt:{key}"])
            if raw:
                return json.loads(raw)
        except Exception as exc:
            print(f"[Storage] Upstash GET failed for {key}: {exc}", file=sys.stderr, flush=True)
    if os.path.exists(file_path):
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return default


def store_set(key: str, file_path: str, data):
    if _upstash_enabled():
        try:
            _upstash_cmd(["SET", f"bubt:{key}", json.dumps(data, ensure_ascii=False)])
        except Exception as exc:
            print(f"[Storage] Upstash SET failed for {key}: {exc}", file=sys.stderr, flush=True)
    try:
        tmp = file_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, file_path)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Email OTP delivery: Resend API OR Free SMTP (Brevo / Gmail) OR Local Dev
# ---------------------------------------------------------------------------
def is_valid_bubt_email(email: str) -> bool:
    e = email.strip().lower()
    return bool(re.match(r"^[a-z0-9._%+-]+@([a-z0-9-]+\.)*bubt\.edu\.bd$", e))


def is_email_delivery_configured() -> bool:
    return bool(
        os.environ.get("RESEND_API_KEY")
        or (os.environ.get("SMTP_HOST") and os.environ.get("SMTP_USER") and os.environ.get("SMTP_PASS"))
    )


def send_otp_email(to_email: str, code: str) -> str:
    """Sends 6-digit OTP via Resend API or SMTP. Returns delivery mode ('resend'|'smtp'|'dev')."""
    subject = f"{code} — Your BUBT Faculty Verification Code"
    body_text = (
        f"Your 6-digit verification code for BUBT Faculty Ratings is: {code}\n\n"
        "This code expires in 10 minutes.\n"
        "Your email is only hashed to prevent duplicate ratings and is never shown publicly."
    )

    resend_key = os.environ.get("RESEND_API_KEY", "").strip()
    if resend_key:
        from_addr = os.environ.get("EMAIL_FROM", "BUBT Faculty <onboarding@resend.dev>").strip()
        payload = {
            "from": from_addr,
            "to": [to_email],
            "subject": subject,
            "text": body_text,
        }
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {resend_key}",
                "Content-Type": "application/json",
                "User-Agent": "bubt-faculty/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=12) as resp:
            if resp.status >= 400:
                raise RuntimeError("Resend API rejected email")
        return "resend"

    smtp_host = os.environ.get("SMTP_HOST", "").strip()
    smtp_user = os.environ.get("SMTP_USER", "").strip()
    smtp_pass = os.environ.get("SMTP_PASS", "").strip()
    if smtp_host and smtp_user and smtp_pass:
        smtp_port = int(os.environ.get("SMTP_PORT", "587"))
        from_addr = os.environ.get("EMAIL_FROM", smtp_user).strip()
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = from_addr
        msg["To"] = to_email
        msg.set_content(body_text)

        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=12) as srv:
                srv.login(smtp_user, smtp_pass)
                srv.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=12) as srv:
                srv.starttls()
                srv.login(smtp_user, smtp_pass)
                srv.send_message(msg)
        return "smtp"

    return "dev"


# ---------------------------------------------------------------------------
# BUBT Directory Parsing & Automatic Multi-Department Sync
# ---------------------------------------------------------------------------
def infer_dept_name(url: str, badge_dept: str = "") -> str:
    m = re.search(r"/department/([^/]+)", url)
    slug = m.group(1).lower() if m else ""
    if slug in DEPT_SHORT_NAMES:
        return DEPT_SHORT_NAMES[slug]
    if badge_dept:
        cleaned = re.sub(r"^Department of\s+", "", badge_dept, flags=re.I).strip()
        if cleaned:
            return cleaned
    if slug:
        return re.sub(r"^department-of-", "", slug).replace("-", " ").title()
    return "General"


def normalize_bubt_url(raw_url: str) -> str:
    url = raw_url.strip()
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    parsed = urllib.parse.urlparse(url)
    path = parsed.path.rstrip("/")
    if "/department/" in path and not path.endswith("/faculty"):
        path = path + "/faculty"
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, path, "", "", ""))


def fetch_html(url: str, timeout: int = 18) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def parse_bubt_faculty_html(raw_html: str, source_url: str):
    parts = raw_html.split('<div class="faculty-card')[1:]
    results = []
    seen = set()

    for part in parts:
        chunk = part[:3600]
        img_m = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', chunk)
        name_m = re.search(
            r'<h3[^>]*class=["\'][^"\']*faculty-name[^"\']*["\'][^>]*>(.*?)</h3>',
            chunk,
            re.S,
        )
        badges = re.findall(r"<p[^>]*rounded-full[^>]*>(.*?)</p>", chunk, re.S)
        link_m = re.search(
            r'href=["\'](https?://[^"\']+/faculty/profile/([^"\']+))["\']',
            chunk,
        )

        name = (
            htmllib.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", name_m.group(1))).strip())
            if name_m
            else ""
        )
        if not name:
            continue

        code = link_m.group(2).strip() if link_m else ""
        if not code:
            words = re.findall(r"[A-Za-z]+", name)
            code = "".join(w[0].upper() for w in words[:4])

        profile_url = link_m.group(1).strip() if link_m else source_url
        photo = img_m.group(1).strip() if img_m else ""

        clean_badges = [
            htmllib.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", b)).strip())
            for b in badges
        ]
        clean_badges = [b for b in clean_badges if b]

        role = "Faculty Member"
        badge_dept = ""
        extra_roles = []
        if clean_badges:
            first = clean_badges[0]
            if " - " in first:
                role, badge_dept = [x.strip() for x in first.split(" - ", 1)]
            else:
                role = first
            extra_roles = clean_badges[1:]

        dept = infer_dept_name(source_url, badge_dept)
        fac_id = f"{re.sub(r'[^a-z0-9]+', '-', dept.lower()).strip('-')}__{re.sub(r'[^a-z0-9]+', '-', code.lower()).strip('-')}"

        dedup_key = (fac_id, name.lower())
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        results.append(
            {
                "id": fac_id,
                "code": code,
                "name": name,
                "role": role,
                "extraRoles": extra_roles,
                "dept": dept,
                "photo": photo,
                "profileUrl": profile_url,
                "sourceUrl": source_url,
                "archived": False,
            }
        )

    return results


def fetch_and_parse_url(raw_url: str):
    url = normalize_bubt_url(raw_url)
    raw_html = fetch_html(url)
    return url, parse_bubt_faculty_html(raw_html, url)


def discover_bubt_department_urls():
    slugs = set(BUBT_DEFAULT_DEPT_SLUGS)
    for discovery_url in ("https://bubt.edu.bd/sitemap.xml", "https://bubt.edu.bd/"):
        try:
            txt = fetch_html(discovery_url, timeout=8)
            for s in re.findall(r"/department/([a-z0-9-]+)", txt):
                if not s.isdigit():
                    slugs.add(s)
        except Exception:
            pass
    ordered = [s for s in BUBT_DEFAULT_DEPT_SLUGS if s in slugs]
    extras = sorted(slugs - set(ordered))
    return [f"https://bubt.edu.bd/department/{s}/faculty" for s in (ordered + extras)]


def sync_all_bubt_departments():
    global SYNC_IN_PROGRESS
    with STATE_LOCK:
        if SYNC_IN_PROGRESS:
            return load_or_bootstrap_cache()
        SYNC_IN_PROGRESS = True

    try:
        urls = discover_bubt_department_urls()
        prev_cache = store_get("faculty_cache", CACHE_FILE, {"sources": [], "faculty": []})
        known_urls = set(urls)
        for src in prev_cache.get("sources", []):
            u = src.get("url")
            if u and u not in known_urls:
                urls.append(u)
                known_urls.add(u)

        def worker(u):
            try:
                norm_url, items = fetch_and_parse_url(u)
                if items:
                    return (norm_url, items)
            except Exception:
                pass
            return None

        results_by_url = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            for res in ex.map(worker, urls):
                if res:
                    results_by_url[res[0]] = res[1]

        now = int(time.time())
        new_sources = []
        new_faculty = []
        seen_ids = set()

        for u in urls:
            norm = normalize_bubt_url(u)
            items = results_by_url.get(norm)
            if not items:
                continue
            new_sources.append(
                {
                    "url": norm,
                    "dept": items[0]["dept"],
                    "count": len(items),
                    "syncedAt": now,
                }
            )
            for item in items:
                if item["id"] not in seen_ids:
                    new_faculty.append(item)
                    seen_ids.add(item["id"])

        ratings = store_get("ratings", RATINGS_FILE, {"votes": {}})
        rated_ids = set(ratings.get("votes", {}).keys())
        for old_fac in prev_cache.get("faculty", []):
            if old_fac["id"] not in seen_ids and old_fac["id"] in rated_ids:
                archived_copy = dict(old_fac)
                archived_copy["archived"] = True
                new_faculty.append(archived_copy)
                seen_ids.add(old_fac["id"])

        cache = {
            "lastAutoSyncAt": now,
            "autoSyncIntervalSec": AUTO_SYNC_INTERVAL_SECONDS,
            "sources": new_sources,
            "faculty": new_faculty,
        }
        with STATE_LOCK:
            store_set("faculty_cache", CACHE_FILE, cache)
        print(
            f"[AutoSync] Synced {len(new_faculty)} profiles across {len(new_sources)} BUBT departments.",
            flush=True,
        )
        return cache
    finally:
        with STATE_LOCK:
            SYNC_IN_PROGRESS = False


def load_or_bootstrap_cache():
    cache = store_get("faculty_cache", CACHE_FILE, None)
    if cache and len(cache.get("sources", [])) >= 10:
        return cache
    # Fast cold-start fallback on serverless: load bundled snapshot committed with repo
    if os.path.exists(BUNDLED_CACHE_FILE):
        try:
            with open(BUNDLED_CACHE_FILE, "r", encoding="utf-8") as f:
                bundled = json.load(f)
            if bundled and bundled.get("faculty"):
                store_set("faculty_cache", CACHE_FILE, bundled)
                return bundled
        except Exception:
            pass
    return sync_all_bubt_departments()


def aggregate_faculty_with_ratings(cache, ratings_store):
    votes_by_fac = ratings_store.get("votes", {})
    enriched = []
    for fac in cache.get("faculty", []):
        fid = fac["id"]
        fac_votes = votes_by_fac.get(fid, {})
        count = len(fac_votes)
        sums = {"clarity": 0, "fairness": 0, "approachability": 0, "workload": 0}
        take_again_yes = 0
        tag_counts = {}

        for v in fac_votes.values():
            scores = v.get("scores", {})
            for k in sums:
                sums[k] += int(scores.get(k, 0))
            if v.get("takeAgain"):
                take_again_yes += 1
            for t in v.get("tags", []):
                tag_counts[t] = tag_counts.get(t, 0) + 1

        item = dict(fac)
        item["ratingsCount"] = count
        item["takeAgainYes"] = take_again_yes
        item["sums"] = sums
        item["tags"] = tag_counts
        enriched.append(item)

    return {
        "lastAutoSyncAt": cache.get("lastAutoSyncAt"),
        "autoSyncIntervalSec": cache.get("autoSyncIntervalSec", AUTO_SYNC_INTERVAL_SECONDS),
        "emailDeliveryMode": "live" if is_email_delivery_configured() else "dev",
        "sources": cache.get("sources", []),
        "faculty": enriched,
    }


# ---------------------------------------------------------------------------
# Unified API Dispatcher (returns (status_code, dict_payload))
# ---------------------------------------------------------------------------
def handle_api_request(method: str, path: str, body: dict):
    if method == "GET" and path == "/api/faculty":
        cache = load_or_bootstrap_cache()
        ratings = store_get("ratings", RATINGS_FILE, {"votes": {}})
        return 200, aggregate_faculty_with_ratings(cache, ratings)

    if method == "GET" and path == "/api/health":
        return 200, {
            "ok": True,
            "emailDelivery": "live" if is_email_delivery_configured() else "dev-preview",
            "storage": "upstash-redis" if _upstash_enabled() else "local-json",
        }

    if path == "/api/sync-all" and method in ("POST", "GET"):
        try:
            cache = sync_all_bubt_departments()
            ratings = store_get("ratings", RATINGS_FILE, {"votes": {}})
            payload = aggregate_faculty_with_ratings(cache, ratings)
            payload["syncSummary"] = {
                "departments": len(cache.get("sources", [])),
                "total": len(cache.get("faculty", [])),
            }
            return 200, payload
        except Exception as exc:
            return 500, {"error": f"Auto-sync error: {exc}"}

    if method == "POST" and path == "/api/sync":
        try:
            raw_url = str(body.get("url", "")).strip()
            if not raw_url:
                return 400, {"error": "Please provide a university faculty URL."}

            url, incoming = fetch_and_parse_url(raw_url)
            if not incoming:
                return 422, {
                    "error": "No faculty cards found on this page. Make sure it's a BUBT department /faculty page."
                }

            with STATE_LOCK:
                cache = load_or_bootstrap_cache()
                dept_name = incoming[0]["dept"]
                other_faculty = [f for f in cache.get("faculty", []) if f.get("sourceUrl") != url]
                old_same_ids = {f["id"] for f in cache.get("faculty", []) if f.get("sourceUrl") == url}
                added = sum(1 for x in incoming if x["id"] not in old_same_ids)
                updated = len(incoming) - added

                merged_list = other_faculty + incoming
                sources = [s for s in cache.get("sources", []) if s.get("url") != url]
                sources.append(
                    {
                        "url": url,
                        "dept": dept_name,
                        "count": len(incoming),
                        "syncedAt": int(time.time()),
                    }
                )
                cache = {
                    "lastAutoSyncAt": int(time.time()),
                    "autoSyncIntervalSec": AUTO_SYNC_INTERVAL_SECONDS,
                    "sources": sources,
                    "faculty": merged_list,
                }
                store_set("faculty_cache", CACHE_FILE, cache)

            ratings = store_get("ratings", RATINGS_FILE, {"votes": {}})
            payload = aggregate_faculty_with_ratings(cache, ratings)
            payload["syncSummary"] = {
                "url": url,
                "dept": dept_name,
                "found": len(incoming),
                "added": added,
                "updated": updated,
            }
            return 200, payload
        except urllib.error.URLError as exc:
            return 502, {"error": f"Could not reach URL: {exc.reason}"}
        except Exception as exc:
            return 500, {"error": f"Sync error: {exc}"}

    if method == "POST" and path == "/api/auth/request-otp":
        try:
            email = str(body.get("email", "")).strip().lower()
            if not is_valid_bubt_email(email):
                return 400, {
                    "error": "Only official BUBT student emails are allowed (e.g. id@cse.bubt.edu.bd or name@bubt.edu.bd)."
                }

            otp_code = f"{random.randint(100000, 999999)}"
            with STATE_LOCK:
                otp_store = store_get("otps", OTP_FILE, {})
                # Purge expired
                now = time.time()
                otp_store = {k: v for k, v in otp_store.items() if v.get("expiresAt", 0) > now}
                otp_store[email] = {
                    "code": otp_code,
                    "expiresAt": now + 600,
                }
                store_set("otps", OTP_FILE, otp_store)

            delivery_mode = send_otp_email(email, otp_code)
            resp = {
                "sent": True,
                "email": email,
                "deliveryMode": delivery_mode,
                "message": (
                    f"6-digit code sent to {email}."
                    if delivery_mode != "dev"
                    else f"Local preview mode (no SMTP configured yet) — code for {email}:"
                ),
            }
            if delivery_mode == "dev":
                resp["devOtp"] = otp_code
            return 200, resp
        except Exception as exc:
            return 500, {"error": f"Failed to send verification code: {exc}"}

    if method == "POST" and path == "/api/auth/verify-otp":
        try:
            email = str(body.get("email", "")).strip().lower()
            code = str(body.get("code", "")).strip()

            with STATE_LOCK:
                otp_store = store_get("otps", OTP_FILE, {})
                pending = otp_store.get(email)
                if not pending or pending.get("expiresAt", 0) < time.time():
                    return 400, {"error": "Verification code expired. Please request a new code."}
                if pending.get("code") != code:
                    return 400, {"error": "Incorrect 6-digit code. Please check your inbox and try again."}

                del otp_store[email]
                store_set("otps", OTP_FILE, otp_store)

                voter_hash = hashlib.sha256(email.encode("utf-8")).hexdigest()[:20]
                token = secrets.token_hex(24)

                auth_store = store_get("auth", AUTH_FILE, {"sessions": {}})
                auth_store["sessions"][token] = {
                    "voterHash": voter_hash,
                    "email": email,
                    "verifiedAt": int(time.time()),
                }
                store_set("auth", AUTH_FILE, auth_store)

            return 200, {
                "verified": True,
                "token": token,
                "email": email,
            }
        except Exception as exc:
            return 500, {"error": f"Verification failed: {exc}"}

    if method == "POST" and path == "/api/rate":
        try:
            fac_id = str(body.get("facultyId", "")).strip()
            session_token = str(body.get("sessionToken", "")).strip()
            scores = body.get("scores", {})
            take_again = bool(body.get("takeAgain", True))
            tags = body.get("tags", [])[:3]

            if not session_token:
                return 401, {
                    "error": "Student verification required. Verify your @bubt.edu.bd email first."
                }

            auth_store = store_get("auth", AUTH_FILE, {"sessions": {}})
            session = auth_store.get("sessions", {}).get(session_token)
            if not session:
                return 401, {
                    "error": "Session not verified or expired. Please verify your BUBT student email."
                }

            if not fac_id:
                return 400, {"error": "Missing facultyId"}

            clean_scores = {}
            for k in ("clarity", "fairness", "approachability", "workload"):
                val = int(scores.get(k, 3))
                clean_scores[k] = max(1, min(5, val))

            voter_hash = session["voterHash"]
            with STATE_LOCK:
                ratings = store_get("ratings", RATINGS_FILE, {"votes": {}})
                fac_votes = ratings["votes"].setdefault(fac_id, {})
                is_update = voter_hash in fac_votes
                fac_votes[voter_hash] = {
                    "scores": clean_scores,
                    "takeAgain": take_again,
                    "tags": [str(t) for t in tags],
                    "updatedAt": int(time.time()),
                }
                store_set("ratings", RATINGS_FILE, ratings)

            cache = load_or_bootstrap_cache()
            payload = aggregate_faculty_with_ratings(cache, ratings)
            payload["isUpdate"] = is_update
            return 200, payload
        except Exception as exc:
            return 500, {"error": f"Failed to save rating: {exc}"}

    return 404, {"error": "Not found"}
