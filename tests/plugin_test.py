"""Isolated loopback bridge protocol test. Never loads a user plugin."""
from pathlib import Path
from contextlib import redirect_stdout
from io import StringIO
import json
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

try:
    from websockets.sync.client import connect
    from websockets.exceptions import InvalidStatus, ConnectionClosed
    import pedalboard
except ImportError:
    connect = None

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import native, plugin  # noqa: E402


class MidiTest(unittest.TestCase):
    def test_packet_validation(self):
        self.assertEqual(plugin.decode_notes("[]", 48000), [])
        self.assertEqual(plugin.decode_notes("[[3,159,127,91],[3,143,127,0]]", 48000),
                         [(bytes([159,127,91]), 3 / 48000), (bytes([143,127,0]), 3 / 48000)])
        self.assertEqual(len(plugin.decode_notes(json.dumps([[0,144,60,88]]*128), 48000)),128)
        for invalid in [None, False, {}, [0,144,60,100], [[0,144,60]], [[0,144,60,1,2]],
                        [[0,144,60,True]], [[1.0,144,60,1]], [[0,144,128,1]], [[0,144,60,-1]],
                        [[0,144,60,128]], [[0,160,1,1]], [[0,127,1,1]], [[-1,144,60,1]],
                        [[512,144,60,1]], [[3,144,60,1],[2,128,60,1]], [[0,144,60,88]]*129]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                plugin.decode_notes(json.dumps(invalid), 48000)

    @unittest.skipUnless(connect, "requires optional pedalboard")
    def test_vst_info_and_explicit_type_validation(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(pedalboard, "load_plugin") as loader:
            path = Path(tmp) / "Dummy.vst3"
            path.touch()
            loader.return_value = SimpleNamespace(is_effect=False, is_instrument=True,
                parameters={"volume": SimpleNamespace(raw_value=0.5)})
            with self.assertRaises(ValueError):
                native.load_vst3(Path("Dummy.vst3"), instrument=True)
            loader.assert_not_called()
            with self.assertRaises(ValueError):
                native.load_vst3(path)
            self.assertIs(native.load_vst3(path, instrument=True), loader.return_value)
            result = StringIO()
            with redirect_stdout(result), patch.object(sys, "argv", ["native.py", "vst-info", str(path)]):
                native.main()
            self.assertEqual(json.loads(result.getvalue()), {"volume": 0.5})
            with patch.object(plugin, "host") as bridge, patch.object(sys, "argv",
                    ["plugin.py", "--instrument", str(path), "--name", "Test", "--set", "volume=0.3"]):
                plugin.main()
                loader.assert_called_with(str(path), plugin_name="Test")
                self.assertTrue(bridge.call_args.kwargs["instrument"])
                self.assertEqual(loader.return_value.parameters["volume"].raw_value, 0.3)
            loader.return_value = SimpleNamespace(is_effect=True, is_instrument=False)
            with self.assertRaises(ValueError):
                native.load_vst3(path, instrument=True)


@unittest.skipUnless(connect, "install the project-local optional dependencies first")
class LiveTest(unittest.TestCase):
    def start_bridge(self, *mode):
        self.server = subprocess.Popen([sys.executable, "-B", "scripts/plugin.py", *mode,
                                        "--studio-port", "5921"], cwd=ROOT,
                                       text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(self.close_server)
        hello = json.loads(self.server.stdout.readline())
        port, token = hello["code"].split(".")
        self.url = f"ws://127.0.0.1:{port}/audio"
        self.origin = "http://127.0.0.1:5921"
        self.hello = json.dumps({"rate": 48000, "token": token})

    def close_server(self):
        self.server.terminate()
        self.server.wait(timeout=5)
        self.server.stdout.close()
        self.server.stderr.close()

    def session(self, origin):
        return connect(self.url, origin=origin, proxy=None, close_timeout=1, open_timeout=2)

    def check_authorization(self):
        for origin in (None, "null", "http://localhost:4317", "https://example.com"):
            with self.assertRaises(InvalidStatus):
                with self.session(origin):
                    self.fail("rejected origin connected")
        with self.session(self.origin) as ws:
            ws.send(json.dumps({"rate": 48000, "token": "wrong"}))
            with self.assertRaises(ConnectionClosed):
                ws.recv(timeout=2)

    def test_authorization(self):
        self.start_bridge("--gain-db", "-6.0206")
        self.check_authorization()

    def test_stereo_audio_and_invalid_size(self):
        self.start_bridge("--gain-db", "-6.0206")
        with self.session(self.origin) as ws:
            ws.send(self.hello)
            reply = json.loads(ws.recv(timeout=2))
            self.assertTrue(reply["ready"])
            self.assertNotIn("instrument", reply)
            for _ in range(8):
                ws.send(struct.pack("<ff", -.4, .25)*512)
                packet = ws.recv(timeout=2)
                self.assertEqual(len(packet), 4096)
                left, right = struct.unpack("<ff", packet[:8])
                self.assertAlmostEqual(left, -.2, places=5)
                self.assertAlmostEqual(right, .125, places=5)
            ws.send(b"abc")
            with self.assertRaises(ConnectionClosed):
                ws.recv(timeout=2)

    def test_instrument_notes_reset_and_rejection(self):
        self.start_bridge("--test-instrument")

        def block(ws, events):
            ws.send(json.dumps(events))
            samples = struct.unpack("<1024f", ws.recv(timeout=2))
            self.assertEqual(samples[::2], samples[1::2])
            self.assertLessEqual(max(map(abs,samples)), 1)
            return samples[::2]

        with self.session(self.origin) as ws:
            ws.send(self.hello)
            reply = json.loads(ws.recv(timeout=2))
            self.assertEqual(reply, {"ready":True,"frames":512,"effect":"Test instrument","instrument":True})
            self.assertFalse(any(block(ws, [])))
            x = block(ws, [[11,159,69,127],[498,143,69,64]])
            self.assertFalse(any(x[:11]))
            self.assertAlmostEqual(x[11], 0.2)
            self.assertFalse(any(x[498:]))
            self.assertTrue(any(block(ws, [[511,144,55,40]])))
            self.assertTrue(any(block(ws, [])))
            self.assertTrue(any(block(ws, [[0,129,55,30]])))
            self.assertFalse(any(block(ws, [[0,144,55,0]])))
            self.assertTrue(any(block(ws, [[0,144,55,127]])))
        with self.session(self.origin) as ws:
            ws.send(self.hello)
            self.assertTrue(json.loads(ws.recv(timeout=2))["instrument"])
            self.assertFalse(any(block(ws, [])))
            ws.send("[[0,176,5,0]]")
            with self.assertRaises(ConnectionClosed):
                ws.recv(timeout=2)

    def test_instrument_authorization(self):
        self.start_bridge("--test-instrument")
        self.check_authorization()
        with self.session(self.origin) as ws:
            ws.send(self.hello)
            self.assertTrue(json.loads(ws.recv(timeout=2))["instrument"])
            ws.send(bytes(4096))
            with self.assertRaises(ConnectionClosed):
                ws.recv(timeout=2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
