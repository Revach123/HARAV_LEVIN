#!/usr/bin/env python3
# ============================================================================
#  scripts/ivrit_server/server.py — שרת זיהוי דיבור בעברית (מודל ivrit.ai, faster-whisper) לשלוחות ימות
#
#  רץ על שרת Oracle Cloud (Always Free, ARM). מאחורי Caddy (HTTPS); מאזין רק ל-127.0.0.1.
#  POST /transcribe?hw=<מונחים מופרדים ב-|>   גוף = קובץ wav (ההקלטה מימות)
#       כותרת Authorization: Bearer <IVRIT_SECRET>
#       תשובה: {"text": "...", "ms": זמן העיבוד}
#  GET /health -> {"ok": true, "model": ...}   (בלי סוד)
#
#  משתני סביבה (נקבעים ב-/etc/ivrit-stt.env ע"י install.sh):
#    IVRIT_SECRET   חובה. אותו ערך כמו הסוד IVRIT_SECRET ב-Cloudflare.
#    IVRIT_MODEL    ברירת מחדל ivrit-ai/whisper-large-v3-turbo-ct2
#    IVRIT_THREADS  מספר ליבות (ברירת מחדל: כל הליבות)
#    IVRIT_PORT     ברירת מחדל 8000
# ============================================================================
import hmac
import io
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

SECRET = os.environ.get('IVRIT_SECRET', '').strip()
MODEL_ID = os.environ.get('IVRIT_MODEL', '').strip() or 'ivrit-ai/whisper-large-v3-turbo-ct2'
THREADS = int(os.environ.get('IVRIT_THREADS', '0') or 0) or (os.cpu_count() or 4)
PORT = int(os.environ.get('IVRIT_PORT', '8000') or 8000)
MAX_BYTES = 5 * 1024 * 1024          # ~5 דקות wav טלפוני; הקלטות השלוחה קצרות בהרבה
MAX_TERMS = 60

if not SECRET:
    sys.exit('IVRIT_SECRET is not set')

from faster_whisper import WhisperModel          # noqa: E402  (אחרי בדיקת הסוד, כדי שתקלה בהגדרה תופיע מיד)

print(f'loading {MODEL_ID} ({THREADS} threads)...', flush=True)
MODEL = WhisperModel(MODEL_ID, device='cpu', compute_type='int8', cpu_threads=THREADS)
LOCK = threading.Lock()          # מודל אחד; בקשות במקביל ממתינות בתור (המעבד ממילא מלא)
print('ready', flush=True)


def transcribe(wav: bytes, terms: list[str]) -> str:
    kw = dict(language='he', task='transcribe', beam_size=5, vad_filter=True, condition_on_previous_text=False)
    if terms:
        kw['hotwords'] = ' '.join(terms)
    with LOCK:
        segments, _ = MODEL.transcribe(io.BytesIO(wav), **kw)
        return ' '.join(s.text.strip() for s in segments).strip()


class Handler(BaseHTTPRequestHandler):
    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == '/health':
            return self._json(200, {'ok': True, 'model': MODEL_ID})
        self._json(404, {'error': 'not found'})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != '/transcribe':
            return self._json(404, {'error': 'not found'})
        auth = self.headers.get('Authorization', '')
        if not hmac.compare_digest(auth.encode(), f'Bearer {SECRET}'.encode()):
            return self._json(401, {'error': 'unauthorized'})
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 44 or n > MAX_BYTES:
            return self._json(400, {'error': 'bad size'})
        wav = self.rfile.read(n)
        hw = (parse_qs(url.query).get('hw') or [''])[0]
        terms = [t.strip() for t in hw.split('|') if t.strip()][:MAX_TERMS]
        t0 = time.time()
        try:
            text = transcribe(wav, terms)
        except Exception as e:          # קובץ פגום וכד'
            print(f'transcribe error: {type(e).__name__}: {str(e)[:200]}', flush=True)
            return self._json(422, {'error': 'transcribe failed'})
        ms = int((time.time() - t0) * 1000)
        print(f'transcribed {len(wav) / 16000:.1f}s audio ({len(terms)} hotwords) in {ms} ms', flush=True)          # בלי תוכן
        try:
            self._json(200, {'text': text, 'ms': ms})
        except (BrokenPipeError, ConnectionResetError):
            print(f'client gone before answer ({ms} ms) - IVRIT_TIMEOUT_MS too short?', flush=True)

    def log_message(self, fmt, *args):          # בלי תוכן ההקלטות בלוג; רק שורת בקשה
        sys.stderr.write('%s %s\n' % (self.log_date_time_string(), fmt % args))


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
