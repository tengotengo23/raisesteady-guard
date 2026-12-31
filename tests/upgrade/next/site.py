#!/usr/bin/env python3
"""site.py WWW LATEST: a stand-in for the project's release page, inside a test guest.

It answers like GitHub does: "latest" leads to a version, a version's file leads
to a second host, and only that host sends the bytes. It knows the files below
WWW (vX.Y.Z/NAME) and nothing else, and prints one line for each request.
"""
import http.server
import pathlib
import re
import ssl
import sys
import urllib.parse

www, latest = pathlib.Path(sys.argv[1]), sys.argv[2]
PAGE = '/tengotengo23/raisesteady-guard/releases/'
STORE = 'release-assets.githubusercontent.com'
FILE = re.compile(r'v\d+\.\d+\.\d+/[A-Za-z0-9._-]+')


class Site(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def answer(self, code, body=b'', **headers):
        self.send_response(code)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        print(code, self.headers.get('Host'), self.path.split('?')[0], self.headers.get('User-Agent'), len(body), flush=True)

    def do_GET(self):
        host, path = self.headers.get('Host', ''), urllib.parse.urlsplit(self.path).path
        if host == 'github.com' and path.startswith(PAGE + 'latest/download/'):
            return self.answer(302, Location=f'https://github.com{PAGE}download/v{latest}/{path.rsplit("/", 1)[1]}')
        name = path.removeprefix(PAGE + 'download/') if host == 'github.com' else path.removeprefix('/asset/')
        if not FILE.fullmatch(name) or not (www / name).is_file():
            return self.answer(404)
        if host == 'github.com':
            return self.answer(302, Location=f'https://{STORE}/asset/{name}?sp=r&sig=stand-in')
        if host == STORE:
            return self.answer(200, (www / name).read_bytes())
        return self.answer(404)

    def log_message(self, *_):
        pass


here = pathlib.Path(__file__).resolve().parent
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain(here / 'site.crt', here / 'site.key')
server = http.server.ThreadingHTTPServer(('127.0.0.1', 443), Site)
server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
