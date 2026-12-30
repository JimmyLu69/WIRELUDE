"""Run with python -B tests/native_test.py or the optional pedalboard venv."""
import importlib.util
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import unittest
import wave
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import native  # noqa: E402


class StudioTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        code = """
          import {createHandler} from './server/api.ts'
          import {createServer} from 'node:http'
          const s=createServer(createHandler(process.argv[1]))
          s.listen(0,'127.0.0.1',()=>console.log(s.address().port))
        """
        process = self.spawn(["node", "--import", "tsx", "--input-type=module", "-e", code, directory.name])
        self.port = int(process.stdout.readline())
        self.studio = native.Studio(self.port)

    def spawn(self, args):
        child = subprocess.Popen(args, cwd=ROOT, text=True, stdout=subprocess.PIPE)

        def cleanup():
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=5)
            child.stdout.close()

        self.addCleanup(cleanup)
        return child

    def test_revisioned_pattern_reject_and_stale_action(self):
        revision = self.studio.read()["revision"]
        proposed = self.studio.propose_pattern(revision, "lead", 120, 128, [])
        self.assertNotEqual(proposed["draft"]["project"], proposed["project"])
        self.assertEqual(self.studio.playback("preview", 120)["listeners"], 0)
        with self.assertRaises(native.Conflict):
            self.studio.action(revision, "accept")
        with self.assertRaises(native.Conflict):
            native.osc_control(self.studio, "/wirelude/track/lead/pan", .1, apply=True)
        state = self.studio.action(proposed["revision"], "reject")
        self.assertEqual(state["project"], proposed["project"])

    def test_patch_cc_mapping_and_module_controls(self):
        patch = {
            "nodes": [
                {"id": "mix", "kind": "gain", "params": {}, "x": 0, "y": 0, "cc": {"gain": 74}},
                {"id": "out", "kind": "output", "params": {}, "x": 200, "y": 0, "cc": {"gain": 74}},
            ],
            "cables": [{"from": "mix", "to": "out", "port": "audio"}],
        }
        draft = self.studio.propose_patch(self.studio.read()["revision"], patch)
        self.studio.action(draft["revision"], "accept")
        update = native.osc_control(self.studio, "/wirelude/cc/74", 127, apply=True)
        self.assertEqual(len(update["edits"]), 2)
        view = native.values(self.studio.read()["project"])
        self.assertEqual(view["/wirelude/module/mix/gain"], 4)
        self.assertEqual(view["/wirelude/module/out/gain"], 1.5)
        native.osc_control(self.studio, "/wirelude/module/mix/gain", .7, apply=True)
        self.assertEqual(native.values(self.studio.read()["project"])["/wirelude/module/mix/gain"], .7)
        with self.assertRaises(native.StudioError):
            native.osc_control(self.studio, "/wirelude/module/mix/gain", 7, apply=True)
        with self.assertRaises(ValueError):
            native.osc_control(self.studio, "/wirelude/cc/127", 64)

    def test_sample_player_scoped_osc_bundle(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as temp:
            temp.bind((native.LOOPBACK, 0))
            port = temp.getsockname()[1]
        receiver = self.spawn([sys.executable, "-B", "scripts/native.py", "--port", str(self.port),
                               "osc-listen", str(port), "--sample-player", "deck", "--once"])
        self.assertEqual(json.loads(receiver.stdout.readline())["listening"][1], port)
        client = native.HTTPConnection(native.LOOPBACK, self.port, timeout=3)
        self.addCleanup(client.close)
        client.request("GET", "/api/events")
        events = client.getresponse()
        self.addCleanup(events.close)
        original = json.loads(events.readline()[6:])
        events.readline()
        def bundle(*items):
            return b"#bundle\0" + bytes(8) + b"".join(struct.pack(">I", len(i)) + i for i in items)
        moves = [("/wheel/z", 1), ("/wheel/x", .5), ("/Fader/x", .25), ("/wheel/z", 0)]
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
            sender.sendto(bundle(bundle(*(native.pack_osc(*m) for m in moves))), (native.LOOPBACK, port))
        self.assertEqual(receiver.wait(timeout=5), 0)
        for address, value in moves:
            self.assertEqual(events.readline().strip(), b"event: samplePlayer")
            self.assertEqual(json.loads(events.readline()[6:]), {"command":"samplePlayer", "id":"deck",
                             "address":address, "value":value})
            events.readline()
        self.assertEqual(original, self.studio.read())
        with self.assertRaises(native.StudioError):
            self.studio._request("playback", {"command":"samplePlayer","id":"deck","address":"/other","value":1})
        with self.assertRaises(ValueError):
            native.osc_control(self.studio, "/wheel/x", .5)

    def test_udp_input_and_mirror(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as temp:
            temp.bind((native.LOOPBACK, 0))
            port = temp.getsockname()[1]
        receiver = self.spawn([sys.executable, "-B", "scripts/native.py", "--port", str(self.port),
                               "osc-listen", str(port), "--once"])
        self.assertEqual(json.loads(receiver.stdout.readline())["listening"][1], port)
        path = "/wirelude/track/bass/cutoff"
        native.send_osc(port, path, 630)
        self.assertEqual(receiver.wait(timeout=5), 0)
        proposed = self.studio.read()
        self.assertEqual(native.values(proposed["draft"]["project"])[path], 630)
        self.studio.action(proposed["revision"], "accept")
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
            client.bind((native.LOOPBACK, 0))
            client.settimeout(2)
            native.watch(self.studio, client.getsockname()[1], once=True)
            received = dict(native.unpack_osc(client.recv(1024))
                            for _ in native.values(self.studio.read()["project"]))
            self.assertEqual(received[path], 630.0)


class CodecTest(unittest.TestCase):
    def test_wire_format(self):
        self.assertEqual(native.pack_osc("/x", -2), b"/x\0\0,i\0\0\xff\xff\xff\xfe")
        self.assertEqual(native.unpack_osc(b"/abc\0\0\0\0,f\0\0?\x00\x00\x00"), ("/abc", .5))
        for bad in [b"/x\0\0,i\0\0", b"#bundle\0", b"/x\0\0,f\0\0" + struct.pack(">f", float("nan"))]:
            with self.assertRaises(ValueError):
                native.unpack_osc(bad)

    def test_explicit_plugin_only(self):
        with self.assertRaises(ValueError):
            native.load_vst3(Path("example.vst3"))
        control = SimpleNamespace(raw_value=.2)
        plugin = SimpleNamespace(parameters={"drive": control})
        native.set_vst_params(plugin, ["drive=0.84"])
        self.assertEqual(control.raw_value, .84)
        for setting in ("drive=1.1", "drive=nan", "unknown=0"):
            with self.assertRaises(ValueError):
                native.set_vst_params(plugin, [setting])

    @unittest.skipUnless(importlib.util.find_spec("pedalboard"), "optional pedalboard venv absent")
    def test_real_pedalboard_audio_without_external_plugin(self):
        from pedalboard import Gain
        with tempfile.TemporaryDirectory() as directory:
            src, dest = (Path(directory) / name for name in ("input.wav", "output.wav"))
            with wave.open(str(src), "wb") as writer:
                writer.setparams((2, 2, 48000, 0, "NONE", ""))
                writer.writeframes(struct.pack("<hh", 12000, -6000) * 9000)
            info = native.render_wav(Gain(gain_db=-6.0206), src, dest, .1)
            self.assertEqual(info["frames"], 13800)
            with wave.open(str(dest)) as reader:
                self.assertEqual(reader.getframerate(), 48000)
                self.assertEqual(reader.getnchannels(), 2)
                self.assertEqual(reader.getnframes(), 13800)
                self.assertEqual(struct.unpack("<hh", reader.readframes(1)), (6000, -3000))
                reader.setpos(8500)
                self.assertEqual(struct.unpack("<hh", reader.readframes(1)), (6000, -3000))
                reader.setpos(9000)
                self.assertEqual(reader.readframes(4800), bytes(4800 * 4))
            with self.assertRaises(FileExistsError):
                native.render_wav(Gain(), src, dest)


if __name__ == "__main__":
    unittest.main(verbosity=2)
