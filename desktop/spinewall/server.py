"""A tiny localhost-only HTTP server: static files (player, manager, unpacked wallpapers, thumbnails) and a small API that Spine Studio
(the browser extension) uses to hand a wallpaper to the running app.

Safety: bound to 127.0.0.1 only; requests whose Host header isn't ours are refused (DNS rebinding); the API answers *browser extensions only*
(an Origin header that web pages cannot forge), and even they must be approved once by the person in the SpineWall window."""
from __future__ import annotations
import json
import mimetypes
import posixpath
import threading
import urllib.parse
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("text/plain", ".atlas")
mimetypes.add_type("application/octet-stream", ".skel")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("video/mp4", ".m4v")
mimetypes.add_type("video/webm", ".webm")
mimetypes.add_type("video/quicktime", ".mov")
mimetypes.add_type("video/ogg", ".ogv")
mimetypes.add_type("video/x-matroska", ".mkv")

DISCOVERY_PORTS = tuple(range(47619, 47630))      # Studio looks for the app on these; keep in sync with studio.js
EXTENSION_ORIGINS = ("chrome-extension://", "moz-extension://")
MAX_UPLOAD = 2 * 1024 ** 3
MEDIA_CHUNK = 256 * 1024


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str = ""):
        super().__init__(message or code)
        self.status, self.code = status, code


