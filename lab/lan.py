#!/usr/bin/env python3
"""Serve build/site to the local network: python3 lab/lan.py [port]

Sound, saves and discs need a secure page, and only localhost is one over
plain HTTP. So this serves HTTPS with a certificate it makes itself, kept in
.cache/lan. A browser warns about it once for each device.
"""
import http.server
import socket
import ssl
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / 'build/site'
KEYS = ROOT / '.cache/lan'


def address():
    """The address this machine has on the local network."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(('192.0.2.1', 9))  # sends nothing
        return probe.getsockname()[0]
    finally:
        probe.close()


def certificate(ip, name):
    """A certificate for this address and name, made anew when either changed."""
    KEYS.mkdir(parents=True, exist_ok=True)
    key, cert, made = KEYS / 'key.pem', KEYS / 'cert.pem', KEYS / 'for.txt'
    names = f'IP:{ip},DNS:{name},DNS:localhost,IP:127.0.0.1'
    subject = '/CN=GenC on the local network'
    if not (key.exists() and cert.exists() and made.exists() and made.read_text() == subject + names):
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
                        '-nodes', '-days', '365', '-subj', subject,
                        '-addext', f'subjectAltName={names}', '-keyout', key, '-out', cert],
                       check=True, capture_output=True)
        key.chmod(0o600)
        made.write_text(subject + names)
    return cert, key


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=SITE, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


def serve(port):
    if not (SITE / 'player.wasm').exists():
        raise SystemExit('build/site is missing: run `npm run build` first')
    ip = address()
    name = socket.gethostname().split('.')[0] + '.local'
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(*certificate(ip, name))
    server = http.server.ThreadingHTTPServer(('0.0.0.0', port), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    print(f'https://{ip}:{port}/\nhttps://{name}:{port}/', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    serve(int(sys.argv[1]) if len(sys.argv) > 1 else 8443)
