"""Test-only HTTP/1.1 reverse proxy, bound to 127.0.0.1 with a fixed loopback upstream."""
import argparse
import functools
import http.client
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class HeaderBudgetExceeded(Exception):
    pass


class HeaderBudget:
    """Count raw upstream status/header lines (including CRLF) before body reads."""
    def __init__(self, stream, budget):
        self.stream = stream
        self.budget = budget
        self.active = True

    def readline(self, size=-1):
        if not self.active:
            return self.stream.readline(size)
        wanted = self.budget + 1
        if size >= 0:
            wanted = min(size, wanted)
        line = self.stream.readline(wanted)
        self.budget -= len(line)
        if self.budget < 0:
            raise HeaderBudgetExceeded
        return line

    def __getattr__(self, name):
        return getattr(self.stream, name)


class HeaderLimitedResponse(http.client.HTTPResponse):
    def __init__(self, socket, *args, budget, **kwargs):
        super().__init__(socket, *args, **kwargs)
        self.fp = HeaderBudget(self.fp, budget)

    def begin(self):
        counter = self.fp
        try:
            super().begin()
        finally:
            counter.active = False


HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection",
}


class Bridge(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def fail_with(self, status, reason):
        body = (reason + "\n").encode()
        self.send_response_only(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("X-ThreeCore-Lab-Proxy-Result", reason)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self.wfile.write(body)

    def do_GET(self):
        if (not self.path.startswith("/") or self.path.startswith("//")
                or len(self.path) > 2048 or self.headers.get("Transfer-Encoding")
                or self.headers.get("Content-Length") not in (None, "0")):
            self.fail_with(400, "outside-test-profile")
            return
        settings = self.server.settings
        upstream = http.client.HTTPConnection("127.0.0.1", settings.upstream_port, timeout=3)
        upstream.response_class = functools.partial(HeaderLimitedResponse, budget=settings.upstream_header_bytes)
        try:
            upstream.request("GET", self.path, headers={"Connection": "close", "Accept-Encoding": "identity"})
            result = upstream.getresponse()
            if not 200 <= result.status <= 599:
                self.fail_with(502, "outside-test-profile")
                return
            headers = result.getheaders()
            content = result.read(65537)
            if len(content) > 65536:
                self.fail_with(502, "upstream-body-over-budget")
                return
            connection_fields = HOP_BY_HOP | {
                token.strip().lower() for key, value in headers if key.lower() == "connection"
                for token in value.split(",")
            }
            forwarded = [(k, v) for k, v in headers if k.lower() not in
                         connection_fields | {"content-length", "x-threecore-lab-proxy-result"}]
            if settings.variant == "change-payment":
                forwarded = [(k, "e30=" if k.lower() == "payment-response" else v) for k, v in forwarded]
            elif settings.variant == "change-body":
                content = content + b" changed at the test proxy"
        except HeaderBudgetExceeded:
            self.fail_with(502, "upstream-header-over-budget")
            return
        except (http.client.HTTPException, OSError, ValueError):
            self.fail_with(502, "upstream-read-failed")
            return
        finally:
            upstream.close()
        self.send_response_only(result.status)
        for key, value in forwarded:
            self.send_header(key, value)
        self.send_header("X-ThreeCore-Lab-Proxy-Result", "forwarded")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self.wfile.write(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream-port", type=int, required=True)
    parser.add_argument("--upstream-header-bytes", type=int, required=True, choices=(4096, 8192, 16384))
    parser.add_argument("--variant", choices=("pass", "change-payment", "change-body"), default="pass")
    settings = parser.parse_args()
    if not 1 <= settings.upstream_port <= 65535:
        parser.error("invalid upstream port")
    with ThreadingHTTPServer(("127.0.0.1", 0), Bridge) as server:
        server.settings = settings
        print(json.dumps({"port": server.server_port}), flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
