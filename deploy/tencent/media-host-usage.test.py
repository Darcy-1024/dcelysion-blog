import copy
import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location('usage', pathlib.Path(__file__).with_name('media-host-usage.py'))
usage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usage)


class Admission(unittest.TestCase):
    def setUp(self):
        self.state = dict(bootId='boot1', lastRx=100, lastTx=200, observedBytes=1000,
                          mediaStopAtBytes=2000, cycleEndsAt=10000, fault=None)

    def test_increment_and_threshold(self):
        state, allowed = usage.observe(copy.deepcopy(self.state), 'boot1', 200, 300, 100)
        self.assertTrue(allowed)
        self.assertEqual(state['observedBytes'], 1200)
        state, allowed = usage.observe(state, 'boot1', 1000, 300, 101)
        self.assertFalse(allowed)
        self.assertEqual(state['observedBytes'], 2000)

    def test_reboot_and_counter_rollback_preserve_stop_line(self):
        state, allowed = usage.observe(copy.deepcopy(self.state), 'boot2', 200, 300, 100)
        self.assertTrue(allowed)
        self.assertIsNone(state['fault'])
        self.assertEqual(state['bootId'], 'boot2')
        self.assertEqual(state['observedBytes'], 1500)

        state, allowed = usage.observe(state, 'boot2', 400, 200, 101)
        self.assertFalse(allowed)
        self.assertEqual(state['observedBytes'], 2100)

    def test_cycle_expiry_rolls_over_automatically(self):
        state, allowed = usage.observe(copy.deepcopy(self.state), 'boot1', 200, 300, 10000)
        self.assertTrue(allowed)
        self.assertIsNone(state['fault'])
        self.assertEqual(state['observedBytes'], 0)
        self.assertGreater(state['cycleEndsAt'], 10000)
        self.assertEqual(state['lastRx'], 200)
        self.assertEqual(state['lastTx'], 300)


if __name__ == '__main__':
    unittest.main()
