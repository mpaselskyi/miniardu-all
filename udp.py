"""Local Mini Ardu UI and UDP listener for one or several boards."""
import json
import secrets
import select
import socket
import sys
import urllib.request
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
PORT = 18766
TOKEN = secrets.token_hex(24)
lock = threading.Lock()
active = None


class Listener:
    def __init__(self, port):
        self.key = secrets.token_hex(16)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.settimeout(0.5)
        self.sock.bind(('', port))
        self.peers = {}
        self.rivals = {}

    def accept(self, packet, sender):
        """Remember who speaks for each SYS / COMP and return the bytes to keep.

        A live source keeps its address, a second one with the same numbers is only noted."""
        now = time.monotonic()
        # Some bridges split frames between datagrams, so trust a known sender.
        known = any(peer[0] == sender for peer in self.peers.values())
        kept = b''
        offset = 0
        while offset + 8 <= len(packet) and packet[offset] in (0xFD, 0xFE):
            v2 = packet[offset] == 0xFD
            source = tuple(packet[offset + 5:offset + 7] if v2 else packet[offset + 3:offset + 5])
            signed = v2 and packet[offset + 2] & 1
            end = offset + packet[offset + 1] + (12 if v2 else 8) + (13 if signed else 0)
            peer = self.peers.get(source)
            if peer is None or peer[0] == sender or now - peer[1] > 5:
                self.peers[source] = (sender, now)
                known = True
                kept += packet[offset:end]
            else:
                self.rivals[source] = (sender, now)
            offset = end
        return kept + packet[offset:] if known else b''

    def receive(self):
        data = b''
        try:
            packet, sender = self.sock.recvfrom(65535)
            while True:
                data += self.accept(packet, sender)
                if len(data) > 32768 or not select.select([self.sock], [], [], 0)[0]:
                    return data
                packet, sender = self.sock.recvfrom(65535)
        except socket.timeout:
            return data

    def send(self, sys_id, body):
        peer = self.peers.get((sys_id, 1))
        if peer:
            self.sock.sendto(body, peer[0])

    def sources(self):
        """[sys, comp, address, other live address with the same numbers]"""
        now = time.monotonic()
        result = []
        for source, (sender, _) in list(self.peers.items()):
            rival = self.rivals.get(source)
            other = '%s:%d' % rival[0] if rival and now - rival[1] < 5 and rival[0] != sender else ''
            result.append([*source, '%s:%d' % sender, other])
        return result


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get('Host') != origin.split('//')[1]:
            return self.send_error(403)
        if self.path.startswith('/.'):
            return self.send_error(404)
        if self.path == '/miniardu-ready':
            data = b'MiniArduAll'
        elif self.path.split('?')[0] in ('/udp', '/start'):
            # Keep the session secret in the local page fragment only.
            data = ("<!doctype html><script>location.replace('/'+location.search+'#" +
                    TOKEN + "')</script>").encode()
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def __init__(self, *args):
        super().__init__(*args, directory=str(ROOT))

    def log_message(self, *args):
        pass

    def do_POST(self):
        global active
        if self.headers.get('Origin') != origin or self.headers.get('X-Mini') != TOKEN:
            return self.send_error(403)
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 <= length <= 4096:
                return self.send_error(400)
            body = self.rfile.read(length)
            response = b''
            with lock:
                if self.path == '/open':
                    port = int(body)
                    if not 1024 <= port <= 65535:
                        return self.send_error(400)
                    if active:
                        active.sock.close()
                        active = None
                    try:
                        active = Listener(port)
                    except OSError:
                        return self.send_error(423)
                    response = active.key.encode()
                elif not active or self.headers.get('X-Session') != active.key:
                    return self.send_error(409)
                elif self.path == '/close':
                    active.sock.close()
                    active = None
                elif self.path == '/send':
                    active.send(int(self.headers.get('X-Sys', '0')), body)
                elif self.path == '/sources':
                    response = json.dumps(active.sources()).encode()
                elif self.path == '/read':
                    listener = active
                else:
                    return self.send_error(400)
            if self.path == '/read':
                response = listener.receive()
        except (OSError, ValueError):
            return self.send_error(503)
        self.send_response(200)
        self.send_header('Content-Length', str(len(response)))
        self.end_headers()
        self.wfile.write(response)


if __name__ == '__main__':
    origin = f'http://127.0.0.1:{PORT}'
    silent = '--background' in sys.argv
    try:
        server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    except OSError:
        with urllib.request.urlopen(origin + '/miniardu-ready', timeout=2) as response:
            if response.read(20) != b'MiniArduAll':
                raise
        if not silent:
            webbrowser.open(origin + '/start')
        sys.exit(0)
    if not silent:
        webbrowser.open(origin + '/start')
    server.serve_forever()
