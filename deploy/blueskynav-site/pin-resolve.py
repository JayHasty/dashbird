#!/usr/bin/env python3
"""Turn a Google Maps share link into the full map URL it redirects to."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse, parse_qs
from urllib.request import Request, build_opener, HTTPRedirectHandler

START_HOSTS = {"maps.app.goo.gl", "goo.gl"}
USER_AGENT = "BlueSkyNav/1.0"


class StopRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = build_opener(StopRedirect)


def allowed_redirect(url):
    host = (urlparse(url).hostname or "").lower()
    if host in START_HOSTS:
        return True
    return host == "maps.google.com" or host.endswith(".google.com") or host == "google.com"


def is_map_url(url):
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host == "maps.google.com":
        return True
    return (host.endswith(".google.com") or host == "google.com") and parsed.path.startswith("/maps")


def expand(raw):
    url = raw.strip()
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in START_HOSTS:
        raise ValueError("unsupported link")
    if host == "goo.gl" and not parsed.path.startswith("/maps/"):
        raise ValueError("unsupported link")
    for _ in range(5):
        request = Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        try:
            response = OPENER.open(request, timeout=8)
        except HTTPError as error:
            if error.code not in (301, 302, 303, 307, 308):
                raise
            location = error.headers.get("Location")
            if not location:
                raise
            url = urljoin(url, location)
            if not allowed_redirect(url):
                raise ValueError("unsupported redirect")
            if is_map_url(url):
                return url
            continue
        final = response.geturl()
        if is_map_url(final):
            return final
        raise ValueError("not a map")
    raise ValueError("too many redirects")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path != "/pin":
            self.reply(404, {"error": "Not found."})
            return
        raw = (parse_qs(parsed.query).get("url") or [""])[0]
        try:
            self.reply(200, {"url": expand(raw)})
        except (ValueError, HTTPError, URLError, TimeoutError):
            self.reply(400, {"error": "That Google pin link could not be opened."})

    def reply(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        return


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8791), Handler).serve_forever()