class _Handler(SimpleHTTPRequestHandler):
    routes: dict[str, Path] = {}
    allowed_hosts: set[str] = set()
    api = None
    api_origins: tuple[str, ...] = EXTENSION_ORIGINS
    media = None                                  # callable: id -> Path | None, for /media/<id> (video wallpapers, served from wherever they are)
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):   # quiet
        pass

    # ---- guards
    def _host_ok(self) -> bool:
        return (self.headers.get("Host") or "") in self.allowed_hosts

    def _origin(self) -> str:
        return self.headers.get("Origin") or ""

    def _origin_ok(self) -> bool:
        o = self._origin()
        return bool(o) and any(o.startswith(p) for p in self.api_origins)

    # ---- JSON / CORS helpers
    def _cors_headers(self) -> None:
        if self._origin_ok():
            self.send_header("Access-Control-Allow-Origin", self._origin())
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _json(self, status: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _is_api(self) -> bool:
        return urllib.parse.urlsplit(self.path).path.startswith("/api/")

    # ---- verbs
    def _reject(self, code: int = 403):
        self.close_connection = True        # don't try to parse an unread request body as the next request
        self.send_error(code)

    def do_OPTIONS(self):
        if not self._host_ok() or not self._is_api() or not self._origin_ok():
            return self._reject()
        self.send_response(204)
        self._cors_headers()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Name, X-Set-Current, X-Replace, X-Client")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self._host_ok():
            return self.send_error(403, "bad host")
        if self._is_api():
            return self._api_get()
        if self._is_media():
            return self._send_media(head=False)
        super().do_GET()

    def do_HEAD(self):
        if not self._host_ok() or self._is_api():
            return self.send_error(403)
        if self._is_media():
            return self._send_media(head=True)
        super().do_HEAD()

    def do_POST(self):
        if not self._host_ok() or not self._is_api() or self.api is None:
            return self._reject()
        self._api_post()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    # ---- API
    def _api_get(self):
        path = urllib.parse.urlsplit(self.path).path
        if self.api is None or path != "/api/ping":
            return self._json(404, {"error": "not_found"})
        # anyone on this machine can fetch this, but only extensions are allowed to *read* it (CORS), and it says nothing sensitive
        self._json(200, self.api.ping(self._origin() if self._origin_ok() else ""))

    def _api_post(self):
        path = urllib.parse.urlsplit(self.path).path
        if not self._origin_ok():
            self.close_connection = True
            return self._json(403, {"error": "forbidden", "message": "only the Web Archiver extension may talk to SpineWall"})
        origin = self._origin()
        client = urllib.parse.unquote(self.headers.get("X-Client") or "Web Archiver")[:80]
        try:
            if path == "/api/pair":
                self._drain()
                return self._json(200, {"ok": bool(self.api.pair(origin, client))})
            if path == "/api/import":
                if not self.api.is_paired(origin):
                    self._drain()
                    raise ApiError(403, "not_paired", "approve this browser in the SpineWall window first")
                return self._json(200, self._import(origin))
            self._drain()
            raise ApiError(404, "not_found")
        except ApiError as e:
            self._json(e.status, {"error": e.code, "message": str(e)})
        except Exception as e:                   # never leave the browser hanging
            self._json(500, {"error": "internal", "message": str(e)})

    def _drain(self):
        n = int(self.headers.get("Content-Length") or 0)
        while n > 0:
            chunk = self.rfile.read(min(n, 1 << 20))
            if not chunk:
                break
            n -= len(chunk)

    def _import(self, origin: str) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or "")
        except ValueError:
            raise ApiError(411, "length_required") from None
        if n <= 0 or n > MAX_UPLOAD:
            self.close_connection = True
            raise ApiError(413, "too_large", "package is empty or larger than 2 GB")
        d = Path(self.api.incoming_dir())
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / (uuid.uuid4().hex + ".part")
        self.connection.settimeout(120)
        try:
            left = n
            with open(tmp, "wb") as f:
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        self.close_connection = True
                        raise ApiError(400, "truncated", "upload ended early")
                    f.write(chunk)
                    left -= len(chunk)
            name = urllib.parse.unquote(self.headers.get("X-Name") or "wallpaper")[:120]
            return self.api.import_(origin, name, tmp, self.headers.get("X-Set-Current") == "1", self.headers.get("X-Replace", "1") == "1")
        finally:
            tmp.unlink(missing_ok=True)

    # ---- media: a registered video, streamed with Range support (the player seeks to loop, and a big file must not be read whole)
    def _is_media(self) -> bool:
        return self.media is not None and urllib.parse.urlsplit(self.path).path.startswith("/media/")

    def _media_path(self):
        vid = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path[len("/media/"):]).strip("/")
        return self.media(vid) if vid and "/" not in vid else None

    @staticmethod
    def _parse_range(header: str, size: int):
        """'bytes=a-b' / 'bytes=a-' / 'bytes=-n' -> (start, end) inclusive; None = not a usable single range (send the whole file); False = unsatisfiable."""
        if not header.startswith("bytes=") or "," in header:
            return None
        a, _, b = header[6:].strip().partition("-")
        try:
            if a == "":
                n = int(b)
                if n <= 0:
                    return False
                return max(0, size - n), size - 1
            start = int(a)
            end = int(b) if b else size - 1
        except ValueError:
            return None
        if start >= size or start < 0 or end < start:
            return False
        return start, min(end, size - 1)

    def _send_media(self, head: bool):
        path = self._media_path()
        if path is None:
            return self.send_error(404)
        try:
            f = open(path, "rb")
            size = path.stat().st_size
        except OSError:
            return self.send_error(404)
        with f:
            rng = self._parse_range(self.headers.get("Range") or "", size)
            if rng is False:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                return self.end_headers()
            start, end = rng if rng else (0, size - 1)
            self.send_response(206 if rng else 200)
            self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            if rng:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            left = max(0, end - start + 1) if size else 0
            self.send_header("Content-Length", str(left))
            self.end_headers()
            if head:
                return
            f.seek(start)
            try:
                while left > 0:
                    chunk = f.read(min(MEDIA_CHUNK, left))
                    if not chunk:
                        self.close_connection = True        # the file shrank under us: don't leave the client waiting for bytes that will never come
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True               # the player closed the request (seek, pause, window closed): normal

    # ---- static files
    def translate_path(self, path: str) -> str:
        path = urllib.parse.unquote(urllib.parse.urlsplit(path).path)
        parts = [p for p in posixpath.normpath(path).split("/") if p and p not in (".", "..")]
        if not parts or parts[0] not in self.routes:
            return str(Path("/nonexistent-spinewall"))
        base = self.routes[parts[0]].resolve()
        target = base.joinpath(*parts[1:]).resolve()
        if target != base and base not in target.parents:
            return str(Path("/nonexistent-spinewall"))
        return str(target)


class Server:
    def __init__(self, routes: dict[str, Path], api=None, ports=(), api_origins: tuple[str, ...] = EXTENSION_ORIGINS, media=None):
        handler = type("Handler", (_Handler,), {"routes": dict(routes), "allowed_hosts": set(), "api": api, "api_origins": tuple(api_origins),
                                                "media": staticmethod(media) if media else None})
        self.httpd = None
        for p in list(ports) + [0]:                      # a discovery port if one is free, otherwise any (the app works, but Studio can't find it)
            try:
                self.httpd = ThreadingHTTPServer(("127.0.0.1", p), handler)
                break
            except OSError:
                continue
        if self.httpd is None:
            raise OSError("could not open a local port")
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.discoverable = self.port in tuple(ports)
        handler.allowed_hosts.update({f"127.0.0.1:{self.port}", f"localhost:{self.port}"})
        self.thread = threading.Thread(target=self.httpd.serve_forever, name="spinewall-http", daemon=True)

    def start(self) -> "Server":
        self.thread.start()
        return self

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}/{path.lstrip('/')}"
