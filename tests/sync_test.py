"""Deterministic transport tests, plus the actual HTTP/SSE and local Link paths."""
import asyncio
from http.client import HTTPConnection
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import sync  # noqa: E402


class ClockTest(unittest.TestCase):
    def test_master_midi_out(self):
        class Recorded:
            def __init__(self):
                self.messages = []
                self.now = 0

            def send_message(self, message):
                self.messages.append((message, self.now))

            def wait(self, deadline):
                self.now = deadline

        device, posts = Recorded(), []
        sync.master(120, 4, lambda *packet: posts.append(packet), device,
                    now=lambda: device.now, wait=device.wait)
        self.assertEqual(device.messages[0], ([sync.START], 0))
        self.assertEqual(device.messages[-1], ([sync.STOP], 2))
        self.assertEqual(len(device.messages), 98)
        for i, (message, instant) in enumerate(device.messages[1:-1]):
            self.assertEqual(message, [sync.CLOCK])
            self.assertAlmostEqual(instant, i / 48)
        self.assertEqual(posts[-1], (120, 4, False, 2))

    def test_midi_input_tempo_position_restart_and_loss(self):
        posts = []
        follower = sync.MidiFollower(120, lambda *args: posts.append(args))
        follower.feed([sync.START], 10)
        self.assertEqual(posts, [])
        for i in range(49):
            follower.feed([sync.CLOCK], 10 + i / 40)
        self.assertEqual(posts[0], (120, 0, True, 10))
        self.assertAlmostEqual(follower.bpm, 100)
        follower.feed([sync.STOP], 11.21)
        follower.feed([sync.CLOCK], 11.22)
        self.assertFalse(posts[-1][2])
        follower.feed([sync.POSITION, 4, 1], 11.23)
        follower.feed([sync.CONTINUE], 11.24)
        follower.feed([sync.CLOCK], 11.25)
        self.assertAlmostEqual(posts[-1][1], 33)
        self.assertTrue(posts[-1][2])
        follower.timeout(12)
        self.assertFalse(posts[-1][2])

    def test_clock_only_is_opt_in(self):
        events = []
        follower = sync.MidiFollower(130, lambda *packet: events.append(packet), True)
        follower.feed([sync.CLOCK], 10)
        self.assertTrue(events[0][2])
        follower.timeout(11)
        self.assertFalse(events[-1][2])
        follower.feed([sync.CLOCK], 12)
        self.assertTrue(events[-1][2])
        for value in [59, 182, float("nan")]:
            with self.assertRaises(ValueError):
                sync.tempo(value)

    @unittest.skipUnless(importlib.util.find_spec("aalink"), "optional aalink absent")
    def test_real_ableton_link_clock_without_network(self):
        events = []
        asyncio.run(sync.follow_link(125, lambda *packet: events.append(packet), local=True, seconds=.56))
        self.assertGreaterEqual(len(events), 2)
        bpm, beat, playing, instant = events[-1]
        self.assertTrue(playing)
        self.assertAlmostEqual(bpm, 125, delta=.1)
        expected = (instant - events[0][3]) * bpm / 60
        self.assertAlmostEqual(beat - events[0][1], expected, delta=.05)

    def test_actual_studio_sync_sse_does_not_change_project(self):
        with tempfile.TemporaryDirectory() as directory:
            script = """
              import {createHandler} from './server/api.ts'
              import {createServer} from 'node:http'
              const s=createServer(createHandler(process.argv[1]))
              s.listen(0,'127.0.0.1',()=>console.log(s.address().port))
            """
            process = subprocess.Popen(["node", "--import", "tsx", "--input-type=module", "-e", script, directory],
                                       cwd=ROOT, text=True, stdout=subprocess.PIPE)
            try:
                port = int(process.stdout.readline())
                studio = sync.Studio(port)
                before = studio.read()
                connection = HTTPConnection("127.0.0.1", port, timeout=3)
                connection.request("GET", "/api/events")
                response = connection.getresponse()
                self.assertTrue(response.readline().startswith(b"data: "))
                self.assertEqual(response.readline(), b"\n")
                try:
                    started_at = time.time() * 1000
                    subprocess.run([sys.executable, "-B", "scripts/sync.py", "--port", str(port),
                                    "master", "--beats", "1", "--bpm", "150"], check=True,
                                   cwd=ROOT, timeout=6, stdout=subprocess.PIPE)
                    snapshots = []
                    while True:
                        self.assertEqual(response.readline(), b"event: sync\n")
                        snapshots.append(json.loads(response.readline()[6:]))
                        self.assertEqual(response.readline(), b"\n")
                        if not snapshots[-1]["running"]:
                            break
                    self.assertEqual(len(snapshots), 3)
                    self.assertEqual(snapshots[0]["source"], "master")
                    self.assertEqual(snapshots[0]["bpm"], 150)
                    self.assertGreaterEqual(snapshots[0]["at"], started_at)
                    self.assertEqual(snapshots[1]["beat"], .5)
                    self.assertAlmostEqual(snapshots[-1]["beat"], 1, delta=.25)
                    self.assertEqual(studio.read(), before)
                finally:
                    response.close()
                    connection.close()
            finally:
                process.terminate()
                process.wait(timeout=5)
                process.stdout.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
